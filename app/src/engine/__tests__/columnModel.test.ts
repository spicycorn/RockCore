/**
 * 柱状图装配层用例（计划 5·S2 的验收依据）。
 *
 * 这里断言的全是"出图会不会出错但人不发现"的那类问题：
 * 页与页之间深度接不上、分段被页界腰斩、未记录段被当成有数据、RQD 跨缺口连线、
 * 比例尺换算错位、参数填错就整页画不出来。
 */

import { describe, expect, it } from 'vitest';
import { buildDepthBands } from '../boreholeGeometry';
import { IntegrityLevel, RockClass } from '../enums';
import {
  buildColumnChartModel,
  chartSettingsToOptions,
  columnChartFileName,
  mmPerM,
  normalizeColumnOptions,
  columnChartPageFileName,
  paperPixelSize,
  parseChartSettings,
  pickMajorTickM,
  CHART_SETTING_DEFAULTS,
  CHART_SETTING_KEYS,
  type ColumnChartSource,
  type ColumnSegmentInput,
} from '../columnModel';

function seg(
  partial: Partial<ColumnSegmentInput> & { id: number; depth_start: number; depth_end: number },
): ColumnSegmentInput {
  return {
    seq: partial.id,
    thickness_m: partial.depth_end - partial.depth_start,
    run_count: 2,
    total_pieces: 20,
    spacing_cm: 30,
    rqd: 60,
    integrity_level: IntegrityLevel.RelativelyIntact,
    integrity_override: null,
    rock_class: RockClass.III,
    basis: null,
    adjust_note: null,
    ...partial,
  };
}

const BOREHOLE = {
  number: 'ZK12',
  orifice_elevation: 421.35,
  total_depth: 60,
  measured_depth: 60.2,
  groundwater_depth: 12.5,
  azimuth: 120,
  inclination_angle: 85,
  orifice_x: 512345.6,
  orifice_y: 3211234.5,
};

const PROJECT = { project_number: 'GC2026-031', name: '某水电站坝址', phase: '详细勘察' };

function source(segments: readonly ColumnSegmentInput[], totalDepth = 60): ColumnChartSource {
  return {
    project: PROJECT,
    borehole: { ...BOREHOLE, total_depth: totalDepth },
    segments,
    generatedAt: '2026-12-17',
  };
}

describe('比例尺与幅面换算', () => {
  it('1:50 / 1:100 / 1:200 的图面毫米数正确（1m 深度分别画 20 / 10 / 5 mm）', () => {
    expect(mmPerM(50)).toBe(20);
    expect(mmPerM(100)).toBe(10);
    expect(mmPerM(200)).toBe(5);
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 6 })]), { scale: 50 });
    const band = m.pages[0]!.bands[0]!;
    expect(band.heightMm).toBeCloseTo(120, 6);
  });

  it('A4 纵向 300dpi 是 2480×3508 像素；横向前后长边互换', () => {
    expect(paperPixelSize(210, 297, 300)).toEqual({ w: 2480, h: 3508 });
    const portrait = buildColumnChartModel(source([]), { paper: 'A4', landscape: false });
    const landscape = buildColumnChartModel(source([]), { paper: 'A4', landscape: true });
    expect(portrait.paper).toEqual({ wMm: 210, hMm: 297 });
    expect(landscape.paper).toEqual({ wMm: 297, hMm: 210 });
  });

  it('主刻度按"图面上至少约 9mm 一个"自适应选档', () => {
    expect(pickMajorTickM(100)).toBe(1); // 1m → 10mm
    expect(pickMajorTickM(200)).toBe(2); // 2m → 10mm
    expect(pickMajorTickM(500)).toBe(5);
    expect(pickMajorTickM(50)).toBe(0.5); // 0.5m → 10mm
  });
});

describe('分页（页界不切断分段）', () => {
  // A4 纵向 · 默认页边距 10、图头 30、页脚 16（图例条）→ 每页绘图区 231mm，1:100 下约 23.1m
  const threeSegments = [
    seg({ id: 1, depth_start: 0, depth_end: 20 }),
    seg({ id: 2, depth_start: 20, depth_end: 40 }),
    seg({ id: 3, depth_start: 40, depth_end: 60 }),
  ];

  it('三段各 20m 在 1:100 下排成三页，每页恰好一整段、页界落在段界', () => {
    const m = buildColumnChartModel(source(threeSegments), { scale: 100 });
    expect(m.pages).toHaveLength(3);
    expect(m.pages.map((p) => [p.fromM, p.toM])).toEqual([
      [0, 20],
      [20, 40],
      [40, 60],
    ]);
    for (const p of m.pages) {
      expect(p.bands.filter((b) => b.kind === 'segment')).toHaveLength(1);
      expect(p.bands.some((b) => b.continuedTo || b.continuedFrom)).toBe(false);
    }
  });

  it('各页深度区间首尾相接、不重叠，并集正好是 0 到出图孔深', () => {
    const m = buildColumnChartModel(
      source([
        seg({ id: 1, depth_start: 0, depth_end: 7.3 }),
        seg({ id: 2, depth_start: 7.3, depth_end: 23.55 }),
        seg({ id: 3, depth_start: 23.55, depth_end: 24 }),
        seg({ id: 4, depth_start: 24, depth_end: 48.9 }),
      ]),
      { scale: 100 },
    );
    expect(m.pages.length).toBeGreaterThan(1);
    let cursor = 0;
    for (const p of m.pages) {
      expect(p.fromM).toBeCloseTo(cursor, 6);
      expect(p.toM).toBeGreaterThan(p.fromM);
      // 页内的带也必须首尾相接
      let inner = p.fromM;
      for (const b of p.bands) {
        expect(b.depthStart).toBeCloseTo(inner, 6);
        inner = b.depthEnd;
      }
      expect(inner).toBeCloseTo(p.toM, 6);
      cursor = p.toM;
    }
    expect(cursor).toBeCloseTo(m.depthUsed.valueM, 6);
  });

  it('只有一段高过一整页时才允许切开该段，并且两页都有续页标记', () => {
    // 1:200 下 50m 段 = 250mm > 235mm 一页
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 50 })], 50), { scale: 200 });
    expect(m.pages.length).toBe(2);
    expect(m.pages[0]!.bands[0]!.continuedTo).toBe(true);
    expect(m.pages[0]!.bands[0]!.continuedFrom).toBe(false);
    expect(m.pages[1]!.bands[0]!.continuedFrom).toBe(true);
    expect(m.pages[1]!.continuationLabel).toContain('续页');
    expect(m.pages[1]!.continuationLabel).toContain('ZK12');
    // 切开也不能丢深度：两页首尾相接覆盖 0–50m
    expect(m.pages[1]!.fromM).toBeCloseTo(m.pages[0]!.toM, 6);
    expect(m.pages[1]!.toM).toBeCloseTo(50, 6);
    // 切开的后半段在说明栏里写"接上页"，而不是重复整段指标
    expect(m.pages[1]!.notes.some((n) => n.text.startsWith('接上页'))).toBe(true);
  });

  it('首页绘图区从图头下方开始，续页从续页条下方开始', () => {
    const m = buildColumnChartModel(source(threeSegments), { scale: 100 });
    expect(m.pages[0]!.plotTopMm).toBeCloseTo(10 + 30, 6);
    expect(m.pages[1]!.plotTopMm).toBeCloseTo(10 + 12, 6);
    expect(m.pages[1]!.continuationLabel).toContain('20.00–40.00m');
  });
});

describe('未记录段与 RQD 折线', () => {
  const withGaps = [
    seg({ id: 1, depth_start: 0, depth_end: 10 }),
    seg({ id: 2, depth_start: 20, depth_end: 30, rqd: 80 }),
  ];

  it('gap 带与 buildDepthBands 的输出逐区间一致（同一口径，出图不另写一份间隙逻辑）', () => {
    const m = buildColumnChartModel(source(withGaps, 40), { scale: 200 });
    const expected = buildDepthBands(withGaps, 40).map((b) => [b.d0, b.d1, b.seg == null ? 'gap' : 'segment']);
    const actual = m.pages.flatMap((p) => p.bands).map((b) => [b.depthStart, b.depthEnd, b.kind]);
    expect(actual).toEqual(expected);
  });

  it('RQD 折线在未记录段处断开，绝不跨缺口连线', () => {
    const m = buildColumnChartModel(source(withGaps, 40), { scale: 200 });
    const runs = m.pages[0]!.rqdRuns;
    expect(runs).toHaveLength(2);
    expect(runs[0]!.points.at(-1)!.rqd).toBe(60);
    expect(runs[1]!.points[0]!.rqd).toBe(80);
    // 断口处两段不能相接：上一 run 的底 < 下一 run 的顶
    expect(runs[0]!.bottomMm).toBeLessThan(runs[1]!.topMm);
  });

  it('图例里写明未记录段不插值，且口径说明含"岩性未录入"', () => {
    const m = buildColumnChartModel(source(withGaps, 40));
    expect(m.legend.gapLabel).toContain('不插值');
    expect(m.header.caliber).toContain('岩性未录入');
    expect(m.header.caliber).toContain('不插值');
    // 口径说明由模型自己带着走：图面上没有岩性栏不是漏画，是库里就没有这个字段
    expect(m.legend.rockClasses.map((r) => r.numeral).join('')).toBe('ⅠⅡⅢⅣⅤ');
    expect(m.legend.integrities).toHaveLength(5);
  });
});

describe('空孔与极端输入不报错', () => {
  it('没有任何分段：只出 warning，仍然画出未记录带与页', () => {
    const m = buildColumnChartModel(source([], 12), { scale: 200 });
    expect(m.pages.length).toBeGreaterThanOrEqual(1);
    expect(m.pages[0]!.bands.every((b) => b.kind === 'gap')).toBe(true);
    expect(m.warnings.some((w) => w.includes('还没有分段数据'))).toBe(true);
  });

  it('单段、孔深 0、连 borehole 都没有：不抛错', () => {
    expect(() => buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 3 })], 3))).not.toThrow();
    const empty = buildColumnChartModel({ project: null, borehole: null, segments: [] });
    expect(empty.depthUsed.valueM).toBe(0);
    expect(empty.warnings.some((w) => w.includes('孔深为 0'))).toBe(true);
    expect(empty.header.fields.every((f) => f.value !== '')).toBe(true);
  });

  it('分段比档案孔深还深：按较大者出图并提醒（不静默截断）', () => {
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 25 })], 20), { scale: 200 });
    expect(m.depthUsed.valueM).toBe(25);
    expect(m.warnings.some((w) => w.includes('大于档案孔深'))).toBe(true);
    expect(m.pages[0]!.toM).toBeCloseTo(25, 6);
  });

  it('未查出类别的段：类别留空并给 warning，图面不会编一个类别出来', () => {
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 5, rock_class: null })], 5));
    expect(m.pages[0]!.bands[0]!.seg!.classNumeral).toBeNull();
    expect(m.warnings.some((w) => w.includes('还没查出围岩类别'))).toBe(true);
  });
});

describe('人工覆盖与溯源进图面', () => {
  it('覆盖值优先于自动判级，并标记为人工', () => {
    const m = buildColumnChartModel(
      source(
        [
          seg({
            id: 1,
            depth_start: 0,
            depth_end: 5,
            integrity_level: IntegrityLevel.RelativelyIntact,
            integrity_override: IntegrityLevel.Intact,
            rock_class: RockClass.II,
          }),
        ],
        5,
      ),
    );
    const f = m.pages[0]!.bands[0]!.seg!;
    expect(f.level).toBe(IntegrityLevel.Intact);
    expect(f.overridden).toBe(true);
    expect(f.classNumeral).toBe('Ⅱ');
    expect(m.pages[0]!.notes.some((n) => n.text.includes('人工'))).toBe(true);
  });

  it('人工拆合的溯源写进说明栏（超长的截断，不把版面挤爆）', () => {
    const long = '2026-12-17 10:02 由第 3 段在 12.40m 拆分而来 | 回次 5 跨拆分点，按比例摊派';
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 5, adjust_note: long })], 5));
    const note = m.pages[0]!.notes.find((n) => n.text.startsWith('◂'));
    expect(note).toBeDefined();
    expect(note!.text.length).toBeLessThanOrEqual(40);
  });
});

describe('出图参数只挡误输入、不设业务上限', () => {
  it('比例尺 0 / NaN / 超范围都被纠正并记进 corrections（不是静默改）', () => {
    expect(normalizeColumnOptions({ scale: 0 }).corrections.length).toBeGreaterThan(0);
    expect(normalizeColumnOptions({ scale: 0 }).scale).toBe(1);
    expect(normalizeColumnOptions({ scale: Number.NaN }).scale).toBe(100);
    expect(normalizeColumnOptions({ scale: 12345678 }).scale).toBe(100000);
    expect(normalizeColumnOptions({ scale: 75 }).scale).toBe(75);
    expect(normalizeColumnOptions({ scale: 75 }).corrections).toEqual([]);
  });

  it('自定义纸张可用（不设业务上限），但过小过大会被夹住', () => {
    const big = normalizeColumnOptions({ customPaperMm: { w: 1200, h: 900 } });
    expect(big.customPaperMm).toEqual({ w: 1200, h: 900 });
    expect(normalizeColumnOptions({ customPaperMm: { w: 1, h: 1 } }).customPaperMm).toEqual({ w: 60, h: 60 });
  });

  it('页边距吃掉绘图区时给 warning，而不是画出空白页或抛错', () => {
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 10 })], 10), {
      scale: 50,
      marginMm: 60,
      headerMm: 200,
      footerMm: 100,
    });
    expect(m.warnings.some((w) => w.includes('绘图区'))).toBe(true);
    expect(m.pages.length).toBeGreaterThan(0);
  });

  it('分栏最小宽度超过可用宽度时提醒（A4 竖着塞不下就直说）', () => {
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 5 })], 5), {
      columns: { depthAxisMm: 60, coreMm: 60, classMm: 60, integrityMm: 60, rqdMm: 60, noteMinMm: 80 },
    });
    expect(m.warnings.some((w) => w.includes('超过可用宽度'))).toBe(true);
  });
});

describe('刻度与说明栏可读性', () => {
  it('主刻度带深度标注、副刻度只有短划；标注保留两位小数', () => {
    const m = buildColumnChartModel(source([seg({ id: 1, depth_start: 0, depth_end: 12 })], 12), { scale: 100 });
    const ticks = m.pages[0]!.ticks;
    expect(ticks.filter((t) => t.major).map((t) => t.label)).toEqual([
      '0.00',
      '1.00',
      '2.00',
      '3.00',
      '4.00',
      '5.00',
      '6.00',
      '7.00',
      '8.00',
      '9.00',
      '10.00',
      '11.00',
      '12.00',
    ]);
    expect(ticks.some((t) => !t.major && t.label === null)).toBe(true);
  });

  it('段太薄放不下两行时把说明往下推（pushed）且相邻标注不重叠', () => {
    const thin = Array.from({ length: 14 }, (_, i) =>
      seg({
        id: i + 1,
        depth_start: i * 0.5,
        depth_end: i * 0.5 + 0.5,
      }),
    );
    const m = buildColumnChartModel(source(thin, 7), { scale: 100 });
    const notes = m.pages[0]!.notes;
    expect(notes.some((n) => n.pushed)).toBe(true);
    const rowH = m.options.textHeightMm * 1.4;
    for (let i = 1; i < notes.length; i++) {
      expect(notes[i]!.yMm - notes[i - 1]!.yMm).toBeGreaterThanOrEqual(rowH - 1e-6);
    }
  });
});

describe('导出文件名与像素', () => {
  it('孔号里的非法文件名字符被替换，文件名含孔号与比例尺', () => {
    expect(columnChartFileName('ZK12/2#A', 100, 'svg')).toBe('ZK12_2#A_柱状图_1比100.svg');
    expect(columnChartFileName('   ', 200, 'png')).toBe('钻孔_柱状图_1比200.png');
  });

  it('多页导出自动带页码且互不覆盖；单页保持原名', () => {
    const base = 'ZK12_柱状图_1比100.png';
    expect(columnChartPageFileName(base, 0, 1)).toBe(base);
    expect(columnChartPageFileName(base, 0, 3)).toBe('ZK12_柱状图_1比100_第1页.png');
    expect(columnChartPageFileName(base, 2, 3)).toBe('ZK12_柱状图_1比100_第3页.png');
    const three = [0, 1, 2].map((i) => columnChartPageFileName(base, i, 3));
    expect(new Set(three).size).toBe(3);
    // 没有扩展名时也要能加分页后缀，不能把名字拼坏
    expect(columnChartPageFileName('柱状图', 1, 2)).toBe('柱状图_第2页.png');
  });

  it('dpi 可改：同一张纸 dpi 翻倍则像素近似翻倍', () => {
    const a = paperPixelSize(210, 297, 150);
    const b = paperPixelSize(210, 297, 300);
    expect(b.w - a.w * 2).toBeLessThanOrEqual(2);
    expect(b.h - a.h * 2).toBeLessThanOrEqual(2);
  });
});

describe('出图参数的持久化（settings 键 ↔ 出图参数）', () => {
  it('每个可设置项都有 settings 键：字段与键都不重名，且默认值的每个字段都能落库', () => {
    const fields = CHART_SETTING_KEYS.map((k) => k.field);
    expect(new Set(fields).size).toBe(fields.length);
    expect(new Set(CHART_SETTING_KEYS.map((k) => k.key)).size).toBe(CHART_SETTING_KEYS.length);
    for (const f of Object.keys(CHART_SETTING_DEFAULTS)) expect(fields).toContain(f);
    expect(CHART_SETTING_KEYS.every((k) => k.key.startsWith('chart.'))).toBe(true);
  });

  it('空串、缺键、手滑写错都回落默认（一次误输入不能毁掉整张图的排版）', () => {
    expect(parseChartSettings({}).scale).toBe(100);
    expect(parseChartSettings({ 'chart.scale': '' }).scale).toBe(100);
    expect(parseChartSettings({ 'chart.scale': 'abc' }).scale).toBe(100);
    expect(parseChartSettings({ 'chart.paper': 'A3' }).paper).toBe('A3');
    expect(parseChartSettings({ 'chart.paper': 'B5' }).paper).toBe('A4');
    expect(parseChartSettings({ 'chart.landscape': '1' }).landscape).toBe(true);
    expect(parseChartSettings({ 'chart.landscape': 'true' }).landscape).toBe(true);
    expect(parseChartSettings({ 'chart.landscape': '0' }).landscape).toBe(false);
  });

  it('自定义幅面要两个值都 >0 才生效（只填一个当没填）；导出 dpi 与纸面尺寸互不干扰', () => {
    const half = chartSettingsToOptions({ ...CHART_SETTING_DEFAULTS, customPaperW: 300, customPaperH: 0 });
    expect(half.customPaperMm).toBeNull();
    const full = chartSettingsToOptions({ ...CHART_SETTING_DEFAULTS, customPaperW: 300, customPaperH: 400 });
    expect(full.customPaperMm).toEqual({ w: 300, h: 400 });
    expect(paperPixelSize(300, 400, CHART_SETTING_DEFAULTS.exportDpi)).toEqual({ w: 3543, h: 4724 });
  });
});
