/**
 * 统计口径模块的用例（计划 14·S2）。
 *
 * 这一步的风险不是"新功能算错"，而是**抽取时手滑改了算法**：统计页要从「本孔」扩到
 * 「本项目」，两处必须同源；而抽取过程最容易坏的就是加权分母、分箱边界、未分类档这些
 * 不起眼的地方。所以核心用例是：把 StatsView 里被抽走的那段旧实现**原样内联**在下面当
 * 参照物，用同一批确定性数据逐值对比新旧两条路径。改 statsModel 的算法会让这条红。
 */

import { describe, expect, it } from 'vitest';
import {
  groupByBorehole,
  parseHintHoles,
  rqdBin,
  RQD_BINS,
  STATS_HINT_HOLES_DEFAULT,
  STATS_HINT_HOLES_KEY,
  summarizeSegments,
  type StatsSegment,
} from '../statsModel';
import { finalIntegrityLevel } from '../../engine/segmentFacts';
import { integrityLevelLabel, IntegrityLevel, rockClassText, RockClass } from '../enums';
import { integrityColor, rockClassColor } from '../../lib/colors';

// ─────────────────────────────────────────────────────────────────────────
// 参照物：以下三个函数是从改造前的 StatsView.tsx 逐行复制过来的（只把 RQD_BINS
// 与 rqdBin 换了个不冲突的名字），一个运算符都没动。
// ─────────────────────────────────────────────────────────────────────────
const LEGACY_RQD_BINS = ['0~25', '25~50', '50~75', '75~100'] as const;

function legacyRqdBin(rqd: number): number {
  return rqd < 25 ? 0 : rqd < 50 ? 1 : rqd < 75 ? 2 : 3;
}

interface LegacyRow {
  thickness_m: number;
  rqd: number;
  rock_class: number | null;
  integrity_level: IntegrityLevel;
  integrity_override: IntegrityLevel | null;
}

function legacySummarize(segments: readonly LegacyRow[]) {
  if (segments.length === 0) return null;
  const totalThickness = segments.reduce((a, s) => a + s.thickness_m, 0);
  const weightedRqd = totalThickness > 0 ? segments.reduce((a, s) => a + s.rqd * s.thickness_m, 0) / totalThickness : 0;
  const classified = segments.filter((s) => s.rock_class != null).length;

  const clsSum = new Map<string, { value: number; color: string }>();
  const integSum = new Map<string, { value: number; color: string }>();
  const bins = LEGACY_RQD_BINS.map(() => 0);
  for (const s of segments) {
    const clsKey = s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass);
    const clsColor = s.rock_class == null ? '#9ca3af' : rockClassColor(s.rock_class as RockClass);
    const c = clsSum.get(clsKey) ?? { value: 0, color: clsColor };
    c.value += s.thickness_m;
    clsSum.set(clsKey, c);

    const lvl = finalIntegrityLevel(s as never);
    const iKey = integrityLevelLabel[lvl];
    const iColor = lvl === IntegrityLevel.Unknown ? '#9ca3af' : integrityColor(lvl);
    const ic = integSum.get(iKey) ?? { value: 0, color: iColor };
    ic.value += s.thickness_m;
    integSum.set(iKey, ic);

    bins[legacyRqdBin(s.rqd)] += s.thickness_m;
  }
  return { totalThickness, weightedRqd, classified, clsSum, integSum, bins };
}

// ─────────────────────────────────────────────────────────────────────────
// 数据与比较工具
// ─────────────────────────────────────────────────────────────────────────

/** 确定性伪随机（LCG）：同一批数据每次跑都一模一样，不靠随机数赌运气 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const LEVELS = [
  IntegrityLevel.Intact,
  IntegrityLevel.RelativelyIntact,
  IntegrityLevel.RelativelyBroken,
  IntegrityLevel.Broken,
  IntegrityLevel.Poor,
  IntegrityLevel.Unknown,
];

function makeRows(n: number, seed = 20261218): LegacyRow[] {
  const rnd = lcg(seed);
  return Array.from({ length: n }, (_, i) => ({
    borehole_id: 1 + (i % 7),
    thickness_m: Math.round(rnd() * 1200) / 100, // 0.00 ~ 12.00 m，含 0 厚的退化段
    rqd: Math.round(rnd() * 10000) / 100, // 0.00 ~ 100.00
    // 约 1/8 的段落成"未分类"
    rock_class: rnd() < 0.125 ? null : [0, 1, 2, 3, 4][Math.floor(rnd() * 5)],
    integrity_level: LEVELS[Math.floor(rnd() * LEVELS.length)],
    // 约 1/5 的段带人工覆盖
    integrity_override: rnd() < 0.2 ? LEVELS[Math.floor(rnd() * LEVELS.length)] : null,
  })) as LegacyRow[];
}

/** 新路径的入参：与 StatsView 里实际的映射写法一致 */
function toStats(rows: readonly LegacyRow[]): StatsSegment[] {
  return rows.map((r) => ({
    borehole_id: (r as unknown as { borehole_id: number }).borehole_id,
    thickness_m: r.thickness_m,
    rqd: r.rqd,
    rock_class: r.rock_class,
    integrity: finalIntegrityLevel(r as never),
  }));
}

const flat = (m: Map<string, { value: number; color: string }>) =>
  [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));

describe('summarizeSegments 与改造前 StatsView 内联实现逐值相同', () => {
  it('1200 段（含未分类、人工覆盖、0 厚退化段）：两条路径每个数字与颜色都相等', () => {
    const rows = makeRows(1200);
    const legacy = legacySummarize(rows);
    const now = summarizeSegments(toStats(rows));
    expect(now).not.toBeNull();
    expect(legacy).not.toBeNull();
    // 浮点用 toStrictEqual：分母或累加顺序被动过一位就会红
    expect(now!.totalThickness).toStrictEqual(legacy!.totalThickness);
    expect(now!.weightedRqd).toStrictEqual(legacy!.weightedRqd);
    expect(now!.classified).toStrictEqual(legacy!.classified);
    expect(now!.bins).toStrictEqual(legacy!.bins);
    expect(flat(now!.clsSum)).toStrictEqual(flat(legacy!.clsSum));
    expect(flat(now!.integSum)).toStrictEqual(flat(legacy!.integSum));
  });

  it('三批不同种子/规模的数据同样逐值相同（不是只有那一批碰巧对上）', () => {
    for (const [n, seed] of [
      [1, 7],
      [37, 99],
      [600, 424242],
    ] as const) {
      const rows = makeRows(n, seed);
      const legacy = legacySummarize(rows);
      const now = summarizeSegments(toStats(rows));
      expect(now!.bins, `n=${n} seed=${seed}`).toStrictEqual(legacy!.bins);
      expect(now!.weightedRqd, `n=${n} seed=${seed}`).toStrictEqual(legacy!.weightedRqd);
      expect(flat(now!.clsSum), `n=${n} seed=${seed}`).toStrictEqual(flat(legacy!.clsSum));
    }
  });

  it('空批返回 null（界面据此走空态，与抽取前一致）', () => {
    expect(summarizeSegments([])).toBeNull();
    expect(legacySummarize([])).toBeNull();
  });
});

describe('统计口径本身（钉死到能被手算复核的程度）', () => {
  const seg = (p: Partial<StatsSegment>): StatsSegment => ({
    borehole_id: 1,
    thickness_m: 1,
    rqd: 50,
    rock_class: RockClass.III,
    integrity: IntegrityLevel.RelativelyIntact,
    ...p,
  });

  it('加权 RQD 的分母是总厚度，不是段数', () => {
    // 10m×RQD0 + 0.5m×RQD100：按厚度加权 = 50/10.5 = 4.761904…；按段数平均会得 50
    const s = summarizeSegments([seg({ thickness_m: 10, rqd: 0 }), seg({ thickness_m: 0.5, rqd: 100 })])!;
    expect(s.totalThickness).toBe(10.5);
    expect(s.weightedRqd).toBe((0 * 10 + 100 * 0.5) / 10.5);
  });

  it('全 0 厚不炸：加权 RQD 取 0', () => {
    const s = summarizeSegments([seg({ thickness_m: 0, rqd: 80 }), seg({ thickness_m: 0, rqd: 20 })])!;
    expect(s.totalThickness).toBe(0);
    expect(s.weightedRqd).toBe(0);
    expect(s.bins).toEqual([0, 0, 0, 0]);
  });

  it('RQD 分箱边界：25/50/75 归右档', () => {
    expect(rqdBin(24.99)).toBe(0);
    expect(rqdBin(25)).toBe(1);
    expect(rqdBin(50)).toBe(2);
    expect(rqdBin(75)).toBe(3);
    expect(RQD_BINS).toEqual(['0~25', '25~50', '50~75', '75~100']);
  });

  it('未分类段自成一档灰，不计入已分类数，但照样算进总厚与 RQD 分布', () => {
    const s = summarizeSegments([seg({ rock_class: null, thickness_m: 4, rqd: 10 }), seg({ thickness_m: 1 })])!;
    expect(s.classified).toBe(1);
    expect(s.totalThickness).toBe(5);
    expect(s.clsSum.get('未分类')).toEqual({ value: 4, color: '#9ca3af' });
    expect(s.clsSum.get(rockClassText(RockClass.III))).toEqual({
      value: 1,
      color: rockClassColor(RockClass.III),
    });
    expect(s.bins[0]).toBe(4); // 10 落在 0~25 档
  });

  it('完整性用最终生效值：人工覆盖优先于自动判级', () => {
    const rows: LegacyRow[] = [
      {
        thickness_m: 2,
        rqd: 40,
        rock_class: RockClass.IV,
        integrity_level: IntegrityLevel.Intact,
        integrity_override: IntegrityLevel.Broken,
      },
    ];
    const s = summarizeSegments(toStats(rows))!;
    expect(s.integSum.get(integrityLevelLabel[IntegrityLevel.Broken])!.value).toBe(2);
    expect(s.integSum.get(integrityLevelLabel[IntegrityLevel.Intact])).toBeUndefined();
  });
});

describe('groupByBorehole：按孔分组不重不漏', () => {
  const rows = toStats(makeRows(137, 555)); // borehole_id 分布在 1..7
  const holes = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, number: `ZK${id}` }));

  it('各孔段数之和 == 总段数，孤儿数为 0', () => {
    const { groups, orphanCount } = groupByBorehole(rows, holes);
    expect(groups).toHaveLength(7);
    expect(groups.reduce((a, g) => a + g.segmentCount, 0)).toBe(rows.length);
    expect(orphanCount).toBe(0);
  });

  it('分组顺序就是传进来的孔顺序；每孔的数字等于单独喂它的结果', () => {
    const { groups } = groupByBorehole(rows, holes.slice().reverse());
    expect(groups.map((g) => g.number)).toEqual(['ZK7', 'ZK6', 'ZK5', 'ZK4', 'ZK3', 'ZK2', 'ZK1']);
    for (const g of groups) {
      const solo = summarizeSegments(rows.filter((r) => r.borehole_id === g.boreholeId));
      expect(g.stats!.totalThickness).toStrictEqual(solo!.totalThickness);
      expect(g.stats!.bins).toStrictEqual(solo!.bins);
    }
  });

  it('没有分段的孔照样露面（stats=null），绝不悄悄少一个孔', () => {
    // 前 3 段分属孔 1/2/3（borehole_id = 1 + i%7），所以孔 4~7 应当以 stats=null 出现
    const { groups, orphanCount } = groupByBorehole(rows.slice(0, 3), holes);
    expect(orphanCount).toBe(0);
    const empties = groups.filter((g) => g.stats == null);
    expect(empties.map((g) => g.number)).toEqual(['ZK4', 'ZK5', 'ZK6', 'ZK7']);
    expect(empties.every((g) => g.segmentCount === 0)).toBe(true);
  });

  it('孔清单里没有的段计入 orphanCount，不被塞进任何孔', () => {
    const { groups, orphanCount } = groupByBorehole(rows, holes.slice(0, 3));
    expect(orphanCount).toBeGreaterThan(0);
    expect(groups.reduce((a, g) => a + g.segmentCount, 0) + orphanCount).toBe(rows.length);
  });
});

describe('项目汇总提示阈值（可设置，不是限制）', () => {
  it('键名与默认值', () => {
    expect(STATS_HINT_HOLES_KEY).toBe('stats.projectHintHoles');
    expect(STATS_HINT_HOLES_DEFAULT).toBe(100);
  });

  it('0 合法（= 不再提示）；不设上限；脏值退回默认', () => {
    expect(parseHintHoles('0')).toBe(0);
    expect(parseHintHoles('5000')).toBe(5000);
    expect(parseHintHoles('99999999')).toBe(99999999);
    expect(parseHintHoles(null)).toBe(100);
    expect(parseHintHoles(undefined)).toBe(100);
    expect(parseHintHoles('')).toBe(100);
    expect(parseHintHoles('-1')).toBe(100);
    expect(parseHintHoles('2.5')).toBe(100);
    expect(parseHintHoles('abc')).toBe(100);
  });
});
