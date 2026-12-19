/**
 * 单孔标准柱状图的**数据装配层**（计划 5·S1）。
 *
 * 这一层刻意不含任何 DOM 与 SVG 字符串：它只把「分段行 + 孔与项目信息 + 出图参数」
 * 算成一份**纸面毫米坐标**的绘图模型，视图（ColumnChartView）照着画，用例照着断言。
 *
 * 三条硬口径，改代码前先读：
 * 1. **纸面用毫米做用户单位**（1:100 就是 1 m 深度 = 10 mm 纸面）。打印实测 mm 定位忠实
 *    （Edge 无头打印三页 A4 实测，偏差 < 0.3 mm），所以不需要任何为打印准备的补偿缩放。
 * 2. **未记录区间走 buildDepthBands**，出灰色带，绝不插值伪造数据；RQD 折线在缺口处断开，
 *    不跨缺口连线。
 * 3. **页界优先落在段界**（分段不被切断）。只有一段自身高过一整页时才允许切开该段，
 *    并在两页里各留续页标注——这是物理限制，不是偷懒。
 *
 * 出图口径（用户已定）：不录入岩性，图面没有岩性栏；只按围岩类别 + 完整性 + RQD + 分段成图。
 */

import { buildDepthBands } from './boreholeGeometry';
import { IntegrityLevel, RockClass, integrityLevelLabel, rockClassNumeral } from './enums';

// ---------------------------------------------------------------------------
// 输入（结构化最小字段，测试可以直接塞字面量）
// ---------------------------------------------------------------------------

export interface ColumnSegmentInput {
  id: number;
  seq: number;
  depth_start: number;
  depth_end: number;
  thickness_m: number;
  run_count: number;
  total_pieces: number;
  spacing_cm: number;
  rqd: number;
  integrity_level: number;
  integrity_override: number | null;
  rock_class: number | null;
  basis: string | null;
  adjust_note: string | null;
}

export interface ColumnBoreholeInput {
  number: string;
  orifice_elevation: number | null;
  total_depth: number | null;
  measured_depth: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
}

export interface ColumnProjectInput {
  project_number: string;
  name: string;
  phase: string;
}

export interface ColumnChartSource {
  project: ColumnProjectInput | null;
  borehole: ColumnBoreholeInput | null;
  segments: readonly ColumnSegmentInput[];
  /** 出图日期（由调用方给，视图用本地时间；测试里传固定值保证可复现） */
  generatedAt?: string;
}

// ---------------------------------------------------------------------------
// 出图参数（纸张 / 比例尺 / 页边距 / 分栏宽度 —— 全部可设置，这里只有出厂默认与合法性校验）
// ---------------------------------------------------------------------------

export type PaperKey = 'A4' | 'A3';

/** ISO 216 幅面短边×长边（mm）。纸张不设业务上限，只认这两档常用幅面 + 自定义尺寸。 */
export const PAPER_SIZES_MM: Record<PaperKey, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
};

/** 比例尺常用档；界面另外允许手填任意 1:N（见 normalizeColumnOptions） */
export const SCALE_PRESETS = [25, 50, 100, 200, 500] as const;

export interface ColumnOptions {
  /** 比例尺分母 N（1:N）。100 → 1 m 深度画 10 mm。 */
  scale: number;
  paper: PaperKey;
  landscape: boolean;
  /** 自定义纸张尺寸（mm）；给了就覆盖 paper，用于非标准幅面 */
  customPaperMm?: { w: number; h: number } | null;
  marginMm: number;
  /** 首页图头高（mm）；续页改用 continuationMm 的窄条 */
  headerMm: number;
  continuationMm: number;
  /** 页脚高（mm）：每页都印图例条（围岩五色 + 完整程度五档 + 未记录 + 人工覆盖 + 口径一句话） */
  footerMm: number;
  /** 分栏宽度（mm）。说明栏自动吃掉剩余宽度，所以 A3 上不用手改。 */
  columns: {
    depthAxisMm: number;
    coreMm: number;
    classMm: number;
    integrityMm: number;
    rqdMm: number;
    /** 右侧说明栏最小宽度；实际宽度 = max(此值, 剩余宽度) */
    noteMinMm: number;
  };
  /** 说明文字字号（mm 字高）。默认 2.5mm ≈ 7pt，1:100 图面上够用。 */
  textHeightMm: number;
}

export const DEFAULT_COLUMN_OPTIONS: ColumnOptions = {
  scale: 100,
  paper: 'A4',
  landscape: false,
  customPaperMm: null,
  marginMm: 10,
  headerMm: 30,
  continuationMm: 12,
  footerMm: 16,
  columns: {
    depthAxisMm: 14,
    coreMm: 18,
    classMm: 12,
    integrityMm: 12,
    rqdMm: 20,
    noteMinMm: 42,
  },
  textHeightMm: 2.5,
};

export interface NormalizedColumnOptions extends ColumnOptions {
  /** 归一化过程中被纠正的项目，界面要如实显示，不要静默改用户的输入 */
  corrections: string[];
}

const MIN_SCALE = 1;
const MAX_SCALE = 100000;
const MIN_PAPER_MM = 60;
const MAX_PAPER_MM = 5000;

function finiteOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * 只挡误输入，不设业务上限：纸张可以自定义到任意合理幅面（60–5000mm），
 * 比例尺 1:1–1:100000，页边距与栏宽给到"画不出东西"为止。每次纠正都记一条。
 */
export function normalizeColumnOptions(raw: Partial<ColumnOptions> | null | undefined): NormalizedColumnOptions {
  const d = DEFAULT_COLUMN_OPTIONS;
  const src = raw ?? {};
  const corrections: string[] = [];
  const note = (msg: string): void => {
    corrections.push(msg);
  };

  const scale = clampNum(Math.round(finiteOr(src.scale, d.scale)), MIN_SCALE, MAX_SCALE);
  if (!Number.isFinite(Number(src.scale)) || Number(src.scale) !== scale) {
    note(`比例尺取整并限制在 1:${MIN_SCALE}–1:${MAX_SCALE}，实际按 1:${scale}`);
  }

  const paperKey: PaperKey = src.paper === 'A3' ? 'A3' : 'A4';
  if (src.paper != null && src.paper !== 'A3' && src.paper !== 'A4') note('纸张不认识，按 A4');

  const base =
    src.customPaperMm != null
      ? {
          w: clampNum(finiteOr(src.customPaperMm.w, PAPER_SIZES_MM[paperKey].w), MIN_PAPER_MM, MAX_PAPER_MM),
          h: clampNum(finiteOr(src.customPaperMm.h, PAPER_SIZES_MM[paperKey].h), MIN_PAPER_MM, MAX_PAPER_MM),
        }
      : PAPER_SIZES_MM[paperKey];

  const marginMm = clampNum(finiteOr(src.marginMm, d.marginMm), 0, 60);
  const headerMm = clampNum(finiteOr(src.headerMm, d.headerMm), 0, 200);
  const continuationMm = clampNum(finiteOr(src.continuationMm, d.continuationMm), 0, 100);
  const footerMm = clampNum(finiteOr(src.footerMm, d.footerMm), 0, 100);
  const textHeightMm = clampNum(finiteOr(src.textHeightMm, d.textHeightMm), 1, 12);

  const c = src.columns ?? d.columns;
  const columns = {
    depthAxisMm: clampNum(finiteOr(c.depthAxisMm, d.columns.depthAxisMm), 4, 200),
    coreMm: clampNum(finiteOr(c.coreMm, d.columns.coreMm), 4, 300),
    classMm: clampNum(finiteOr(c.classMm, d.columns.classMm), 3, 200),
    integrityMm: clampNum(finiteOr(c.integrityMm, d.columns.integrityMm), 3, 200),
    rqdMm: clampNum(finiteOr(c.rqdMm, d.columns.rqdMm), 6, 300),
    noteMinMm: clampNum(finiteOr(c.noteMinMm, d.columns.noteMinMm), 10, 600),
  };

  return {
    scale,
    paper: paperKey,
    landscape: src.landscape === true,
    customPaperMm: src.customPaperMm != null ? base : null,
    marginMm,
    headerMm,
    continuationMm,
    footerMm,
    columns,
    textHeightMm,
    corrections,
  };
}

/** 1 m 深度在纸面上的毫米数：真实 1000 mm ÷ 比例尺分母 */
export function mmPerM(scale: number): number {
  return 1000 / scale;
}

/**
 * 深度主刻度间隔（m）：挑出"图面上至少 targetMm 宽"的最小档位。
 * 档位表覆盖 0.2m 到 50m，比例尺再小也不会算不出刻度。
 */
const TICK_CANDIDATES_M = [0.2, 0.5, 1, 2, 5, 10, 20, 50] as const;
export function pickMajorTickM(scale: number, targetMm = 9): number {
  const perM = mmPerM(scale);
  for (const t of TICK_CANDIDATES_M) {
    if (t * perM >= targetMm) return t;
  }
  return TICK_CANDIDATES_M[TICK_CANDIDATES_M.length - 1] ?? 50;
}

// ---------------------------------------------------------------------------
// 输出模型
// ---------------------------------------------------------------------------

export interface SegmentFacts {
  id: number;
  seq: number;
  depthStart: number;
  depthEnd: number;
  thicknessM: number;
  runCount: number;
  totalPieces: number;
  /** 平均结构面间距 S（cm），直接取库值，不在出图时重算 */
  spacingCm: number;
  rqd: number;
  /** 最终完整性（人工覆盖优先） */
  level: IntegrityLevel;
  /** 有人工覆盖时为真：图上加角标 */
  overridden: boolean;
  /** 围岩类别罗马字；未分类为 null */
  classNumeral: string | null;
  rockClass: RockClass | null;
  note: string | null;
}

export interface ChartBand {
  kind: 'segment' | 'gap';
  depthStart: number;
  depthEnd: number;
  /** 本页绘图区坐标（mm，自绘图区顶向下） */
  yMm: number;
  heightMm: number;
  seg: SegmentFacts | null;
  /** 该段是否被页界切开（只有单段高过一页才会发生） */
  continuedFrom: boolean;
  continuedTo: boolean;
}

export interface DepthTick {
  depthM: number;
  yMm: number;
  major: boolean;
  label: string | null;
}

export interface RqdRun {
  /** 一条连续折线（缺口处断开，绝不跨缺口连线） */
  points: Array<{ yMm: number; rqd: number }>;
  /** 阶梯画法：同一 RQD 值覆盖的深度区间端点（mm） */
  topMm: number;
  bottomMm: number;
}

export interface NoteLine {
  yMm: number;
  text: string;
  /** true = 因为放不下被往下推过（说明栏要画指引线） */
  pushed: boolean;
  segId: number | null;
}

export interface ChartPage {
  index: number;
  total: number;
  fromM: number;
  toM: number;
  /** 本页绘图区顶部与高度（mm，相对页顶） */
  plotTopMm: number;
  plotHeightMm: number;
  bands: ChartBand[];
  ticks: DepthTick[];
  rqdRuns: RqdRun[];
  notes: NoteLine[];
  /** 续页标注（首页为空） */
  continuationLabel: string | null;
}

export interface ChartHeader {
  title: string;
  fields: Array<{ label: string; value: string }>;
  /** 口径说明，印在图例旁：为什么没有岩性栏 */
  caliber: string;
}

export interface ColumnChartModel {
  options: NormalizedColumnOptions;
  paper: { wMm: number; hMm: number };
  plot: {
    xMm: number;
    widthMm: number;
    /** 各分栏左边界（相对绘图区左边） */
    colX: {
      depthAxis: number;
      core: number;
      rockClass: number;
      integrity: number;
      rqd: number;
      note: number;
    };
    noteWidthMm: number;
  };
  header: ChartHeader;
  legend: {
    rockClasses: Array<{ numeral: string; label: string }>;
    integrities: Array<{ level: IntegrityLevel; label: string }>;
    gapLabel: string;
  };
  pages: ChartPage[];
  /** 总孔深（出图用的那个值）与其来源说明 */
  depthUsed: { valueM: number; source: string };
  warnings: string[];
}

// ---------------------------------------------------------------------------
// 装配
// ---------------------------------------------------------------------------

const LEGEND_CLASSES: Array<{ numeral: string; label: string }> = [
  { numeral: 'Ⅰ', label: '坚硬岩，完整' },
  { numeral: 'Ⅱ', label: '较坚硬—坚硬岩，完整—较完整' },
  { numeral: 'Ⅲ', label: '较完整—完整性差' },
  { numeral: 'Ⅳ', label: '完整性差—较破碎' },
  { numeral: 'Ⅴ', label: '较破碎—破碎，或有软弱结构面' },
];

function factsOf(seg: ColumnSegmentInput): SegmentFacts {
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

function round(v: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

function fmtDepth(m: number): string {
  return m.toFixed(2);
}

/** 出图用的孔深：库里录的总深优先，没录就按分段最大底深，两者都没有才 0 */
function resolveDepth(source: ColumnChartSource): { valueM: number; source: string } {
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

/** 分页：页界优先落在段界；单段高过一页才切开该段 */
function paginate(
  bands: Array<{ kind: 'segment' | 'gap'; depthStart: number; depthEnd: number; seg: SegmentFacts | null }>,
  plotHeightMm: number,
  perM: number,
  eps = 0.01,
): ChartPage[] {
  const pages: ChartPage[] = [];
  let current: ChartPage['bands'] = [];
  let usedMm = 0;

  const flush = (toM: number): void => {
    pages.push({
      index: pages.length,
      total: 0,
      // 本页起始深度就落在本页第一个带上（两处 flush 调用都保证 current 非空）
      fromM: current[0]!.depthStart,
      toM,
      plotTopMm: 0,
      plotHeightMm,
      bands: current,
      ticks: [],
      rqdRuns: [],
      notes: [],
      continuationLabel: null,
    });
    current = [];
    usedMm = 0;
  };

  for (const b of bands) {
    const full = (b.depthEnd - b.depthStart) * perM;
    // 先问"放得下吗"：放不下就换页（当前页已画到的底深作为本页结束深度）
    if (current.length > 0 && usedMm + full > plotHeightMm + eps) {
      flush(b.depthStart);
    }
    let remaining = full;
    let partStart = b.depthStart;
    let firstPart = true;
    while (remaining > plotHeightMm + eps) {
      // 单段（或未记录带）自身高过一整页：物理上无法不切，只能切开并两页各留续页标注。
      // 能走到这里说明 usedMm 必为 0（上面那次"放不下就换页"已经先 flush 过了），
      // 所以整页高度都是可用的。
      const slice = plotHeightMm;
      current.push({
        kind: b.kind,
        depthStart: partStart,
        depthEnd: partStart + slice / perM,
        yMm: 0,
        heightMm: slice,
        seg: b.seg,
        continuedFrom: !firstPart,
        continuedTo: true,
      });
      usedMm += slice;
      partStart += slice / perM;
      remaining -= slice;
      firstPart = false;
      flush(partStart);
    }
    current.push({
      kind: b.kind,
      depthStart: partStart,
      depthEnd: b.depthEnd,
      yMm: usedMm,
      heightMm: remaining,
      seg: b.seg,
      continuedFrom: !firstPart,
      continuedTo: false,
    });
    usedMm += remaining;
  }
  const lastEnd = bands.length > 0 ? bands[bands.length - 1]!.depthEnd : 0;
  if (current.length > 0) flush(lastEnd);
  for (const p of pages) p.total = pages.length;
  return pages;
}

/** RQD 阶梯折线：按段取值，缺口处断开，绝不跨缺口连线 */
function buildRqdRuns(bands: readonly ChartBand[]): RqdRun[] {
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
function buildNotes(page: ChartPage, opts: NormalizedColumnOptions): NoteLine[] {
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

/** 深度刻度：主刻度带标注，副刻度只画短划 */
function buildTicks(page: ChartPage, perM: number, majorM: number): DepthTick[] {
  const ticks: DepthTick[] = [];
  const minorM = majorM >= 1 ? majorM / 5 : majorM / 2;
  const start = Math.ceil(page.fromM / minorM - 1e-6) * minorM;
  for (let d = start; d <= page.toM + 1e-6; d += minorM) {
    const isMajor = Math.abs(d / majorM - Math.round(d / majorM)) < 1e-6;
    const yMm = (d - page.fromM) * perM;
    if (yMm < -0.01 || yMm > page.plotHeightMm + 0.01) continue;
    ticks.push({
      depthM: round(d, 3),
      yMm: round(yMm, 2),
      major: isMajor,
      label: isMajor ? fmtDepth(round(d, 2)) : null,
    });
  }
  return ticks;
}

function buildHeader(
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

/**
 * 主入口：把分段行装配成可绘制、可分页、可断言的纸面模型。
 * 空孔、单段、分段超出档案孔深都不抛错，只出 warning。
 */
export function buildColumnChartModel(
  source: ColumnChartSource,
  rawOptions?: Partial<ColumnOptions>,
): ColumnChartModel {
  const options = normalizeColumnOptions(rawOptions);
  const perM = mmPerM(options.scale);
  const paperBase = options.customPaperMm ?? PAPER_SIZES_MM[options.paper];
  const paper = options.landscape
    ? { wMm: Math.max(paperBase.w, paperBase.h), hMm: Math.min(paperBase.w, paperBase.h) }
    : { wMm: Math.min(paperBase.w, paperBase.h), hMm: Math.max(paperBase.w, paperBase.h) };

  const warnings: string[] = [];
  const depth = resolveDepth(source);
  if (source.segments.length === 0)
    warnings.push('该孔还没有分段数据：柱状图只画深度轴与未记录带，先去分段页或重新导入。');
  if (depth.valueM <= 0) warnings.push('孔深为 0：没有可出图的深度范围。');

  // 列宽：说明栏吃掉剩余宽度（A3 上不用手改）
  const innerWidthMm = paper.wMm - options.marginMm * 2;
  const c = options.columns;
  const fixed = c.depthAxisMm + c.coreMm + c.classMm + c.integrityMm + c.rqdMm;
  const noteWidthMm = Math.max(c.noteMinMm, innerWidthMm - fixed);
  if (fixed + c.noteMinMm > innerWidthMm + 0.01) {
    warnings.push(
      `分栏最小宽度合计 ${round(fixed + c.noteMinMm, 1)}mm 超过可用宽度 ${round(innerWidthMm, 1)}mm：说明栏已被挤到最小，请改页边距、纸张方向或栏宽。`,
    );
  }
  const colX = {
    depthAxis: 0,
    core: c.depthAxisMm,
    rockClass: c.depthAxisMm + c.coreMm,
    integrity: c.depthAxisMm + c.coreMm + c.classMm,
    rqd: c.depthAxisMm + c.coreMm + c.classMm + c.integrityMm,
    note: c.depthAxisMm + c.coreMm + c.classMm + c.integrityMm + c.rqdMm,
  };

  // 未记录段：直接复用三维与 DXF 同一套分带（同一口径，不另写一份间隙逻辑）
  const bandsIn = buildDepthBands(
    source.segments.map((s) => ({ ...s, __facts: factsOf(s) })),
    depth.valueM,
  ).map((b) => ({
    kind: b.seg == null ? ('gap' as const) : ('segment' as const),
    depthStart: b.d0,
    depthEnd: b.d1,
    seg: b.seg?.__facts ?? null,
  }));

  const plotHeightFirst = paper.hMm - options.marginMm * 2 - options.headerMm - options.footerMm;
  const plotHeightRest = paper.hMm - options.marginMm * 2 - options.continuationMm - options.footerMm;
  if (plotHeightFirst <= 0 || plotHeightRest <= 0) {
    warnings.push('图头 + 页脚 + 页边距把绘图区吃光了：请减小图头或换更大的纸。');
  }
  const plotHeightMm = Math.max(1, Math.min(plotHeightFirst, plotHeightRest));

  const pages = paginate(bandsIn, plotHeightMm, perM);
  const majorTickM = pickMajorTickM(options.scale);
  for (const [i, p] of pages.entries()) {
    p.plotTopMm = options.marginMm + (i === 0 ? options.headerMm : options.continuationMm);
    // 所有页共用"较小的那一页高度"排带：首页有完整图头、通常比续页矮，
    // 按较小值排版才能保证任何一页都不会溢出（续页因此会留一点空白，是有意的）。
    p.plotHeightMm = plotHeightMm;
    p.ticks = buildTicks(p, perM, majorTickM);
    p.rqdRuns = buildRqdRuns(p.bands);
    p.notes = buildNotes(p, options);
    p.continuationLabel =
      i === 0
        ? null
        : `续页：${source.borehole?.number ?? '本孔'} · ${fmtDepth(p.fromM)}–${fmtDepth(p.toM)}m · 1:${options.scale}`;
  }

  // 分段与档案孔深不一致要提醒（不影响出图，只是让人知道图比录入了的深）
  const maxEnd = source.segments.reduce((acc, s) => Math.max(acc, s.depth_end), 0);
  const declared = source.borehole?.total_depth ?? null;
  if (declared != null && maxEnd > declared + 0.005) {
    warnings.push(
      `分段最大底深 ${fmtDepth(maxEnd)}m 大于档案孔深 ${fmtDepth(declared)}m：按较大者出图，请回钻孔档案核对。`,
    );
  }
  const unclassified = source.segments.filter((s) => s.rock_class == null).length;
  if (unclassified > 0) warnings.push(`${unclassified} 段还没查出围岩类别：图面上这些段是灰白格，去分段页补齐参数。`);

  return {
    options,
    paper,
    plot: {
      xMm: options.marginMm,
      widthMm: Math.max(fixed + noteWidthMm, innerWidthMm),
      colX,
      noteWidthMm,
    },
    header: buildHeader(source, depth, options),
    legend: {
      rockClasses: LEGEND_CLASSES,
      integrities: (
        [
          IntegrityLevel.Intact,
          IntegrityLevel.RelativelyIntact,
          IntegrityLevel.Poor,
          IntegrityLevel.RelativelyBroken,
          IntegrityLevel.Broken,
        ] as IntegrityLevel[]
      ).map((lv) => ({ level: lv, label: integrityLevelLabel[lv] })),
      gapLabel: '未记录段（灰色，不插值）',
    },
    pages,
    depthUsed: depth,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 出图参数的持久化（settings 表键 ↔ ColumnOptions）
//
// 用户的口径是"阈值与粒度一律可设置"，所以这里的每个字段都要有 settings 键；
// 默认值直接取上面那一份，绝不再抄一遍数字，避免两处默认各说各话。
// ---------------------------------------------------------------------------

export interface ChartSettings {
  scale: number;
  paper: PaperKey;
  landscape: boolean;
  marginMm: number;
  headerMm: number;
  continuationMm: number;
  footerMm: number;
  textHeightMm: number;
  depthAxisMm: number;
  coreMm: number;
  classMm: number;
  integrityMm: number;
  rqdMm: number;
  noteMinMm: number;
  /** 自定义幅面的宽 / 高（mm）；任一为 0 = 不启用自定义，用 A4/A3 */
  customPaperW: number;
  customPaperH: number;
  /** PNG 导出密度（dpi） */
  exportDpi: number;
}

const D = DEFAULT_COLUMN_OPTIONS;

export const CHART_SETTING_DEFAULTS: ChartSettings = {
  scale: D.scale,
  paper: D.paper,
  landscape: D.landscape,
  marginMm: D.marginMm,
  headerMm: D.headerMm,
  continuationMm: D.continuationMm,
  footerMm: D.footerMm,
  textHeightMm: D.textHeightMm,
  depthAxisMm: D.columns.depthAxisMm,
  coreMm: D.columns.coreMm,
  classMm: D.columns.classMm,
  integrityMm: D.columns.integrityMm,
  rqdMm: D.columns.rqdMm,
  noteMinMm: D.columns.noteMinMm,
  customPaperW: 0,
  customPaperH: 0,
  exportDpi: 300,
};

export type ChartSettingKind = 'num' | 'bool' | 'paper';

/** 键名一律 chart. 前缀（与备份、附件等模块的键不撞） */
export const CHART_SETTING_KEYS: Array<{ key: string; field: keyof ChartSettings; kind: ChartSettingKind }> = [
  { key: 'chart.scale', field: 'scale', kind: 'num' },
  { key: 'chart.paper', field: 'paper', kind: 'paper' },
  { key: 'chart.landscape', field: 'landscape', kind: 'bool' },
  { key: 'chart.marginMm', field: 'marginMm', kind: 'num' },
  { key: 'chart.headerMm', field: 'headerMm', kind: 'num' },
  { key: 'chart.continuationMm', field: 'continuationMm', kind: 'num' },
  { key: 'chart.footerMm', field: 'footerMm', kind: 'num' },
  { key: 'chart.textHeightMm', field: 'textHeightMm', kind: 'num' },
  { key: 'chart.colDepthMm', field: 'depthAxisMm', kind: 'num' },
  { key: 'chart.colCoreMm', field: 'coreMm', kind: 'num' },
  { key: 'chart.colClassMm', field: 'classMm', kind: 'num' },
  { key: 'chart.colIntegrityMm', field: 'integrityMm', kind: 'num' },
  { key: 'chart.colRqdMm', field: 'rqdMm', kind: 'num' },
  { key: 'chart.colNoteMm', field: 'noteMinMm', kind: 'num' },
  { key: 'chart.paperW', field: 'customPaperW', kind: 'num' },
  { key: 'chart.paperH', field: 'customPaperH', kind: 'num' },
  { key: 'chart.exportDpi', field: 'exportDpi', kind: 'num' },
];

/**
 * settings 原文 → 强类型。空串、缺键、手滑写错（"abc"）都回落默认，
 * 绝不让一次误输入毁掉整张图的排版（真正的合法性夹取在 normalizeColumnOptions 里做）。
 */
export function parseChartSettings(raw: Record<string, string | null | undefined>): ChartSettings {
  const out: Record<string, unknown> = { ...CHART_SETTING_DEFAULTS };
  for (const item of CHART_SETTING_KEYS) {
    const v = raw[item.key];
    if (v == null || v === '') continue;
    if (item.kind === 'bool') {
      out[item.field] = v === '1' || v === 'true';
    } else if (item.kind === 'num') {
      const n = Number(v);
      if (Number.isFinite(n)) out[item.field] = n;
    } else {
      out[item.field] = v === 'A3' ? 'A3' : 'A4';
    }
  }
  return out as unknown as ChartSettings;
}

/** 强类型 → 出图参数。自定义幅面要两个值都 >0 才生效（只填一个当没填，避免画出一条纸） */
export function chartSettingsToOptions(s: ChartSettings): ColumnOptions {
  return {
    scale: s.scale,
    paper: s.paper,
    landscape: s.landscape,
    customPaperMm: s.customPaperW > 0 && s.customPaperH > 0 ? { w: s.customPaperW, h: s.customPaperH } : null,
    marginMm: s.marginMm,
    headerMm: s.headerMm,
    continuationMm: s.continuationMm,
    footerMm: s.footerMm,
    columns: {
      depthAxisMm: s.depthAxisMm,
      coreMm: s.coreMm,
      classMm: s.classMm,
      integrityMm: s.integrityMm,
      rqdMm: s.rqdMm,
      noteMinMm: s.noteMinMm,
    },
    textHeightMm: s.textHeightMm,
  };
}

/** 出图文件名（含孔号与比例尺）；视图与导出共用一份，避免两处命名不一致 */
export function columnChartFileName(number: string, scale: number, ext: 'svg' | 'png'): string {
  const safe = number.replace(/[\\/:*?"<>|]/g, '_').trim() || '钻孔';
  return `${safe}_柱状图_1比${scale}.${ext}`;
}

/**
 * 多页导出的文件名：单页就用原名，多页自动插页码。
 * 放在引擎层是为了能被用例断言——命名错了会静默覆盖前一张图，界面上看不出来。
 */
export function columnChartPageFileName(base: string, index: number, total: number): string {
  if (total <= 1) return base;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '.png';
  return `${stem}_第${index + 1}页${ext}`;
}

/** PNG 目标像素：按纸面 mm 与指定 dpi 换算（300 dpi 是打印常用密度，界面上可改） */
export function paperPixelSize(wMm: number, hMm: number, dpi: number): { w: number; h: number } {
  const px = (mm: number): number => Math.max(1, Math.round((mm / 25.4) * dpi));
  return { w: px(wMm), h: px(hMm) };
}
