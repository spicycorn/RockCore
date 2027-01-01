/**
 * 数据访问层对外出口：UI 与 agent 只从这里取数，不直接 import 分域文件。
 * 分域文件里的 SQL 与助手不外泄——需要跨模块共用的东西必须显式出现在这里。
 */

export { listAttachments, getAttachment, addAttachments, deleteAttachment } from './attachments';
export { saveImport, listBatches, listRunStats, countRunStats } from './batches';
export {
  listBoreholes,
  createBorehole,
  updateBorehole,
  templateParamsToPatch,
  updateBoreholeParams,
  deleteBorehole,
} from './boreholes';
export type { BoreholeParamColumn, BoreholeParamPatch } from './boreholes';
export { listProjects, createProject, updateProject, deleteProject } from './projects';
export type {
  ProjectRow,
  BoreholeRow,
  BatchRow,
  RunStatRow,
  SegmentRow,
  ProjectInput,
  BoreholeInput,
  ImportBatchInput,
  AttachmentRow,
  AttachmentFullRow,
} from './rows';
export {
  segmentF02,
  effectiveF02,
  listSegments,
  listProjectSegments,
  previewSplit,
  splitSegment,
  mergeSegments,
} from './segments';
// 判级落库那一簇（保存并重算 / 一键重算 / 导出前对账）在 db/regrade.ts：派生字段只有那一处能写
export {
  assertClassesUpToDate,
  countRegradeTargets,
  countStaleClasses,
  regradeHoleSegments,
  saveSegmentFieldsAndRegrade,
} from './regrade';
export type { SegmentSplitResult, SplitSide, SplitPreview } from './segments';
export type { RegradeResult, SegmentFieldWrite } from './regrade';
export { getSetting, setSetting } from './settings';
export { runOps } from './sql';
export type { Sql } from './sql';
