// 柱状图的输入与输出形状：界面与导出都按这些结构对接，绘制细节不在这里。

import { IntegrityLevel, RockClass } from '../enums';

import type { NormalizedColumnOptions, PaperKey } from './options';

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
export type ChartSettingKind = 'num' | 'bool' | 'paper';
