/**
 * 统计口径的唯一真源（计划 14·S2）。
 *
 * 这段逻辑原本长在 StatsView 的 useMemo 里。抽出来的原因只有一个：统计页要同时支持
 * 「本孔」与「本项目」两种范围，**两处各写一份迟早分家**——DXF 类别层名就是这么错的
 * （三维页与剖面各留一份映射，其中一份整体错了一档，后来合成一份并由用例钉住）。
 *
 * 抽取时循环体逐行照搬，一个数字都没动；等价性由 __tests__/statsModel.test.ts 用
 * 「旧实现的内联副本 + 同一批段逐值对比」钉住，改这里会让那条用例红。
 *
 * 纯函数：不碰 DOM、不查库。段的最终完整性（人工覆盖优先）由调用方算好传进来——
 * `finalIntegrityLevel` 在 db/repos 里，engine 反向 import db 会绕成循环依赖。
 */

import { integrityLevelLabel, rockClassText, IntegrityLevel, type RockClass } from './enums';
import { integrityColor, rockClassColor } from '../lib/colors';

/** RQD 分布分箱（顺序与 bins 下标一一对应） */
export const RQD_BINS = ['0~25', '25~50', '50~75', '75~100'] as const;

export function rqdBin(rqd: number): number {
  return rqd < 25 ? 0 : rqd < 50 ? 1 : rqd < 75 ? 2 : 3;
}

/** 统计用的最小段形状：只取统计真要读的五个字段，不掺 DB 行结构 */
export interface StatsSegment {
  borehole_id: number;
  thickness_m: number;
  rqd: number;
  /** null = 未分类 */
  rock_class: number | null;
  /** 最终生效的完整性等级（integrity_override 优先于自动判级），由调用方用 finalIntegrityLevel 算好 */
  integrity: IntegrityLevel;
}

export interface StatsBucket {
  value: number;
  color: string;
}

export interface SegmentStats {
  /** 总厚度（m）：所有段厚度之和，含未分类段 */
  totalThickness: number;
  /** 按厚度加权的平均 RQD；总厚为 0 时取 0（不炸除零） */
  weightedRqd: number;
  /** 已分类段数（rock_class 非空） */
  classified: number;
  /** 围岩类别 → 厚度（m），未分类单独成一档灰 */
  clsSum: Map<string, StatsBucket>;
  /** 完整性 → 厚度（m） */
  integSum: Map<string, StatsBucket>;
  /** RQD 分布（按厚度），下标对应 RQD_BINS */
  bins: number[];
}

/**
 * 汇总一批段。空批返回 null（调用方据此显示空态，和抽取前的行为一致）。
 */
export function summarizeSegments(segments: readonly StatsSegment[]): SegmentStats | null {
  if (segments.length === 0) return null;
  const totalThickness = segments.reduce((a, s) => a + s.thickness_m, 0);
  const weightedRqd = totalThickness > 0 ? segments.reduce((a, s) => a + s.rqd * s.thickness_m, 0) / totalThickness : 0;
  const classified = segments.filter((s) => s.rock_class != null).length;

  const clsSum = new Map<string, StatsBucket>();
  const integSum = new Map<string, StatsBucket>();
  const bins = RQD_BINS.map(() => 0);
  for (const s of segments) {
    const clsKey = s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass);
    const clsColor = s.rock_class == null ? '#9ca3af' : rockClassColor(s.rock_class as RockClass);
    const c = clsSum.get(clsKey) ?? { value: 0, color: clsColor };
    c.value += s.thickness_m;
    clsSum.set(clsKey, c);

    const lvl = s.integrity;
    const iKey = integrityLevelLabel[lvl];
    const iColor = lvl === IntegrityLevel.Unknown ? '#9ca3af' : integrityColor(lvl);
    const ic = integSum.get(iKey) ?? { value: 0, color: iColor };
    ic.value += s.thickness_m;
    integSum.set(iKey, ic);

    bins[rqdBin(s.rqd)] += s.thickness_m;
  }
  return { totalThickness, weightedRqd, classified, clsSum, integSum, bins };
}

/** 按孔汇总的一组；stats 为 null 表示这个孔一条分段都没有（必须露面，不能悄悄少一个孔） */
export interface HoleGroup {
  boreholeId: number;
  number: string;
  segmentCount: number;
  stats: SegmentStats | null;
}

export interface HoleGrouping {
  /** 顺序 = 传进来的孔顺序（左侧树是什么顺序，表里就是什么顺序） */
  groups: HoleGroup[];
  /** 找不到所属钻孔的段数：删孔后未刷新、或库里残留孤儿段时才会 >0，界面要点名而不是静默吞掉 */
  orphanCount: number;
}

/**
 * 把一批段按孔分组，各孔独立汇总。
 * 分组的唯一依据是 `borehole_id`；孔清单里没有的段计入 orphanCount，绝不被塞进某个孔。
 */
export function groupByBorehole(
  segments: readonly StatsSegment[],
  holes: readonly { id: number; number: string }[],
): HoleGrouping {
  const buckets = new Map<number, StatsSegment[]>();
  for (const s of segments) {
    const list = buckets.get(s.borehole_id);
    if (list == null) buckets.set(s.borehole_id, [s]);
    else list.push(s);
  }
  let known = 0;
  const groups: HoleGroup[] = holes.map((h) => {
    const list = buckets.get(h.id) ?? [];
    known += list.length;
    return {
      boreholeId: h.id,
      number: h.number,
      segmentCount: list.length,
      stats: summarizeSegments(list),
    };
  });
  return { groups, orphanCount: segments.length - known };
}

// ── 阈值：项目汇总的提示孔数 ────────────────────────────────────────────
/**
 * 切「本项目」时超过多少孔要给一句"可能要等几秒"的提示。
 * 这**只是提示，不是限制**：填 0 = 不再提示，也不设上限——想看多少个孔就多少个孔。
 * 与三维页的 three.perfHintHoles 同一惯例（key、默认值、合法性校验都放在本域模块里）。
 */
export const STATS_HINT_HOLES_KEY = 'stats.projectHintHoles';
export const STATS_HINT_HOLES_DEFAULT = 100;

/** 脏值（空、非数字、负数、小数）一律退回默认值；0 是合法值，不做上限校验 */
export function parseHintHoles(raw: string | null | undefined): number {
  // 空串与空白一律当"没填"→ 回默认值。绝不能让清空输入框等于悄悄把提示关掉
  //（真要关提示得明明白白填 0，设置页那一行也是这么写的）。
  if (raw == null || raw.trim() === '') return STATS_HINT_HOLES_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return STATS_HINT_HOLES_DEFAULT;
  return n;
}
