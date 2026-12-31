/**
 * 单孔标准柱状图的**数据装配层**。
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
 *
 * 目录分工：options 出图选项与设置页存法互转 · scale 深度↔毫米换算、主刻度与分页 ·
 * bands 岩性带、RQD 阶梯、注记与表头 · types 输入输出形状 · 这里只做装配与文件名。
 */

import { buildDepthBands } from '../boreholeGeometry';
import { IntegrityLevel, integrityLevelLabel } from '../enums';

import { LEGEND_CLASSES, buildHeader, buildNotes, buildRqdRuns, factsOf, resolveDepth } from './bands';
import type { ColumnOptions } from './options';
import { PAPER_SIZES_MM, normalizeColumnOptions } from './options';
import { round } from '../parse';
import { buildTicks, fmtDepth, mmPerM, paginate, pickMajorTickM } from './scale';
import type { ColumnChartModel, ColumnChartSource } from './types';

export {
  PAPER_SIZES_MM,
  SCALE_PRESETS,
  DEFAULT_COLUMN_OPTIONS,
  normalizeColumnOptions,
  CHART_SETTING_DEFAULTS,
  CHART_SETTING_KEYS,
  parseChartSettings,
  chartSettingsToOptions,
} from './options';
export type { PaperKey, ColumnOptions, NormalizedColumnOptions } from './options';
export { mmPerM, pickMajorTickM, paperPixelSize } from './scale';
export type {
  ColumnSegmentInput,
  ColumnBoreholeInput,
  ColumnProjectInput,
  ColumnChartSource,
  SegmentFacts,
  ChartBand,
  DepthTick,
  RqdRun,
  NoteLine,
  ChartPage,
  ChartHeader,
  ColumnChartModel,
  ChartSettings,
  ChartSettingKind,
} from './types';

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
