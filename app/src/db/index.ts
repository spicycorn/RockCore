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
export {
  parseProfilePoints,
  formatProfilePoints,
  listProfileLines,
  createProfileLine,
  updateProfileLine,
  deleteProfileLine,
  listProfileBoundaries,
  createProfileBoundary,
  updateProfileBoundary,
  deleteProfileBoundary,
} from './profile';
export { listProjects, createProject, updateProject, deleteProject } from './projects';
export type {
  ProjectRow,
  BoreholeRow,
  BatchRow,
  RunStatRow,
  SegmentRow,
  ProjectInput,
  ProfilePoint,
  ProfileBoundaryKind,
  ProfileLineRow,
  ProfileBoundaryRow,
  BoreholeInput,
  ImportBatchInput,
  SegmentClassificationWrite,
  AttachmentRow,
  AttachmentFullRow,
} from './rows';
export {
  segmentF02,
  effectiveF02,
  listSegments,
  listProjectSegments,
  saveSegmentClassifications,
  previewSplit,
  splitSegment,
  mergeSegments,
  countRegradeTargets,
  regradeAutoIntegrity,
} from './segments';
export type { SegmentSplitResult, SplitSide, SplitPreview, RegradeResult } from './segments';
export { getSetting, setSetting } from './settings';
export { runOps } from './sql';
export type { Sql } from './sql';
