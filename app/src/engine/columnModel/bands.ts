// 图上的内容：段事实、岩性带、RQD 阶梯、注记与表头。分页与刻度不在这里算。

import { IntegrityLevel, RockClass, rockClassNumeral } from '../enums';

import type { NormalizedColumnOptions } from './options';
import { round } from '../parse';
import { fmtDepth } from './scale';
import type {
  ChartBand,
  ChartHeader,
  ChartPage,
  ColumnChartSource,
  ColumnSegmentInput,
  NoteLine,
  RqdRun,
  SegmentFacts,
} from './types';

// ---------------------------------------------------------------------------
// 装配
// ---------------------------------------------------------------------------

export const LEGEND_CLASSES: Array<{ numeral: string; label: string }> = [
  { numeral: 'Ⅰ', label: '坚硬岩，完整' },
  { numeral: 'Ⅱ', label: '较坚硬—坚硬岩，完整—较完整' },
  { numeral: 'Ⅲ', label: '较完整—完整性差' },
  { numeral: 'Ⅳ', label: '完整性差—较破碎' },
  { numeral: 'Ⅴ', label: '较破碎—破碎，或有软弱结构面' },
];
export function factsOf(seg: ColumnSegmentInput): SegmentFacts {
  const level = (seg.integrity_override ?? seg.integrity_level) as IntegrityLevel;
  const cls = seg.rock_class == null ? null : (seg.rock_class as RockClass);
  return {
    id: seg.id,
    seq: seg.seq,
    depthStart: seg.depth_start,
    depthEnd: seg.depth_end,
    thicknessM: seg.thickness_m,
    runCount: seg.run_count,
    totalPieces: seg.total_pieces,
    spacingCm: seg.spacing_cm,
    rqd: seg.rqd,
    level,
    overridden: seg.integrity_override != null,
    classNumeral: cls == null ? null : rockClassNumeral(cls),
    rockClass: cls,
    note: seg.adjust_note,
  };
}

/** 出图用的孔深：库里录的总深优先，没录就按分段最大底深，两者都没有才 0 */
export function resolveDepth(source: ColumnChartSource): { valueM: number; source: string } {
  const declared = source.borehole?.total_depth ?? null;
  const maxEnd = source.segments.reduce((acc, s) => Math.max(acc, s.depth_end), 0);
  if (declared != null && declared > 0) {
    const srcNote =
      maxEnd > declared + 0.005 ? `分段最大底深 ${fmtDepth(maxEnd)}m 超出此值，已按较大者出图` : '钻孔档案「总孔深」';
    return { valueM: Math.max(declared, maxEnd), source: srcNote };
  }
  if (maxEnd > 0) return { valueM: maxEnd, source: '按分段最大底深（档案未填总孔深）' };
  return { valueM: 0, source: '无数据' };
}

/** RQD 阶梯折线：按段取值，缺口处断开，绝不跨缺口连线 */
export function buildRqdRuns(bands: readonly ChartBand[]): RqdRun[] {
  const runs: RqdRun[] = [];
  let open: RqdRun | null = null;
  for (const b of bands) {
    if (b.kind === 'gap' || b.seg == null) {
      open = null;
      continue;
    }
    if (open == null) {
      open = { points: [], topMm: b.yMm, bottomMm: b.yMm + b.heightMm };
      open.points.push({ yMm: b.yMm, rqd: b.seg.rqd });
      open.points.push({ yMm: b.yMm + b.heightMm, rqd: b.seg.rqd });
      runs.push(open);
      continue;
    }
    // 上一段的底值与本段的顶值：同一 RQD 就直接延长，否则先垂直跳变再水平延长
    const prev = open.points[open.points.length - 1];
    if (prev != null && prev.rqd !== b.seg.rqd) open.points.push({ yMm: b.yMm, rqd: b.seg.rqd });
    open.points.push({ yMm: b.yMm + b.heightMm, rqd: b.seg.rqd });
    open.bottomMm = b.yMm + b.heightMm;
  }
  return runs;
}

/**
 * 说明栏文本：段厚/n/S/RQD/类别。放不下就往下推（下一段标注之前），并标 pushed 让视图画指引线。
 * 每段两行，行距 1.4 倍字高；带人工调整溯源的加第三行。
 */
export function buildNotes(page: ChartPage, opts: NormalizedColumnOptions): NoteLine[] {
  const lines: NoteLine[] = [];
  const rowH = opts.textHeightMm * 1.4;
  const twoLineH = rowH * 2;
  let nextFreeY = 0;
  for (const b of page.bands) {
    if (b.kind === 'gap' || b.seg == null) continue;
    const s = b.seg;
    const wantTop = b.yMm + Math.max(0, (b.heightMm - twoLineH) / 2);
    let y = wantTop;
    let pushed = false;
    if (y < nextFreeY) {
      y = nextFreeY;
      pushed = true;
    }
    if (y + twoLineH > page.plotHeightMm) {
      y = Math.max(0, page.plotHeightMm - twoLineH);
      pushed = true;
    }
    const first = `${s.seq}号段 · ${s.classNumeral ?? '未分类'}${s.overridden ? ' · 人工' : ''}`;
    const second = b.continuedFrom
      ? `接上页 · 本 ${round(b.depthEnd - b.depthStart, 2)}m`
      : `厚 ${round(s.thicknessM, 2)}m · n ${s.totalPieces} · S ${s.spacingCm}cm · RQD ${s.rqd}%`;
    lines.push({ yMm: round(y, 2), text: first, pushed, segId: s.id });
    lines.push({ yMm: round(y + rowH, 2), text: second, pushed, segId: s.id });
    if (s.note != null && s.note !== '') {
      const third = s.note.length > 34 ? `${s.note.slice(0, 34)}…` : s.note;
      lines.push({ yMm: round(y + rowH * 2, 2), text: `◂ ${third}`, pushed, segId: s.id });
      nextFreeY = y + rowH * 3;
    } else {
      nextFreeY = y + twoLineH;
    }
  }
  return lines;
}
export function buildHeader(
  source: ColumnChartSource,
  depth: { valueM: number; source: string },
  opts: NormalizedColumnOptions,
): ChartHeader {
  const bh = source.borehole;
  const pr = source.project;
  const num = (v: number | null | undefined, unit: string, digits = 2): string =>
    v == null || !Number.isFinite(v) ? '—' : `${round(v, digits)}${unit}`;
  return {
    title: '标准钻孔柱状图',
    fields: [
      { label: '工程名称', value: pr?.name ?? '—' },
      { label: '工程编号', value: pr?.project_number ?? '—' },
      { label: '勘察阶段', value: pr?.phase ?? '—' },
      { label: '钻孔编号', value: bh?.number ?? '—' },
      { label: '孔口高程', value: num(bh?.orifice_elevation, 'm') },
      {
        label: '孔口坐标',
        value:
          bh?.orifice_x == null && bh?.orifice_y == null
            ? '—'
            : `X ${num(bh?.orifice_x, '')} / Y ${num(bh?.orifice_y, '')}`,
      },
      { label: '孔深', value: `${depth.valueM.toFixed(2)}m` },
      { label: '水位埋深', value: num(bh?.groundwater_depth, 'm') },
      { label: '方位 / 倾角', value: `${num(bh?.azimuth, '°', 1)} / ${num(bh?.inclination_angle, '°', 1)}` },
      { label: '比例尺', value: `1:${opts.scale}` },
      { label: '成图日期', value: source.generatedAt ?? '' },
    ].filter((f) => f.value !== ''),
    // 口径说明必须印在图面上：图里没有岩性栏不是漏画，是数据库里就没有这个字段
    caliber: '图面按围岩类别、完整程度与 RQD 成图；岩性未录入数据库，故不设岩性栏。灰色带为未记录段，不插值。',
  };
}
