// 全局状态的形状：界面状态 + 各域动作的签名。切片与 store 本体都按这里对接，视图只读它。

import type { Sql } from '../db';
import {
  type BoreholeInput,
  type BatchRow,
  type BoreholeRow,
  type ProjectInput,
  type ProjectRow,
  type RegradeResult,
  type RunStatRow,
  type SegmentClassificationWrite,
  type SegmentRow,
  type SplitPreview,
  type ProfileBoundaryKind,
  type ProfileBoundaryRow,
  type ProfileLineRow,
  type ProfilePoint,
} from '../db';
import { type BatchCommitItem, type BatchCommitResult } from '../db/batchImport';
import { type ProgressTask } from '../engine/perfUtils';
import type { RockSpecificationConfig } from '../engine/config';
import { type ImportPreview, type TemplateHoleParams } from '../engine/excelImport';

/** 'column' 是三维模型的历史键名；柱状图用 'chart'（两者不是一回事，别混）；报表 'report'、剖面 'section' */
export type TabKey = 'runs' | 'segments' | 'column' | 'chart' | 'stats' | 'report' | 'section' | 'settings' | 'manual';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

/** 数据库状态快照：体积、附件占用、上次备份与提醒（计划 8·S5）。字段只在界面展示与判定时用。 */
export interface DbStatus {
  dbPath: string;
  mainBytes: number;
  walBytes: number;
  shmBytes: number;
  totalBytes: number;
  pendingRestore: boolean;
  attachmentBytes: number;
  attachmentCount: number;
  holes: number;
  runs: number;
  segments: number;
  lastBackupAt: string | null;
  remindDays: number;
  sizeWarnMb: number;
  overdue: boolean;
  hint: string | null;
}

export interface RegradeTargets {
  total: number;
  auto: number;
  override: number;
}

export interface RegradeImpact {
  hole: RegradeTargets;
  project: RegradeTargets;
}

export interface AppState {
  db: Sql | null;
  config: RockSpecificationConfig;
  ready: boolean;
  initError: string | null;
  /** 字号比例（settings 键 ui.fontScale；1=标准）。整棵树随 rem 缩放，125%/150% 缩放下靠它补 */
  fontScale: number;
  /** 侧栏树是否折叠（计划 12·S6） */
  sidebarCollapsed: boolean;
  /** 数据库状态（体积、附件占用、上次备份、是否该提醒）；null = 还没查过 */
  dbStatus: DbStatus | null;
  /** 应用字号档位并落库（设置页与命令面板共用） */
  setFontScale: (ratio: number) => Promise<void>;
  /** 折叠/展开侧栏树（偏好记在 localStorage） */
  toggleSidebar: () => void;
  /** 重新读一遍库体积与备份提醒（备份成功、改阈值、进设置页时调用） */
  refreshDbStatus: () => Promise<void>;
  /** 一键备份：另存为 → VACUUM INTO（含 WAL）→ 记下备份时间 */
  backupNow: () => Promise<void>;
  /** 从备份恢复：选文件 → 校验 → 二次确认 → 自动留底 + 排队换身 → 退出重启 */
  restoreFromBackup: () => Promise<void>;
  busy: string | null;

  projects: ProjectRow[];
  projectId: number | null;
  boreholes: BoreholeRow[];
  boreholeId: number | null;

  batches: BatchRow[];
  runStats: RunStatRow[];
  segments: SegmentRow[];
  /** 回次明细是否已按当前孔取过（计划 11·S4：没打开过那一页就不拉上千行） */
  runStatsLoaded: boolean;
  /** 记录段条数：导入流程只要一个数，用 COUNT 拿，不为它拉整表 */
  runStatsCount: number;
  /** 切孔取数中：界面保留旧数据继续显示，只提示载入中（不闪白） */
  dataLoading: boolean;

  /** 剖面线（计划 7）：平面图与剖面图共用同一份，切项目就清空 */
  profileLines: ProfileLineRow[];
  /** 当前剖面线；null = 这个项目还没有剖面线 */
  profileLineId: number | null;
  /** 当前剖面线上人工圈定的地层界线 */
  profileBoundaries: ProfileBoundaryRow[];

  activeTab: TabKey;
  toasts: Toast[];

  init(): Promise<void>;
  toast(kind: Toast['kind'], text: string): void;
  dismissToast(id: number): void;
  setBusy(text: string | null): void;
  setTab(tab: TabKey): void;

  refreshProjects(): Promise<void>;
  selectProject(id: number | null): Promise<void>;
  saveProject(id: number | null, input: ProjectInput): Promise<number | null>;
  removeProject(id: number): Promise<void>;

  refreshBoreholes(): Promise<void>;
  selectBorehole(id: number | null): Promise<void>;
  saveBorehole(id: number | null, input: BoreholeInput): Promise<number | null>;
  /** 把模板参数区读到的孔参数写进已有钻孔（只写非空字段，空值不覆盖）；返回写入字段数 */
  applyTemplateParams(boreholeId: number, params: TemplateHoleParams): Promise<number>;
  /** 孔号在项目内不存在时，按模板参数新建钻孔并切到该孔 */
  createBoreholeFromTemplate(number: string, params: TemplateHoleParams): Promise<number | null>;
  removeBorehole(id: number): Promise<void>;
  refreshBoreholeData(): Promise<void>;
  /** 首次进入回次明细页时才拉该孔的记录段（已拉过不重复） */
  ensureRunStats(): Promise<void>;

  /** 读项目的剖面线（进剖面视图或切项目后调用） */
  refreshProfileLines(): Promise<void>;
  /** 读当前剖面线上的人工界线 */
  refreshProfileBoundaries(): Promise<void>;
  selectProfileLine(id: number | null): Promise<void>;
  /** 新建或修改剖面线；点数不足或写库失败返回 null，界面据此决定退不退绘制态 */
  saveProfileLine(
    id: number | null,
    name: string,
    points: readonly ProfilePoint[],
    note?: string,
  ): Promise<number | null>;
  /** 删剖面线（软件内确认：这条线上人工圈的界线一起删） */
  /** skipConfirm 仅供程序化调用（MCP）使用：人在界面上点删除时永远不传，确认框照旧弹 */
  removeProfileLine(id: number, skipConfirm?: boolean): Promise<void>;
  /** 新建或修改一条人工地层界线；同样返回 null 表示没存 */
  saveProfileBoundary(
    id: number | null,
    kind: ProfileBoundaryKind,
    points: readonly ProfilePoint[],
    note?: string,
  ): Promise<number | null>;
  removeProfileBoundary(id: number): Promise<void>;

  /** 解析 Excel → 预览（不落库）；startDepth 锚定起始深度 */
  previewFile(path: string, startDepth: number): Promise<ImportPreview>;
  /** 预览确认后落库（同钻孔旧批次整体替换） */
  /** 提交导入；targetBoreholeId 省略时用当前选中孔（批量导入必须显式指定，防串孔）。返回 false=没有可用目标孔 */
  commitImport(
    preview: ImportPreview,
    fileName: string,
    startDepth: number,
    targetBoreholeId?: number,
  ): Promise<boolean>;
  /** 批量逐孔提交（一孔一事务、失败互不影响）；返回按入参顺序的每孔结果，供界面列汇总 */
  commitBatch(
    items: BatchCommitItem[],
    onProgress?: (done: number, total: number, current: string) => void,
  ): Promise<BatchCommitResult[]>;

  saveSegmentEdits(writes: SegmentClassificationWrite[]): Promise<void>;
  /** 拆段前的只读预览（界面要看到两段各自多厚、n、S、RQD 再决定） */
  previewSegmentSplit(id: number, depth: number): Promise<SplitPreview>;
  /** 人工拆一段：只动分段边界，随后按当前判定表重算本孔判级 */
  splitSegmentAt(id: number, depth: number): Promise<boolean>;
  /** 人工合并若干相邻段 */
  mergeSegmentsAt(ids: readonly number[]): Promise<boolean>;
  /** 一键重算分段判级（本孔 / 全项目）：等级 + 围岩类别 + 依据一起重算，人工覆盖段不参与 */
  regradeSegments(scope: 'hole' | 'project'): Promise<RegradeResult | null>;
  /** 重算前的影响面（本孔 / 全项目各多少段、多少段人工覆盖不参与），给对话框用 */
  regradeImpact(): Promise<RegradeImpact | null>;
  applyConfig(config: RockSpecificationConfig): Promise<void>;

  /** 正在跑的长任务（多条并存）：状态栏据此画进度条与取消按钮 */
  tasks: ProgressTask[];
  /** 开一条长任务，返回任务 id；cancellable=false 表示这一步不可中断（如单个事务写库） */
  progressStart(label: string, total: number, cancellable?: boolean): number;
  progressStep(id: number, patch: { phase?: string; step?: number; done?: number; cancellable?: boolean }): void;
  progressEnd(id: number): void;
  /** 请求取消：长循环在下一个安全点停下；单事务这类不可中断的步骤不会被强杀 */
  progressCancel(id: number): void;
  /** 长循环每一步都问一次：取消过就不再写进度与结果 */
  taskCancelled(id: number): boolean;
}
