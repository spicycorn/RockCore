/**
 * 全局应用状态（zustand）：数据 + 动作。视图只做渲染与交互编排。
 */

import { create } from 'zustand';
import type { Sql } from '../db/repos';
import { getSetting, setSetting } from '../db/repos';
import { askConfirmAsync } from '../components/ui';
import {
  backupStamp,
  backupSettings,
  formatBytes,
  healthBlocker,
  healthSummary,
  remindText,
  recordBackup,
  restoreDoneText,
  shouldRemindBackup,
  sizeWarnText,
  suggestBackupName,
} from '../lib/backup';
import { backupDatabase, dbSizes, isTauri, stageRestore, verifyBackup } from '../lib/tauri';
import { pickBackupFile, saveFileAs } from '../lib/dialogs';
import {
  createBorehole,
  createProject,
  deleteBorehole,
  deleteProject,
  countRegradeTargets,
  countRunStats,
  listBatches,
  listBoreholes,
  listProjects,
  listRunStats,
  listSegments,
  mergeSegments,
  previewSplit,
  regradeAutoIntegrity,
  saveImport,
  saveSegmentClassifications,
  splitSegment,
  updateBorehole,
  updateBoreholeParams,
  updateProject,
  templateParamsToPatch,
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
  createProfileBoundary,
  createProfileLine,
  deleteProfileBoundary,
  deleteProfileLine,
  listProfileBoundaries,
  listProfileLines,
  updateProfileBoundary,
  updateProfileLine,
  type ProfileBoundaryKind,
  type ProfileBoundaryRow,
  type ProfileLineRow,
  type ProfilePoint,
} from '../db/repos';
import { commitBatchItems, type BatchCommitItem, type BatchCommitResult } from '../db/batchImport';
import { dropTask, newTask, stepTask, type ProgressTask } from '../engine/perfUtils';
import { loadConfig, openDatabase, saveConfig } from '../db/database';
import type { RockSpecificationConfig } from '../engine/config';
import { defaultConfig } from '../engine/config';
import {
  applyDepthAnchor,
  previewWorkbook,
  rebuildSegments,
  type ImportPreview,
  type TemplateHoleParams,
} from '../engine/excelImport';
import { DEFAULT_FONT_SCALE, FONT_SCALE_KEY, fontScaleVars, parseFontScale } from '../lib/theme';
import { MANUAL_SEEN_KEY, MANUAL_SEEN_MARK } from '../manual/manual';

/** 侧栏折叠是"界面偏好"不是工程数据，放 localStorage（不进库，免得多一台机器多一份迁移） */
const SIDEBAR_KEY = 'rockcore.sidebarCollapsed';

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(v: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0');
  } catch {
    /* 隐私模式或无 localStorage：忽略，只是偏好 */
  }
}

/** 把字号比例写到 :root（整棵界面按 rem 缩放；纯判据在 lib/theme.ts 里，可测） */
function applyFontScale(ratio: number): void {
  for (const [k, v] of Object.entries(fontScaleVars(ratio))) document.documentElement.style.setProperty(k, v);
}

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

interface AppState {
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

/** 同一钻孔的回次明细并发请求只跑一次（切页与刷新可能同时触发） */
let runStatsInFlight: number | null = null;

/** 长任务编号（状态栏进度条用它认任务） */
let taskSeq = 1;

let toastSeq = 1;

export const useApp = create<AppState>((set, get) => {
  // 写动作成功后统一走这里：dbStatus 是库级汇总（孔/回次/段/附件计数），
  // 过去只有 init 与备份两个刷新点，界面状态栏与 MCP ui_state 会滞后于库（重测 R-07）
  const afterWrite = async (): Promise<void> => {
    await get().refreshDbStatus();
  };
  return {
    db: null,
    config: defaultConfig(),
    ready: false,
    initError: null,
    fontScale: DEFAULT_FONT_SCALE,
    sidebarCollapsed: readSidebarCollapsed(),
    dbStatus: null,
    busy: null,

    projects: [],
    projectId: null,
    boreholes: [],
    boreholeId: null,
    profileLines: [],
    profileLineId: null,
    profileBoundaries: [],

    batches: [],
    runStats: [],
    segments: [],
    runStatsLoaded: false,
    runStatsCount: 0,
    dataLoading: false,

    activeTab: 'runs',
    toasts: [],
    tasks: [],

    async init() {
      try {
        const db = await openDatabase();
        const config = await loadConfig(db);
        // 字号档位要在首屏之前就生效，否则先看到标准档再跳一下
        const fontScale = parseFontScale(await getSetting(db, FONT_SCALE_KEY));
        applyFontScale(fontScale);
        set({ db, config, ready: true, fontScale });
        await get().refreshProjects();
        // 备份提醒只在启动时算一次：够醒目（状态栏常驻 + 一次提示），又不会每切一个孔就唠叨
        await get().refreshDbStatus();
        const s = get().dbStatus;
        if (s?.overdue === true && s.hint != null) get().toast('warn', s.hint);
        // 说明书每个版本自动打开一次：升级后新内容也能被看到；此后从视图菜单/设置页进
        if ((await getSetting(db, MANUAL_SEEN_KEY)) !== MANUAL_SEEN_MARK) {
          await setSetting(db, MANUAL_SEEN_KEY, MANUAL_SEEN_MARK);
          set({ activeTab: 'manual' });
        }
      } catch (ex) {
        set({ initError: ex instanceof Error ? ex.message : String(ex) });
      }
    },

    async setFontScale(ratio) {
      const value = parseFontScale(String(ratio));
      set({ fontScale: value });
      applyFontScale(value);
      const db = get().db;
      if (db != null) await setSetting(db, FONT_SCALE_KEY, String(value));
    },
    toggleSidebar() {
      set((s) => {
        const next = !s.sidebarCollapsed;
        writeSidebarCollapsed(next);
        return { sidebarCollapsed: next };
      });
    },

    async refreshDbStatus() {
      const db = get().db;
      if (db == null) return;
      const { days, sizeWarnMb, lastBackupAt } = await backupSettings(db);
      let sizes = { dbPath: '', mainBytes: 0, walBytes: 0, shmBytes: 0, totalBytes: 0, pendingRestore: false };
      if (isTauri()) {
        try {
          sizes = await dbSizes();
        } catch (ex) {
          // 体积读不到不影响使用，但要留话，不能让界面显示 0 B 当作事实
          console.warn('读取库文件体积失败', ex);
        }
      }
      const agg = await db.select<{ attBytes: number; attCount: number; holes: number; runs: number; segs: number }>(
        `SELECT
         (SELECT COALESCE(sum(size_bytes), 0) FROM attachments) AS attBytes,
         (SELECT count(*) FROM attachments) AS attCount,
         (SELECT count(*) FROM boreholes) AS holes,
         (SELECT count(*) FROM run_stats) AS runs,
         (SELECT count(*) FROM segments) AS segs`,
      );
      const row = agg[0] ?? { attBytes: 0, attCount: 0, holes: 0, runs: 0, segs: 0 };
      const overdue = shouldRemindBackup(lastBackupAt, days, Date.now());
      set({
        dbStatus: {
          ...sizes,
          attachmentBytes: row.attBytes,
          attachmentCount: row.attCount,
          holes: row.holes,
          runs: row.runs,
          segments: row.segs,
          lastBackupAt,
          remindDays: days,
          sizeWarnMb,
          overdue,
          hint: overdue ? remindText(lastBackupAt, days, Date.now()) : sizeWarnText(sizes.totalBytes, sizeWarnMb),
        },
      });
    },

    async backupNow() {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (!isTauri()) {
        toast('warn', '备份要桌面版：浏览器开发模式访问不了本机文件。');
        return;
      }
      const dest = await saveFileAs(suggestBackupName(Date.now()), ['db']);
      if (dest == null) return; // 取消就不产生任何文件
      const taskId = progressStart('备份数据库', 0, false);
      progressStep(taskId, { phase: '正在把库（含未落盘的 WAL 写入）写成单文件…' });
      try {
        const info = await backupDatabase(dest);
        await recordBackup(db, Date.now());
        await get().refreshDbStatus();
        toast(
          'success',
          `已备份到 ${dest}（${formatBytes(info.size_bytes)} · ${info.table_count} 张表 · 完整性 ${info.integrity}）`,
        );
      } catch (ex) {
        toast('error', `备份失败：${ex instanceof Error ? ex.message : String(ex)}`);
      } finally {
        progressEnd(taskId);
      }
    },

    async restoreFromBackup() {
      const { toast, progressStart, progressStep, progressEnd } = get();
      if (!isTauri()) {
        toast('warn', '恢复要桌面版：浏览器开发模式访问不了本机文件。');
        return;
      }
      const src = await pickBackupFile();
      if (src == null) return;
      const taskId = progressStart('准备从备份恢复', 0, false);
      try {
        progressStep(taskId, { phase: '第 1 步：只读校验备份文件…' });
        let info;
        try {
          info = await verifyBackup(src);
        } catch (ex) {
          toast('error', `这个文件打不开：${ex instanceof Error ? ex.message : String(ex)}`);
          return;
        }
        const blocker = healthBlocker(info);
        if (blocker != null) {
          toast('error', `不能用于恢复：${blocker}`);
          return;
        }
        // 二次确认：把要覆盖什么、留底在哪、什么时候生效写清楚，不是一句"确定吗"
        const go = await askConfirmAsync({
          title: '用这个备份覆盖当前数据？',
          detail:
            `备份文件：${src}\n${healthSummary(info)}\n\n当前库里的全部项目、钻孔、回次、分段与附件都会被它替换。` +
            '软件会先把当前库自动留一份底，再在下次启动最开始换身；换身前还会再自检一次，不合格会自动回滚。',
          confirmText: '覆盖，并在下次启动生效',
          danger: true,
        });
        if (!go) {
          toast('info', '已取消，当前库一个字节都没动。');
          return;
        }
        progressStep(taskId, { phase: '第 2 步：给当前库留自动留底，并把新库排队到下次启动…' });
        const plan = await stageRestore(src, backupStamp(Date.now()));
        const done = await askConfirmAsync({
          title: '恢复已排队，需要重启生效',
          detail: restoreDoneText(plan.safetyPath),
          confirmText: '立即退出',
          cancelText: '我稍后自己退',
          danger: false,
        });
        if (done) {
          void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().close());
        }
      } catch (ex) {
        toast('error', `恢复没有完成：${ex instanceof Error ? ex.message : String(ex)}（当前库照常使用）`);
      } finally {
        progressEnd(taskId);
      }
    },

    toast(kind, text) {
      const id = toastSeq++;
      set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
      window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000);
    },
    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },
    setBusy(text) {
      set({ busy: text });
    },
    setTab(tab) {
      set({ activeTab: tab });
      // 按需：第一次切进回次明细页才取那一页要的千行数据
      if (tab === 'runs') void get().ensureRunStats();
    },

    progressStart(label, total, cancellable = true) {
      const id = taskSeq++;
      set((s) => ({ tasks: [...s.tasks, newTask(id, label, total, cancellable)] }));
      return id;
    },
    progressStep(id, patch) {
      set((s) => ({ tasks: stepTask(s.tasks, id, patch) }));
    },
    progressEnd(id) {
      set((s) => ({ tasks: dropTask(s.tasks, id) }));
    },
    progressCancel(id) {
      set((s) => ({
        tasks: s.tasks.map((t) =>
          t.id === id ? { ...t, cancelRequested: true, phase: '正在取消…（等当前这一步安全结束）' } : t,
        ),
      }));
    },
    taskCancelled(id) {
      return get().tasks.find((t) => t.id === id)?.cancelRequested ?? false;
    },

    async refreshProjects() {
      const db = get().db;
      if (!db) return;
      const projects = await listProjects(db);
      set({ projects });
      const { projectId } = get();
      if (projectId != null && !projects.some((p) => p.id === projectId)) {
        await get().selectProject(projects[0]?.id ?? null);
      } else if (projectId == null && projects.length > 0) {
        await get().selectProject(projects[0].id);
      }
    },

    async selectProject(id) {
      // 切项目：剖面线是项目级的，旧的线留在内存里会让平面图画出别的工程的线
      set({ projectId: id, profileLines: [], profileLineId: null, profileBoundaries: [] });
      await get().refreshBoreholes();
    },

    async saveProject(id, input) {
      const db = get().db;
      if (!db) return null;
      let newId = id;
      if (id == null) newId = await createProject(db, input);
      else await updateProject(db, id, input);
      await get().refreshProjects();
      if (id == null && newId != null) await get().selectProject(newId);
      await afterWrite();
      return newId;
    },

    async removeProject(id) {
      const db = get().db;
      if (!db) return;
      await deleteProject(db, id);
      await get().refreshProjects();
      await afterWrite();
    },

    async refreshProfileLines() {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) {
        set({ profileLines: [], profileLineId: null, profileBoundaries: [] });
        return;
      }
      const profileLines = await listProfileLines(db, projectId);
      // 选中的线如果已经不在了（别处删的），退到第一条：界面不该对着一条不存在的线画东西
      const { profileLineId } = get();
      const keep =
        profileLineId != null && profileLines.some((l) => l.id === profileLineId)
          ? profileLineId
          : (profileLines[0]?.id ?? null);
      set({ profileLines, profileLineId: keep });
      await get().refreshProfileBoundaries();
    },

    async refreshProfileBoundaries() {
      const db = get().db;
      const { profileLineId } = get();
      if (!db || profileLineId == null) {
        set({ profileBoundaries: [] });
        return;
      }
      set({ profileBoundaries: await listProfileBoundaries(db, profileLineId) });
    },

    async selectProfileLine(id) {
      set({ profileLineId: id });
      await get().refreshProfileBoundaries();
    },

    async saveProfileLine(id, name, points, note) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) {
        get().toast('error', '先选择一个项目，再保存剖面线。');
        return null;
      }
      if (points.length < 2) {
        get().toast('error', '剖面线至少要两个点：在平面图上点出转折点，再点一次结束。');
        return null;
      }
      try {
        let lineId = id;
        if (id == null) lineId = await createProfileLine(db, projectId, name, points, note ?? '');
        else await updateProfileLine(db, id, { name, points, note });
        await get().refreshProfileLines();
        await get().selectProfileLine(lineId);
        get().toast('success', id == null ? '剖面线已保存。' : '剖面线已更新。');
        await afterWrite();
        return lineId;
      } catch (ex) {
        get().toast('error', `保存剖面线失败：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      }
    },

    async removeProfileLine(id, skipConfirm = false) {
      const db = get().db;
      if (!db) return;
      // 确认框只对"人正在界面上点"这条路径生效；MCP 侧由权限档 + 备份前置 + 审计 + 名称核对兜底，
      // 不会因为免弹窗就降低门槛（见 lib/mcpOps.ts 的 section_line_delete）
      const ok =
        skipConfirm ||
        (await askConfirmAsync({
          title: '删除这条剖面线？',
          detail:
            '这条线上人工圈定的地层界线会一起删掉。剖面线本身只是画出来的辅助线，删除它不动任何钻孔、分段与回次数据。',
          confirmText: '删除剖面线',
          danger: true,
        }));
      if (!ok) return;
      await deleteProfileLine(db, id);
      await get().refreshProfileLines();
      await afterWrite();
    },

    async saveProfileBoundary(id, kind, points, note) {
      const db = get().db;
      const { profileLineId } = get();
      if (!db || profileLineId == null) {
        get().toast('error', '先选一条剖面线，再画地层界线。');
        return null;
      }
      const min = kind === 'polygon' ? 3 : 2;
      if (points.length < min) {
        get().toast('error', kind === 'polygon' ? '圈一块范围至少要三个点。' : '一条界线至少要两个点。');
        return null;
      }
      try {
        let boundaryId = id;
        if (id == null) boundaryId = await createProfileBoundary(db, profileLineId, kind, points, note ?? '');
        else await updateProfileBoundary(db, id, { kind, points, note });
        await get().refreshProfileBoundaries();
        get().toast('success', id == null ? '界线已保存（人工圈定：软件不做地层推断）。' : '界线已更新。');
        await afterWrite();
        return boundaryId;
      } catch (ex) {
        get().toast('error', `保存界线失败：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      }
    },

    async removeProfileBoundary(id) {
      const db = get().db;
      if (!db) return;
      await deleteProfileBoundary(db, id);
      await get().refreshProfileBoundaries();
      await afterWrite();
    },

    async refreshBoreholes() {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) {
        set({ boreholes: [], boreholeId: null, batches: [], runStats: [], segments: [] });
        return;
      }
      const boreholes = await listBoreholes(db, projectId);
      set({ boreholes });
      const { boreholeId } = get();
      if (boreholeId != null && !boreholes.some((b) => b.id === boreholeId)) {
        await get().selectBorehole(boreholes[0]?.id ?? null);
      } else if (boreholeId == null) {
        await get().selectBorehole(boreholes[0]?.id ?? null);
      } else {
        await get().refreshBoreholeData();
      }
    },

    async selectBorehole(id) {
      // 切孔：只换 id，旧数据先留着显示，等新数据到位再整体替换（不闪白）
      set({ boreholeId: id, runStatsLoaded: false });
      await get().refreshBoreholeData();
    },

    async refreshBoreholeData() {
      const db = get().db;
      const { boreholeId, runStatsLoaded, activeTab } = get();
      if (!db || boreholeId == null) {
        set({ batches: [], runStats: [], segments: [], runStatsLoaded: false, runStatsCount: 0, dataLoading: false });
        return;
      }
      // 需要回次明细的两种情形：这一页已经打开过，或者此刻就停在这一页上（切孔也要跟着换）
      const needRuns = runStatsLoaded || activeTab === 'runs';
      set({ dataLoading: true });
      const taskId = get().progressStart('读取钻孔数据', 4, false);
      const bump = (phase: string): void => get().progressStep(taskId, { phase, step: 1 });
      try {
        const [batches, segments, runStatsCount, runStats] = await Promise.all([
          listBatches(db, boreholeId).then((v) => {
            bump('读取导入批次');
            return v;
          }),
          listSegments(db, boreholeId).then((v) => {
            bump('读取完整性分段');
            return v;
          }),
          countRunStats(db, boreholeId).then((v) => {
            bump('统计记录段');
            return v;
          }),
          needRuns
            ? listRunStats(db, boreholeId).then((v) => {
                bump('读取回次明细');
                return v;
              })
            : Promise.resolve<RunStatRow[]>(get().runStats).then((v) => {
                bump('回次明细暂未需要');
                return v;
              }),
        ]);
        // 期间可能又切了孔：只有还是同一个孔才写回，避免把上一个孔的结果贴到新孔上
        if (get().boreholeId !== boreholeId) return;
        set({ batches, segments, runStatsCount, runStats, runStatsLoaded: needRuns || runStatsLoaded });
      } finally {
        set({ dataLoading: false });
        get().progressEnd(taskId);
      }
    },

    async ensureRunStats() {
      const db = get().db;
      const { boreholeId, runStatsLoaded } = get();
      if (!db || boreholeId == null || runStatsLoaded) return;
      if (runStatsInFlight === boreholeId) return; // 同一孔的并发请求只跑一次
      runStatsInFlight = boreholeId;
      try {
        const taskId = get().progressStart('读取回次明细', 1, false);
        const runStats = await listRunStats(db, boreholeId);
        get().progressEnd(taskId);
        if (get().boreholeId !== boreholeId) return; // 期间切孔，结果作废
        set({ runStats, runStatsLoaded: true });
      } finally {
        if (runStatsInFlight === boreholeId) runStatsInFlight = null;
      }
    },

    async saveBorehole(id, input) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) return null;
      let newId = id;
      if (id == null) newId = await createBorehole(db, projectId, input);
      else await updateBorehole(db, id, input);
      await get().refreshBoreholes();
      if (id == null && newId != null) await get().selectBorehole(newId);
      await afterWrite();
      return newId;
    },

    async applyTemplateParams(boreholeId, params) {
      const db = get().db;
      if (!db) return 0;
      const written = await updateBoreholeParams(db, boreholeId, templateParamsToPatch(params));
      if (written > 0) {
        await get().refreshBoreholes();
        await afterWrite();
      }
      return written;
    },

    async createBoreholeFromTemplate(number, params) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) return null;
      const patch = templateParamsToPatch(params);
      const id = await createBorehole(db, projectId, {
        number,
        orifice_elevation: patch.orifice_elevation ?? null,
        total_depth: null,
        measured_depth: patch.measured_depth ?? null,
        groundwater_depth: patch.groundwater_depth ?? null,
        azimuth: patch.azimuth ?? null,
        inclination_angle: patch.inclination_angle ?? null,
        orifice_x: patch.orifice_x ?? null,
        orifice_y: patch.orifice_y ?? null,
        orifice_z: null,
      });
      await get().refreshBoreholes();
      await get().selectBorehole(id);
      await afterWrite();
      return id;
    },

    async removeBorehole(id) {
      const db = get().db;
      if (!db) return;
      await deleteBorehole(db, id);
      await get().refreshBoreholes();
      await afterWrite();
    },

    async previewFile(path, startDepth) {
      const { db, config } = get();
      if (!db) throw new Error('数据库未就绪');
      const taskId = get().progressStart('解析台账', 3, false);
      try {
        get().progressStep(taskId, { phase: '读取文件' });
        const { readFileBytes } = await import('../lib/tauri');
        const buffer = await readFileBytes(path);
        get().progressStep(taskId, { phase: '逐行解析与校验', step: 1 });
        const preview = await previewWorkbook(buffer, config);
        get().progressStep(taskId, { phase: '重算分段与判级', step: 1 });
        if (!preview.error && startDepth !== 0) {
          applyDepthAnchor(preview, startDepth);
          rebuildSegments(
            preview,
            preview.rows.filter((r) => r.status !== 'blocked'),
            config,
          );
        }
        return preview;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async commitImport(preview, fileName, startDepth, targetBoreholeId?) {
      const db = get().db;
      const { boreholeId, config } = get();
      // 批量导入按表内孔号写各自的孔；省略时才是当前选中孔（单孔流程）
      const target = targetBoreholeId ?? boreholeId;
      if (!db || target == null) {
        get().toast('error', '请先在左侧选择一个钻孔再导入');
        return false;
      }
      const taskId = get().progressStart(`提交导入 ${fileName}`, 3, false);
      try {
        get().progressStep(taskId, { phase: '重算分段与判级' });
        applyDepthAnchor(preview, startDepth);
        rebuildSegments(
          preview,
          preview.rows.filter((r) => r.status !== 'blocked'),
          config,
        );
        const runCount = new Set(
          preview.rows.filter((r) => r.status !== 'blocked' && r.runNo != null).map((r) => r.runNo),
        ).size;
        get().progressStep(taskId, { phase: '写入数据库（单事务原子替换）', step: 1 });
        await saveImport(db, target, { fileName, startDepth, runCount }, preview.rows, preview.segments);
        get().progressStep(taskId, { phase: '刷新界面数据', step: 1 });
        if (target === boreholeId) await get().refreshBoreholeData(); // 只刷当前正在看的孔，批量时不白拉
        await get().refreshBoreholes(); // 孔深已按 Σ回次进尺 自动回写，侧栏立即反映
        get().toast('success', `导入完成：${preview.segments.length} 个完整性分段`);
        await afterWrite();
        return true;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async commitBatch(items, onProgress) {
      const db = get().db;
      const { projectId, config } = get();
      if (!db || projectId == null) {
        get().toast('error', '请先在左侧选择一个项目再批量导入');
        return [];
      }
      const taskId = get().progressStart(`批量导入（${items.length} 个文件）`, items.length, true);
      try {
        // 逐孔之间检查取消：每孔都是一个独立事务，所以取消不会留下"半截孔"
        const results = await commitBatchItems(
          db,
          projectId,
          config,
          items,
          (done, total, current) => {
            onProgress?.(done, total, current);
            get().progressStep(taskId, { phase: `正在提交：${current}`, done });
          },
          () => !get().taskCancelled(taskId),
        );
        await get().refreshBoreholes(); // 新建的孔与回写的孔深立刻出现在侧栏
        if (results.some((r) => r.ok && r.boreholeId === get().boreholeId)) await get().refreshBoreholeData();
        const okCount = results.filter((r) => r.ok).length;
        const badCount = results.length - okCount;
        const cancelled = get().taskCancelled(taskId);
        get().toast(
          badCount === 0 && !cancelled ? 'success' : 'warn',
          cancelled
            ? `批量导入已取消：已成功提交 ${okCount} 个孔，其余未写入（再点一次可继续补剩下的）`
            : `批量导入：成功 ${okCount} 个孔${badCount > 0 ? `、失败 ${badCount} 个孔（列表里看原因）` : ''}`,
        );
        await afterWrite();
        return results;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async saveSegmentEdits(writes) {
      const db = get().db;
      if (!db) return;
      const taskId = get().progressStart(`保存分段与围岩分类（${writes.length} 段）`, 2, false);
      try {
        await saveSegmentClassifications(db, writes);
        get().progressStep(taskId, { phase: '刷新界面数据', step: 1 });
        await get().refreshBoreholeData();
        await afterWrite();
      } finally {
        get().progressEnd(taskId);
      }
    },

    async applyConfig(config) {
      const db = get().db;
      if (!db) return;
      await saveConfig(db, config);
      set({ config });
    },

    async previewSegmentSplit(id, depth) {
      const db = get().db;
      if (db == null) return { error: '数据库还没就绪', first: null, second: null, prorated: [] };
      try {
        return await previewSplit(db, id, depth);
      } catch (ex) {
        return { error: ex instanceof Error ? ex.message : String(ex), first: null, second: null, prorated: [] };
      }
    },

    async splitSegmentAt(id, depth) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return false;
      const taskId = progressStart('拆分段（只动分段边界，原始回次不改）', 3, false);
      try {
        progressStep(taskId, { phase: '第 1 步：从原始回次还原两段的厚 / n / S / RQD…' });
        const r = await splitSegment(db, id, depth);
        progressStep(taskId, { phase: '第 2 步：按当前判定表重算本孔分段判级与围岩类别…' });
        const re = await regradeAutoIntegrity(db, [r.first.borehole_id], get().config);
        progressStep(taskId, { phase: '第 3 步：刷新界面…' });
        await get().refreshBoreholeData();
        const pr =
          r.prorated.length > 0 ? `；回次 ${r.prorated.join('、')} 跨拆分点，按比例摊到两段（已记入该段溯源）` : '';
        toast(
          'success',
          `已拆成两段${pr}。本孔 ${re.updated} 段的完整性与围岩类别已按当前判定表重算（${re.keptOverride} 段有人工覆盖，未动）。`,
        );
        await afterWrite();
        return true;
      } catch (ex) {
        // 全部写语句在同一事务里：失败就是什么都没改，这里必须敢这么说
        toast('error', `拆段没完成：${ex instanceof Error ? ex.message : String(ex)}（库未改动）`);
        return false;
      } finally {
        progressEnd(taskId);
      }
    },

    async mergeSegmentsAt(ids) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return false;
      const taskId = progressStart('合并分段（只动分段边界，原始回次不改）', 3, false);
      try {
        progressStep(taskId, { phase: '第 1 步：校验相邻关系并加权合并厚 / n / RQD…' });
        const merged = await mergeSegments(db, ids);
        progressStep(taskId, { phase: '第 2 步：按当前判定表重算本孔分段判级与围岩类别…' });
        const re = await regradeAutoIntegrity(db, [merged.borehole_id], get().config);
        progressStep(taskId, { phase: '第 3 步：刷新界面…' });
        await get().refreshBoreholeData();
        toast(
          'success',
          `已合并为 ${merged.depth_start}–${merged.depth_end} m 一段。本孔 ${re.updated} 段已重算（${re.keptOverride} 段有人工覆盖，未动）。`,
        );
        await afterWrite();
        return true;
      } catch (ex) {
        toast('error', `合并没完成：${ex instanceof Error ? ex.message : String(ex)}（库未改动）`);
        return false;
      } finally {
        progressEnd(taskId);
      }
    },

    async regradeSegments(scope) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return null;
      const { boreholeId, boreholes } = get();
      const ids = scope === 'hole' ? (boreholeId == null ? [] : [boreholeId]) : boreholes.map((b) => b.id);
      if (ids.length === 0) {
        toast('info', scope === 'hole' ? '当前没有选中钻孔。' : '这个项目还没有钻孔。');
        return null;
      }
      const taskId = progressStart(`重算分段判级（${ids.length} 个孔）`, ids.length, false);
      try {
        const re = await regradeAutoIntegrity(db, ids, get().config, (done, total, label) => {
          progressStep(taskId, { phase: `正在重算第 ${done}/${total} 个孔：${label}`, step: 1 });
        });
        await get().refreshBoreholeData();
        toast(
          'success',
          `已重算 ${re.updated} 段：完整性变化 ${re.levelChanged} 段、围岩类别变化 ${re.classChanged} 段；${re.keptOverride} 段有人工覆盖未参与。`,
        );
        await afterWrite();
        return re;
      } catch (ex) {
        toast('error', `重算没完成：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      } finally {
        progressEnd(taskId);
      }
    },

    async regradeImpact() {
      const db = get().db;
      if (db == null) return null;
      const { boreholeId, boreholes } = get();
      const hole =
        boreholeId == null ? { total: 0, auto: 0, override: 0 } : await countRegradeTargets(db, [boreholeId]);
      const project = await countRegradeTargets(
        db,
        boreholes.map((b) => b.id),
      );
      return { hole, project };
    },
  };
});
