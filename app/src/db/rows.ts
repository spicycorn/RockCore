// 表行类型与写入参类型：跨模块共用的数据形状只在这里定义一次。

import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../engine/enums';

// ---------------------------------------------------------------------------
// 行类型（与 schema.ts 列一一对应）
// ---------------------------------------------------------------------------

export interface ProjectRow {
  id: number;
  project_number: string;
  name: string;
  phase: string;
  cave_axis_azimuth: number | null;
  /** 报表抬头三列（v7）：留空 = 走全局默认，不代表"这里就该空着" */
  survey_unit: string;
  compiler: string;
  reviewer: string;
  created_at: string;
}
export interface BoreholeRow {
  id: number;
  project_id: number;
  number: string;
  orifice_elevation: number | null;
  total_depth: number | null;
  /** 测量深度：仅作与 Σ回次进尺 核对的参考，不参与出图 */
  measured_depth: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_z: number | null;
}
export interface BatchRow {
  id: number;
  borehole_id: number;
  file_name: string;
  imported_at: string;
  start_depth: number;
  run_count: number;
}
export interface RunStatRow {
  id: number;
  batch_id: number;
  run_no: number;
  part_index: number;
  part_total: number;
  depth_start: number;
  depth_end: number;
  run_length_m: number;
  run_total_length_m: number;
  frag_count: number | null;
  frag_length_cm: number | null;
  pieces: string;
  total_pieces: number;
  joint_count: number;
  rqd: number;
  avg_spacing_cm: number;
  /** 取芯率（%）；v2 及更早的旧数据行为 null */
  recovery: number | null;
  /** 1 = 破碎段（v13 模板「长度，破碎」记录）；旧数据为 0 */
  broken: number;
}
export interface SegmentRow {
  id: number;
  borehole_id: number;
  batch_id: number;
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
  rock_type: number;
  structure_type: number;
  hardness: number;
  homogeneity: number;
  groundwater: number;
  cave_angle_lt30: number | null;
  rock_class: number | null;
  basis: string | null;
  /** 判定时的表 F.0.2 方案名（v9 专用列）；NULL = 改造前判的或还没判过 */
  f02_profile: string | null;
  /** 人工拆分/合并的溯源说明（v6 专用列）；分类保存不会覆盖它 */
  adjust_note: string | null;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// 项目 / 钻孔
// ---------------------------------------------------------------------------

export interface ProjectInput {
  project_number: string;
  name: string;
  phase: string;
  cave_axis_azimuth: number | null;
  /** 报表抬头三列：可省略（旧调用点不必一起改），落库时空串 */
  survey_unit?: string;
  compiler?: string;
  reviewer?: string;
}

export interface BoreholeInput {
  number: string;
  orifice_elevation: number | null;
  total_depth: number | null;
  measured_depth: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_z: number | null;
}

// ---------------------------------------------------------------------------
// 导入落库（同钻孔旧批次整体替换，对齐 1.x 语义）
// ---------------------------------------------------------------------------

export interface ImportBatchInput {
  fileName: string;
  startDepth: number;
  runCount: number;
}

/** 段 F.0.2 参数 + 覆盖等级 + 分类结果的整体回写（分类在内存重算后落库） */
export interface SegmentClassificationWrite {
  id: number;
  integrityOverride: IntegrityLevel | null;
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
  homogeneity: RockHomogeneity;
  groundwater: GroundwaterCondition;
  caveAngleLt30: boolean | null;
  rockClass: RockClass | null;
  basis: string | null;
  /** 本次分类所用的方案名（写进 v9 溯源列；绝不借用 basis） */
  f02Profile: string | null;
}

// ---------------------------------------------------------------------------
// 钻孔附件（岩心照片等）：base64 内嵌存储，只做预览查看，不与数据行绑定
// ---------------------------------------------------------------------------

/** 附件列表行（不含 data_b64，避免整表加载大字段） */
export interface AttachmentRow {
  id: number;
  borehole_id: number;
  file_name: string;
  mime: string;
  size_bytes: number;
  created_at: string;
}
export interface AttachmentFullRow extends AttachmentRow {
  data_b64: string;
}
