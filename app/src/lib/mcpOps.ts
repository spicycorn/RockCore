/**
 * 控制类 MCP 的**操作注册表**。
 *
 * 铁律：每条 `run()` 只调用**界面已经在用的同一个 store action 或 lib 函数**，
 * 绝不复制业务逻辑——否则 MCP 与界面会出现两套口径，那是最危险的漂移。
 *
 * 故意**不注册**的东西（红线，别加回来）：
 * - 判定阈值、判级表 F.0.4、F0.2 定名规则的任何写入口（判定口径只读）；
 * - 权限档切换、MCP 接入/撤销/自检（AI 不得自我提权、不得自我接入）；
 * - 会弹系统对话框/确认框的动作（如带确认的删除、备份、恢复）——要先有免对话框入口才能注册。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useApp } from '../store/app';
import {
  getSetting,
  listProjectSegments,
  listSegments,
  setSetting,
  addAttachments,
  deleteAttachment,
  getAttachment,
  listAttachments,
  type BoreholeRow,
  type SegmentRow,
} from '../db/repos';
import { buildReportWorkbook } from '../engine/reportExport';
import {
  buildReportModel,
  parseReportHeaderPrefs,
  parseReportRowsPerPage,
  REPORT_ROWS_PER_PAGE_KEY,
  REPORT_HEADER_PREFS_KEY,
  type ReportSignMode,
} from '../engine/reportModel';
import { parseSectionRadius, SECTION_RADIUS_KEY } from '../engine/sectionModel';
import { parseHintHoles, STATS_HINT_HOLES_KEY } from '../engine/statsModel';
import { matchHoleByFileName } from '../engine/attachmentMatch';
import { zenithToInclination } from '../engine/boreholeGeometry';
import { rockHardnessLabel, rockStructureLabel, rockTypeLabel, integrityLevelLabel } from '../engine/enums';
import { buildIssueList, buildIssueWorkbook, type IssueExportRow } from '../engine/excelImport';
import { ATTACH_WRITE_BATCH, attachmentMime, readAttachment } from './attachments';
import { getEvolveRuntime } from './evolveRuntime';
import {
  applyUniquePatch,
  assertWritableSource,
  assertReadableSource,
  readSnapshot,
  snapshotDirOf,
  snapshotSource,
  stampOf,
} from './codeWork';
import { dbSizes, writeFileBytes } from './tauri';
import { isTauri, listFilesInDir, readFileBytes, stageRestore, verifyBackup } from './tauri';
import { bundledTemplate } from './tauri';
import { backupStamp, healthBlocker, healthSummary } from './backup';
import { writeSegmentExport } from './exports';
import { columnChartPageSource, writeColumnChartPng, writeColumnChartSvg } from './columnChartExport';
import { sectionScene, writeSectionDxf, writeSectionPng, writeSectionSvg } from './sectionExport';
import { borehole3dScene, writeBorehole3dDxf, writeBorehole3dPng } from './borehole3dExport';
import { VIEW_ORDER } from './views';
import type { BoreholeInput, ProfilePoint, ProjectInput, SegmentClassificationWrite } from '../db/repos';
import type { BatchCommitItem } from '../db/batchImport';
import type { ImportSegment, TemplateHoleParams } from '../engine/excelImport';
// 行口径就在视图模块里导出（界面上那张表用的同一个函数）；宁可这样也不在 MCP 侧另写一份，
// 否则界面导出的表和 agent 导出的表会出现两种口径。
import { EXPORT_HEADERS, exportRows } from '../views/statsRows';

export type ControlMode = 'read' | 'data' | 'code';

/** 分发处只保证「交进来一个 JSON 对象」；每个工具按自己的 inputSchema 声明具体入参类型。 */
type Args = Record<string, unknown>;

export type ControlSpec = {
  name: string;
  description: string;
  inputSchema: object;
  requiredMode: ControlMode;
  requiresBackup?: boolean;
};

type ControlOp = ControlSpec & {
  run(args: Args): Promise<unknown>;
};

const obj = (props: Record<string, unknown>, required: string[] = []): object => ({
  type: 'object',
  properties: props,
  required,
  additionalProperties: false,
});
const num = (desc: string) => ({ type: 'number', description: desc });
const int = (desc: string) => ({ type: 'integer', description: desc });
const str = (desc: string) => ({ type: 'string', description: desc });

/** 只把对 agent 有用的当前状态吐出去，别倒整个 store */
function snapshot() {
  const s = useApp.getState();
  return {
    ready: s.ready,
    initError: s.initError,
    activeTab: s.activeTab,
    projectId: s.projectId,
    boreholeId: s.boreholeId,
    profileLineId: s.profileLineId,
    busy: s.busy,
    dataLoading: s.dataLoading,
    projects: s.projects.length,
    boreholes: s.boreholes.length,
    segments: s.segments.length,
    profileLines: s.profileLines.length,
    fontScale: s.fontScale,
    dbStatus: s.dbStatus
      ? {
          dbPath: s.dbStatus.dbPath,
          holes: s.dbStatus.holes,
          segments: s.dbStatus.segments,
          lastBackupAt: s.dbStatus.lastBackupAt,
        }
      : null,
  };
}

/**
 * 导出分段成果表：与统计页**完全同一条路径**（取段 → exportRows → writeSegmentExport）。
 * 界面走「另存为」拿路径，MCP 由调用方直接给 destPath，两条路共用同一套行口径与样式。
 */
async function writeSegmentFile(kind: 'xlsx' | 'csv', destPath: string, scope: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (s.projectId == null) throw new Error('请先选择项目');
  const ext = kind === 'xlsx' ? '.xlsx' : '.csv';
  if (!destPath.toLowerCase().endsWith(ext)) throw new Error(`destPath 必须以 ${ext} 结尾`);
  const withHole = scope === 'project';
  const segs = withHole ? await listProjectSegments(s.db, s.projectId) : s.segments;
  if (segs.length === 0) throw new Error('没有可导出的分段（先选孔或先导入数据）');
  const boreholeOf = (id: number) => s.boreholes.find((b) => b.id === id) ?? null;
  const project = s.projects.find((p) => p.id === s.projectId) ?? null;
  const headers = withHole ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
  const rows = exportRows(segs, boreholeOf, project, s.config.thresholds.caveAxisAngleThreshold, withHole);
  const bytes = await writeSegmentExport(kind, destPath, headers, rows);
  return { path: destPath, rows: rows.length, bytes };
}

/**
 * 导出成果报表：与报表页**完全同一条路径**。
 * 抬头偏好、每页段数、签字栏模式都按报表页的既有规则从设置里读；
 * 口径计算全在 `engine/reportExport`（`buildReportModel` → `buildReportWorkbook`），这里只装配取数。
 */
async function writeReportFile(destPath: string, scope: unknown, signMode: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (!destPath.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
  const project = s.projects.find((p) => p.id === s.projectId) ?? null;
  if (project == null) throw new Error('请先选择项目（成果报表按项目或单孔出）');
  const byHole = scope === 'borehole' || scope === 'hole';
  let boreholes: BoreholeRow[];
  let segments: SegmentRow[];
  if (byHole) {
    const borehole = s.boreholes.find((b) => b.id === s.boreholeId) ?? null;
    if (borehole == null) throw new Error('请先选择钻孔（单孔报表要知道是哪个孔）');
    boreholes = [borehole];
    segments = await listSegments(s.db, borehole.id);
  } else {
    boreholes = s.boreholes;
    segments = await listProjectSegments(s.db, project.id);
  }
  if (segments.length === 0) throw new Error('没有可出报表的分段（先导入数据）');
  const globals = parseReportHeaderPrefs(await getSetting(s.db, REPORT_HEADER_PREFS_KEY));
  const model = buildReportModel({
    scope: byHole ? 'borehole' : 'project',
    project: {
      project_number: project.project_number,
      name: project.name,
      phase: project.phase,
      survey_unit: project.survey_unit,
      compiler: project.compiler,
      reviewer: project.reviewer,
    },
    globals,
    boreholes,
    segments,
    generatedAt: new Date().toLocaleDateString('zh-CN'),
    signMode: (signMode === 'blank' ? 'blank' : 'printed') as ReportSignMode,
  });
  const bytes = await buildReportWorkbook(model);
  await writeFileBytes(destPath, bytes);
  return { path: destPath, segments: segments.length, boreholes: boreholes.length, bytes: bytes.byteLength };
}

/**
 * 取屏幕上正在显示的柱状图页面。
 * 这里刻意不提供"没渲染就替你切页面并等一会"的自动行为：柱状图必须真的画出来才算数，
 * 拿不到页面就报明确原因，让调用方去 ui_navigate + 选择钻孔后重试，避免导出半成品。
 */
function requireColumnChartPages() {
  const src = columnChartPageSource();
  if (src == null) {
    throw new Error(
      '柱状图当前没有在界面上显示：先 ui_navigate 到 chart（柱状图页签）并选好钻孔，等图真正画出来再重试（导出的就是人眼前这几页，不在别处重画）',
    );
  }
  const pages = src.pages();
  if (pages.length === 0) throw new Error('有几页还没画出来：先让它显示在窗口里再重试');
  return { pages, paper: src.paper(), fileName: src.fileName };
}

/** 取界面上正在显示的剖面（DXF 凭模型重新装配，SVG/PNG 取屏幕节点） */
function requireSectionScene() {
  const s = sectionScene();
  if (s == null) {
    throw new Error(
      '剖面图当前没有在界面上显示：先 ui_navigate 到 section、选好项目与剖面线，等图画出来再重试（SVG/PNG 导的就是人眼前这张图，不在别处重画）',
    );
  }
  return s;
}

/** 取界面上正在显示的三维场景（DXF 凭当前模型装配，PNG 取当前帧） */
function require3dScene() {
  const s = borehole3dScene();
  if (s == null) {
    throw new Error(
      '三维视图当前没有在界面上显示：先 ui_navigate 到 column（该页签是三维模型/平面），等模型加载出来再重试（导出的就是人眼前这个模型与这一帧）',
    );
  }
  return s;
}

/**
 * 界面偏好写入：白名单 + **界面同款解析函数**校验后才落库。
 *
 * 红线（有意为之，别"顺手"扩大白名单）：
 * - 判定阈值、判级表 F.0.4、F0.2 定名规则**不在白名单里**，本函数一律拒绝；
 * - store 的 `applyConfig()` 会把**含阈值的整个规格配置**写库，所以它绝不能被注册成 MCP 工具，
 *   否则等于给 agent 一个改判定口径的后门。
 */
async function updatePref(key: string, value: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  const raw = String(value);
  switch (key) {
    case 'reportRowsPerPage': {
      const v = parseReportRowsPerPage(raw);
      await setSetting(s.db, REPORT_ROWS_PER_PAGE_KEY, String(v));
      return { key, value: v };
    }
    case 'sectionRadius': {
      const v = parseSectionRadius(raw);
      await setSetting(s.db, SECTION_RADIUS_KEY, String(v));
      return { key, value: v };
    }
    case 'statsHintHoles': {
      const v = parseHintHoles(raw);
      const n = Array.isArray(v) ? v.length : Number(v);
      await setSetting(s.db, STATS_HINT_HOLES_KEY, String(n));
      return { key, value: n };
    }
    default:
      // 白名单外一律拒绝：不给"顺手改口径"留任何口子
      throw new Error(
        `E_READONLY_SETTING｜不允许写入的设置键：${key}。判定阈值、判级表 F.0.4、F0.2 定名规则只读，任何权限档都改不动`,
      );
  }
}

/** 库路径的唯一真源在 Rust（`resolve_db_path`）。
 *  界面 store 里那份 `dbStatus.dbPath` 只是缓存：没人打开过库、或本轮还没刷新过，它就是空串。
 *  快照与备份的落点不能建立在"界面恰好显示过"之上（D-4=A），所以缓存为空就直接问 Rust 一次。 */
async function currentDbPath(): Promise<string> {
  const cached = useApp.getState().dbStatus?.dbPath ?? '';
  if (cached !== '') return cached;
  const fresh = await dbSizes();
  return fresh.dbPath ?? '';
}

/** MCP 侧备份目录口径：与 Rust `backup_now` 的默认落点一致（库文件同级的 mcp-backups/） */
async function mcpBackupDir(): Promise<string> {
  const p = await currentDbPath();
  if (p === '') throw new Error('数据库路径未知，无法定位备份目录');
  const dir = p.replace(/[\\/][^\\/]+$/, '');
  return `${dir}/mcp-backups`;
}

/** 字节 → base64（分块处理，避免大文件一次性转换把栈与内存撑爆） */
function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(out);
}

/** base64 → 字节 */
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 按扩展名给 MIME；认不出来就标成 octet-stream，不编造类型 */
function guessMime(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    pdf: 'application/pdf',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xls: 'application/vnd.ms-excel',
    csv: 'text/csv',
    txt: 'text/plain',
    md: 'text/markdown',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    dwg: 'application/acad',
  };
  return map[ext] ?? 'application/octet-stream';
}

/** 附件相关工具的共同前置：库必须就绪，且必须有目标钻孔 */
function attachmentTarget(boreholeId?: unknown): {
  db: NonNullable<ReturnType<typeof useApp.getState>['db']>;
  holeId: number;
} {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  const holeId = boreholeId == null ? s.boreholeId : Number(boreholeId);
  if (holeId == null || Number.isNaN(holeId)) {
    throw new Error('必须指定 boreholeId，或先在界面上用 borehole_select 选一个孔');
  }
  return { db: s.db, holeId };
}

/** 批量挂接的单文件大小上限（MB）：与界面上「批量挂接附件」的默认值同一个数 */
const BATCH_ATTACH_MAX_MB = 30;

/**
 * 批量挂接的扫描与匹配：复用界面的**同一批真源**——
 * 目录扫描用 `list_files_in_dir`，孔号匹配用 `engine/attachmentMatch.matchHoleByFileName`，
 * 读取与分批写库用 `lib/attachments`。MCP 这边不另写一份匹配规则，避免"界面上匹配、MCP 里另一套"。
 */
async function scanAttachRows(dir: string, depth: number, maxFiles: number) {
  if (!isTauri()) throw new Error('扫描目录要桌面版：浏览器开发模式访问不了本机文件系统');
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (s.boreholes.length === 0) throw new Error('当前项目还没有钻孔，先建孔再挂附件');
  const numbers = s.boreholes.map((b) => b.number);
  const listing = await listFilesInDir(dir, depth, maxFiles);
  const rows = listing.files.map((f) => ({
    path: f.path,
    fileName: f.name,
    sizeBytes: f.size,
    mtimeMs: f.mtime_ms,
    matched: matchHoleByFileName(f.name, numbers),
  }));
  return { db: s.db, rows, numbers };
}

/** 批量挂接的目录快照指纹：路径+大小+修改时间，预览与提交各算一次比对（重测 R-08） */
async function attachSnapshotDigest(
  rows: ReadonlyArray<{ path: string; sizeBytes: number; mtimeMs: number }>,
): Promise<string> {
  const joined = rows
    .map((r) => `${r.path}\u0000${r.sizeBytes}\u0000${r.mtimeMs}`)
    .sort()
    .join('\n');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(joined));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 源码快照根：<库文件同级>/code-snapshots/<批次戳> —— 不新增 IPC，数据目录从库路径推 */
async function codeSnapshotDir(stamp: string): Promise<string> {
  const p = await currentDbPath();
  if (p === '') throw new Error('数据库路径未知，无法定位快照目录');
  return snapshotDirOf(p.replace(/[\\/][^\\/]+$/, ''), stamp);
}

/**
 * 热更闸门：`web_apply` 只允许在本会话内 `guard_run` 全绿 **且** `build_frontend` 成功之后执行。
 * 为什么要有状态：门禁与构建是两个独立工具，agent 完全可能跳过它们直接换前端；
 * 一旦把坏 dist 换上去，现场就只剩重装这一条路。这里记的是"本会话最后一次真实读数"，
 * 任何一次 source_write / source_patch 都会把它清成未验证，防止"改完不重跑门禁直接上线"。
 */
let lastGuardGreen = false;
let lastBuildOk = false;

/** 源码一改动，之前那次门禁/构建结论就作废 */
function invalidateHotupdateGates(): void {
  lastGuardGreen = false;
  lastBuildOk = false;
}

// ───────────────────────── 写工具入参归一（测评 P1-03/P1-06） ─────────────────────────
// 契约规则：必填给准、未知字段拒绝（静默忽略=静默写错）、顶角/倾角二选一并换算、
// 可选字符串缺省补空串——与界面表单同一落库口径，AI 与人的写入结果一致。
const PROJECT_KEYS = ['project_number', 'name', 'phase', 'cave_axis_azimuth', 'survey_unit', 'compiler', 'reviewer'];
const BOREHOLE_KEYS = [
  'number',
  'orifice_elevation',
  'total_depth',
  'measured_depth',
  'groundwater_depth',
  'azimuth',
  'inclination_angle',
  'orifice_x',
  'orifice_y',
  'orifice_z',
];

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('E_PARAM｜input 必须是对象');
  return raw as Record<string, unknown>;
}

function rejectUnknown(i: Record<string, unknown>, allowed: readonly string[], tool: string): void {
  const bad = Object.keys(i).filter((k) => i[k] !== undefined && !allowed.includes(k));
  if (bad.length > 0) {
    throw new Error(
      `E_PARAM｜${tool} 不认识字段 ${bad.join('、')}；可用字段：${allowed.join('、')}。拼错的字段不会被静默忽略`,
    );
  }
}

function toNum(v: unknown, field: string): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`E_PARAM｜${field} 必须是数字，收到：${JSON.stringify(v)}`);
  return n;
}

export function normalizeProjectInput(raw: unknown): ProjectInput {
  const i = asRecord(raw);
  rejectUnknown(i, PROJECT_KEYS, 'project_save');
  const name = typeof i.name === 'string' ? i.name.trim() : '';
  if (!name) throw new Error('E_PARAM｜project_save 必填 name（非空项目名）');
  const str = (k: string): string => (typeof i[k] === 'string' ? (i[k] as string) : '');
  return {
    name,
    project_number: str('project_number'),
    phase: str('phase'),
    survey_unit: str('survey_unit'),
    compiler: str('compiler'),
    reviewer: str('reviewer'),
    cave_axis_azimuth: toNum(i.cave_axis_azimuth, 'cave_axis_azimuth'),
  };
}

export function normalizeBoreholeInput(raw: unknown): BoreholeInput {
  const i = asRecord(raw);
  rejectUnknown(i, [...BOREHOLE_KEYS, 'zenith_angle'], 'borehole_save');
  const number = typeof i.number === 'string' ? i.number.trim() : '';
  if (!number) throw new Error('E_PARAM｜borehole_save 必填 number（孔号）');
  if (i.zenith_angle != null && i.inclination_angle != null) {
    throw new Error(
      'E_PARAM｜zenith_angle（顶角，与垂直方向夹角）与 inclination_angle（倾角，与水平方向夹角）二选一，不要同时传',
    );
  }
  let inclination: number | null = toNum(i.inclination_angle, 'inclination_angle');
  if (inclination == null && i.zenith_angle != null)
    inclination = zenithToInclination(toNum(i.zenith_angle, 'zenith_angle') as number);
  const num = (k: string): number | null => toNum(i[k], k);
  return {
    number,
    orifice_elevation: num('orifice_elevation'),
    total_depth: num('total_depth'),
    measured_depth: num('measured_depth'),
    groundwater_depth: num('groundwater_depth'),
    azimuth: num('azimuth'),
    inclination_angle: inclination,
    orifice_x: num('orifice_x'),
    orifice_y: num('orifice_y'),
    orifice_z: num('orifice_z'),
  };
}

// 测评 P2-02：全量行级明细在长孔上过占上下文（105 行曾到 88KB）。
// 摘要默认给全"能做决策"的信息：分段总表（含段内最劣值+中文标签）、阻断行全文、
// 警告行抽样、完整性厚度分布；行级全量用 detail:'full' 或 import_issues_export 落盘。
const lbl = (table: Record<number, string>, v: unknown): unknown => table[Number(v)] ?? v;

type SummaryIssueRow = { runNo: number | null; depth: string; messages: string[] };
type SummarySegment = {
  no: number;
  depth: string;
  thicknessM: number;
  runCount: number;
  pieces: number;
  spacingCm: number;
  rqd: number;
  minRqd: number;
  minSpacingCm: number;
  integrity: unknown;
  rockType: unknown;
  structure: unknown;
  hardness: unknown;
};

/** 摘要只需要这些字段；界面与 MCP 传进来的整份 ImportPreview 结构上已满足它。 */
type SummaryRow = { status: string; runNo: number | null; depthStart: number; depthEnd: number; messages: string[] };
type PreviewSummarySource = {
  error: string | null;
  rows: readonly SummaryRow[];
  segments: readonly ImportSegment[];
  segmentNote: string;
  boreholeNo: string | null;
  holeParams: TemplateHoleParams;
  holeParamIssues: string[];
  dataQualityNotes: string[];
};

/** detail='full' 原样返回整份预览；否则返回可做决策的摘要。 */
export type ImportPreviewResult =
  | ({ detail: 'full' } & PreviewSummarySource)
  | {
      detail: 'summary';
      error: string | null;
      boreholeNo: string | null;
      holeParams: TemplateHoleParams;
      holeParamIssues: string[];
      dataQualityNotes: string[];
      segmentNote: string;
      counts: { rows: number; blocked: number; warning: number; ok: number; segments: number };
      blockedRows: SummaryIssueRow[];
      warningSample: SummaryIssueRow[];
      thicknessByIntegrityM: Record<string, number>;
      segments: SummarySegment[];
      hint: string;
    };

export function summarizeImportPreview(pv: PreviewSummarySource, detail: unknown): ImportPreviewResult {
  if (detail === 'full') return { detail: 'full', ...pv };
  const rows = pv.rows;
  const segs = pv.segments;
  const blocked = rows.filter((r) => r.status === 'blocked');
  const warning = rows.filter((r) => r.status === 'warning');
  const acc: Record<string, number> = {};
  for (const s of segs) {
    const k = String(lbl(integrityLevelLabel, s.level));
    acc[k] = (acc[k] ?? 0) + s.thicknessM;
  }
  return {
    detail: 'summary',
    error: pv.error,
    boreholeNo: pv.boreholeNo,
    holeParams: pv.holeParams,
    holeParamIssues: pv.holeParamIssues,
    dataQualityNotes: pv.dataQualityNotes,
    segmentNote: pv.segmentNote,
    counts: {
      rows: rows.length,
      blocked: blocked.length,
      warning: warning.length,
      ok: rows.length - blocked.length - warning.length,
      segments: segs.length,
    },
    blockedRows: blocked.map((r) => ({ runNo: r.runNo, depth: `${r.depthStart}~${r.depthEnd}`, messages: r.messages })),
    warningSample: warning
      .slice(0, 10)
      .map((r) => ({ runNo: r.runNo, depth: `${r.depthStart}~${r.depthEnd}`, messages: r.messages })),
    thicknessByIntegrityM: Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, Math.round(v * 100) / 100])),
    segments: segs.map((s) => ({
      no: s.no,
      depth: `${s.depthStart}~${s.depthEnd}`,
      thicknessM: s.thicknessM,
      runCount: s.runCount,
      pieces: s.totalPieces,
      spacingCm: s.spacingCm,
      rqd: s.rqd,
      minRqd: s.minRqd,
      minSpacingCm: s.minSpacingCm,
      integrity: lbl(integrityLevelLabel, s.level),
      rockType: lbl(rockTypeLabel, s.rockType),
      structure: lbl(rockStructureLabel, s.structureType),
      hardness: lbl(rockHardnessLabel, s.hardness),
    })),
    hint: '需要逐行全量明细：detail 传 "full"，或用 import_issues_export 落盘',
  };
}

export const CONTROL_OPS: ControlOp[] = [
  {
    name: 'ui_state',
    description:
      '读取界面当前状态：权限档、页签、当前项目/钻孔/剖面线、是否忙碌、库与备份概况。控制类调用后用它的回读证明生效。说法：「现在界面上停在哪个孔」「刚才那步生效了吗」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      const pol = (await invoke('policy_get')) as { mode?: string } | undefined;
      return { ...snapshot(), mode: pol?.mode ?? 'read' };
    },
  },
  {
    name: 'ui_navigate',
    description:
      '切换主视图。说法：「切到分段界面」「打开三维」「跳到报表」。view 取值：' +
      'runs＝回次、segments＝分段、column＝三维模型/平面、chart＝柱状图、stats＝统计、' +
      'report＝成果报表、section＝剖面图、settings＝设置、manual＝内置说明书。' +
      '注意 column 是三维、chart 才是柱状图，别搞反；import 保留为兼容别名＝直接打开导入文件选择',
    inputSchema: obj({ view: str('目标视图名') }, ['view']),
    requiredMode: 'read',
    run: async ({ view }: { view: string }) => {
      const key = String(view);
      if (key === 'import') {
        // 导入已不是页签（重测 Q1=A）：老调用方语义保留——直接开导入流程的文件选择
        const { startImport } = await import('../components/ImportFlow');
        startImport();
        return { opened: 'import-flow', note: '导入不再是页签：已直接打开导入流程（选文件窗口），不是切换视图' };
      }
      // 取值必须校验：写错视图名时 setTab 不会报错，只会安静地什么都不切，
      // 于是 agent 以为切过去了、后面导出的却是别的视图
      if (!(VIEW_ORDER as readonly string[]).includes(key)) {
        throw new Error(`未知视图「${key}」；可用取值：${VIEW_ORDER.join(' | ')}`);
      }
      useApp.getState().setTab(key as never);
      return { activeTab: useApp.getState().activeTab };
    },
  },
  {
    name: 'project_refresh',
    description: '重新读取项目列表。说法：「项目列表刷新一下」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshProjects();
      return { projects: useApp.getState().projects.map((p) => ({ id: p.id, name: p.name })) };
    },
  },
  {
    name: 'project_select',
    description: '切换当前项目（后续页面都以它为目标）。说法：「切项目到 K12+300」',
    inputSchema: obj({ projectId: int('项目 id') }, ['projectId']),
    requiredMode: 'read',
    run: async ({ projectId }: { projectId: number }) => {
      await useApp.getState().selectProject(projectId);
      return { projectId: useApp.getState().projectId };
    },
  },
  {
    name: 'project_save',
    description:
      '新建或修改项目。projectId 省略＝新建。说法：「新建一个叫某某工点的项目」。未知字段会报错，不会静默忽略',
    inputSchema: obj(
      {
        projectId: int('省略＝新建'),
        input: {
          type: 'object',
          properties: {
            name: str('项目名称（必填，非空）'),
            project_number: str('项目编号（选填，默认空串）'),
            phase: str('设计阶段（选填，默认空串）'),
            survey_unit: str('勘测单位（选填，默认空串）'),
            compiler: str('编制人（选填，默认空串）'),
            reviewer: str('审核人（选填，默认空串）'),
            cave_axis_azimuth: num('洞轴线方位角 °（选填，0-360，缺省 null）'),
          },
          required: ['name'],
          additionalProperties: false,
        },
      },
      ['input'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ projectId, input }: { projectId?: number; input: unknown }) => {
      const id = await useApp.getState().saveProject(projectId ?? null, normalizeProjectInput(input));
      await useApp.getState().refreshProjects();
      return { projectId: id };
    },
  },
  {
    name: 'borehole_refresh',
    description: '重新读取当前项目的钻孔列表。说法：「钻孔列表刷新」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshBoreholes();
      return { boreholes: useApp.getState().boreholes.map((b) => ({ id: b.id, number: b.number })) };
    },
  },
  {
    name: 'borehole_select',
    description: '把当前工作钻孔切到指定孔。说法：「切到 ZK5」',
    inputSchema: obj({ boreholeId: int('钻孔 id') }, ['boreholeId']),
    requiredMode: 'read',
    run: async ({ boreholeId }: { boreholeId: number }) => {
      await useApp.getState().selectBorehole(boreholeId);
      return { boreholeId: useApp.getState().boreholeId };
    },
  },
  {
    name: 'borehole_save',
    description:
      '新建或修改钻孔。boreholeId 省略＝新建。说法：「新建孔号 ZK12，孔口高程 358.6」。' +
      '角度口径：inclination_angle＝倾角（与水平方向夹角，库与计算用它）；zenith_angle＝顶角（与垂直方向夹角，钻井报表常用），传顶角自动换算 90°−顶角；两者只许传一个。未知字段会报错，不会静默忽略',
    inputSchema: obj(
      {
        boreholeId: int('省略＝新建'),
        input: {
          type: 'object',
          properties: {
            number: str('孔号（必填）'),
            inclination_angle: num('倾角 °（与水平方向夹角；与 zenith_angle 二选一）'),
            zenith_angle: num('顶角 °（与垂直方向夹角＝90−倾角；与 inclination_angle 二选一）'),
            orifice_elevation: num('孔口高程 m'),
            total_depth: num('设计孔深 m'),
            measured_depth: num('测量孔深 m'),
            groundwater_depth: num('地下水埋深 m'),
            azimuth: num('方位角 °'),
            orifice_x: num('孔口 X 坐标'),
            orifice_y: num('孔口 Y 坐标'),
            orifice_z: num('孔口 Z 坐标'),
          },
          required: ['number'],
          additionalProperties: false,
        },
      },
      ['input'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ boreholeId, input }: { boreholeId?: number; input: unknown }) => {
      const id = await useApp.getState().saveBorehole(boreholeId ?? null, normalizeBoreholeInput(input));
      await useApp.getState().refreshBoreholes();
      return { boreholeId: id };
    },
  },
  {
    name: 'borehole_create_from_template',
    description:
      '按导入模板里的孔号与孔参数新建钻孔（陌生孔号在导入流程里就是这么建的）。说法：「照表里的孔号先把孔建出来」',
    inputSchema: obj({ number: str('孔号'), params: { type: 'object', description: '模板孔参数（与界面同一结构）' } }, [
      'number',
      'params',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ number, params }: { number: string; params: TemplateHoleParams }) => ({
      boreholeId: await useApp.getState().createBoreholeFromTemplate(number, params),
    }),
  },
  {
    name: 'borehole_apply_template_params',
    description:
      '把模板里的孔参数写入已有钻孔；模板空着的项不覆盖库里已有值（与界面「随表写入孔参数」同一条规则）。说法：「按表把这个孔的参数补上」',
    inputSchema: obj({ boreholeId: int('钻孔 id'), params: { type: 'object' } }, ['boreholeId', 'params']),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ boreholeId, params }: { boreholeId: number; params: TemplateHoleParams }) => ({
      written: await useApp.getState().applyTemplateParams(boreholeId, params),
    }),
  },
  {
    name: 'segments_refresh',
    description: '重新读取当前钻孔的回次与分段（改过分段页或导完数据后要刷新）。说法：「把这个孔的数据重载」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshBoreholeData();
      const s = useApp.getState();
      return { segments: s.segments.length, batches: s.batches.length, runStatsCount: s.runStatsCount };
    },
  },
  {
    name: 'run_stats_ensure',
    description: '按需加载当前孔的回次明细（大孔只在真要用时才拉）。说法：「把回次明细取出来」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => ({ runStats: (await useApp.getState().ensureRunStats(), useApp.getState().runStats.length) }),
  },
  {
    name: 'segment_split',
    description: '在指定深度把一段拆成两段（拆分点必须落在该段内）。说法：「在 12.5 米把这段切开」',
    inputSchema: obj({ segmentId: int('分段 id'), depth: num('拆分深度 m') }, ['segmentId', 'depth']),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ segmentId, depth }: { segmentId: number; depth: number }) => ({
      ok: await useApp.getState().splitSegmentAt(segmentId, depth),
    }),
  },
  {
    name: 'segment_merge',
    description: '把相邻的多个分段并成一段（只动分段边界，原始回次不改）。说法：「这几段合成一段」',
    inputSchema: obj({ segmentIds: { type: 'array', items: { type: 'integer' }, description: '≥2 且必须相邻' } }, [
      'segmentIds',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ segmentIds }: { segmentIds: readonly number[] }) => ({
      ok: await useApp.getState().mergeSegmentsAt(segmentIds),
    }),
  },
  {
    name: 'segment_save_edits',
    description:
      '提交分段编辑（与界面「保存」同一入口，写库并重算）。writes 结构与界面待保存队列一致。说法：「把刚才改的分段保存」',
    inputSchema: obj({ writes: { type: 'array', items: { type: 'object' }, description: '分段编辑写入项' } }, [
      'writes',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ writes }: { writes: SegmentClassificationWrite[] }) => {
      await useApp.getState().saveSegmentEdits(writes);
      await useApp.getState().refreshBoreholeData();
      return { saved: writes.length };
    },
  },
  {
    name: 'recompute',
    description:
      '按当前判定口径重算分段等级（不修改口径本身）。scope：hole＝本孔，project＝整个项目。说法：「整项目重算一遍等级」',
    inputSchema: obj({ scope: { type: 'string', enum: ['hole', 'project'] } }, ['scope']),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ scope }: { scope: 'hole' | 'project' }) => ({
      result: await useApp.getState().regradeSegments(scope),
    }),
  },
  {
    name: 'recompute_impact',
    description: '预览重算影响面（多少段会自动变化、多少已被人工覆盖），不写库。说法：「重算会动多少段」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => ({ impact: await useApp.getState().regradeImpact() }),
  },
  {
    name: 'import_preview',
    description:
      '解析一个 Excel 成导入预览（孔号匹配、问题行、阻断项），不写库。支持 v13/v14 与 v9 宽表（自动内存转换）。' +
      '默认返回摘要（分段总表+阻断全文+警告抽样+完整性厚度分布，枚举为中文）；detail:"full" 返回逐行全量。说法：「先解析这个表看看有没有问题」',
    inputSchema: obj(
      {
        filePath: str('xlsx 绝对路径'),
        startDepth: num('起始深度 m，默认 0'),
        detail: { type: 'string', enum: ['summary', 'full'], description: '返回粒度，默认 summary' },
      },
      ['filePath'],
    ),
    requiredMode: 'read',
    run: async ({
      filePath,
      startDepth,
      detail,
    }: {
      filePath: string;
      startDepth?: number;
      detail?: 'summary' | 'full';
    }) => ({
      preview: summarizeImportPreview(
        (await useApp.getState().previewFile(filePath, Number(startDepth) || 0)) as never,
        detail,
      ),
    }),
  },
  {
    name: 'import_commit',
    description:
      '把解析好的预览写库（先 preview 再 commit，与界面同一条路径；**导入是整体替换该孔原有回次与分段**）。说法：「确认导入这个表」',
    inputSchema: obj(
      {
        filePath: str('xlsx 绝对路径'),
        startDepth: num('起始深度 m，默认 0'),
        boreholeId: int('目标孔；省略＝按孔号匹配'),
      },
      ['filePath'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      filePath,
      startDepth,
      boreholeId,
    }: {
      filePath: string;
      startDepth?: number;
      boreholeId?: number;
    }) => {
      const s = useApp.getState();
      const depth = Number(startDepth) || 0;
      const preview = await s.previewFile(filePath, depth);
      const name = String(filePath).split(/[\\/]/).pop() || '';
      await s.commitImport(preview, name, depth, boreholeId);
      await s.refreshBoreholeData();
      return { fileName: name };
    },
  },
  {
    name: 'import_batch_commit',
    description:
      '批量提交多个已体检通过的导入项（与界面批量面板同一条路径；有冲突时界面拒绝，这里同样拒绝）。说法：「这批表一次全导进去」',
    inputSchema: obj({ items: { type: 'array', items: { type: 'object' }, description: '与界面批量待提交项同结构' } }, [
      'items',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ items }: { items: BatchCommitItem[] }) => {
      await useApp.getState().commitBatch(items);
      await useApp.getState().refreshBoreholeData();
      return { committed: items.length };
    },
  },
  {
    name: 'section_lines_refresh',
    description: '重新读取当前项目的剖面线列表。说法：「剖面线列表刷新」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshProfileLines();
      return { lines: useApp.getState().profileLines.map((l) => ({ id: l.id, name: l.name })) };
    },
  },
  {
    name: 'section_boundaries_refresh',
    description:
      '重新读取当前剖面线上的人工地层界线。说法：「把这条剖面的界线重新读一遍」。section_boundary_delete 之后也要用它回读确认',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshProfileBoundaries();
      return { profileBoundaries: (useApp.getState().profileBoundaries ?? []).length };
    },
  },
  {
    name: 'section_select',
    description: '把当前剖面切换为指定剖面线。说法：「看第二条剖面」',
    inputSchema: obj({ lineId: int('剖面线 id') }, ['lineId']),
    requiredMode: 'read',
    run: async ({ lineId }: { lineId: number }) => {
      await useApp.getState().selectProfileLine(lineId);
      return { profileLineId: useApp.getState().profileLineId };
    },
  },
  {
    name: 'section_save',
    description:
      '保存剖面线或地质界线（kind：line＝剖面线，boundary＝人工圈定界线；points 为折点序列，剖面线≥2 点）。说法：「把这条剖面线存下来，折点是这些坐标」',
    inputSchema: obj(
      {
        kind: { type: 'string', enum: ['line', 'boundary'] },
        id: int('省略＝新建'),
        name: str('剖面线名（kind=line 用）'),
        boundaryKind: {
          type: 'string',
          enum: ['polyline', 'polygon'],
          description: '界线形状（kind=boundary 用，与外层 kind 无关）：polyline 折线 / polygon 闭合多边形',
        },
        points: { type: 'array', items: { type: 'object' }, description: '折点序列 [{x,y}…]' },
        note: str('备注'),
      },
      ['kind', 'points'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      kind,
      id,
      name,
      boundaryKind,
      points,
      note,
    }: {
      kind: 'line' | 'boundary';
      id?: number;
      name?: string;
      boundaryKind: 'polyline' | 'polygon';
      points: readonly ProfilePoint[];
      note?: string;
    }) => {
      const s = useApp.getState();
      if (kind === 'line') {
        const savedId = await s.saveProfileLine(id ?? null, name ?? '', points, note ?? '');
        if (savedId == null) throw new Error('剖面线没存进去：折点少于 2 个或写库失败（返回里没拿到新 id 就是没落库）');
        await s.refreshProfileLines();
        return { kind, profileLineId: savedId };
      }
      const savedId = await s.saveProfileBoundary(id ?? null, boundaryKind, points, note ?? '');
      if (savedId == null) throw new Error('界线没存进去：形状类型只认 polyline/polygon，或折点不足、写库失败');
      await s.refreshProfileBoundaries();
      return { kind, profileBoundaryId: savedId };
    },
  },
  {
    name: 'stats_export_excel',
    description:
      '导出分段成果表 Excel（与统计页「导出 Excel 成果表」同一行口径、同一写出样式：深蓝加粗表头、首行冻结）。说法：「导出成果表」「把成果表打成 Excel 交付」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .xlsx 后缀'),
        scope: {
          type: 'string',
          enum: ['hole', 'project'],
          description: 'hole＝当前孔；project＝当前项目（多一列孔号）',
        },
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, scope }: { destPath: string; scope?: 'hole' | 'project' }) =>
      writeSegmentFile('xlsx', String(destPath), scope),
  },
  {
    name: 'stats_export_csv',
    description: '导出分段成果 CSV（带 BOM，Excel 双击不乱码）。说法：「统计结果导个 csv」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .csv 后缀'),
        scope: { type: 'string', enum: ['hole', 'project'] },
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, scope }: { destPath: string; scope?: 'hole' | 'project' }) =>
      writeSegmentFile('csv', String(destPath), scope),
  },
  {
    name: 'report_export_excel',
    description:
      '导出成果报表 Excel（三工作表：成果表 / 占比统计 / 口径说明，含表头偏好与签字栏，与报表页「导出 Excel…」同一口径 engine/reportExport）。说法：「出成果报表」「把这个项目的报表导成 Excel 交付」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .xlsx 后缀'),
        scope: { type: 'string', enum: ['borehole', 'project'], description: '省略＝project（整项目）' },
        signMode: {
          type: 'string',
          enum: ['printed', 'blank'],
          description: 'printed＝带签字栏姓名；blank＝留空手签。省略＝printed',
        },
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({
      destPath,
      scope,
      signMode,
    }: {
      destPath: string;
      scope?: 'borehole' | 'project';
      signMode?: 'printed' | 'blank';
    }) => writeReportFile(String(destPath), scope, signMode),
  },
  {
    name: 'column_chart_export_svg',
    description:
      '导出柱状图 SVG（矢量、多页竖排成一张，取的是屏幕上正在显示的那几页，所见即所导出）。需要先切到柱状图界面并选好钻孔。说法：「把这个孔的柱状图存成矢量图」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .svg 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.svg')) throw new Error('destPath 必须以 .svg 结尾');
      const { pages, paper } = requireColumnChartPages();
      return writeColumnChartSvg(p, pages, paper);
    },
  },
  {
    name: 'column_chart_export_png',
    description:
      '导出柱状图 PNG（逐页栅格化，多页时文件名自动带页码）。需要先切到柱状图界面并选好钻孔。说法：「柱状图出几张 png 图，300dpi」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .png 后缀；多页时会自动加页码'),
        dpi: num('像素密度，默认 300，最低 30'),
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, dpi }: { destPath: string; dpi?: number }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      const { pages, paper } = requireColumnChartPages();
      const d = Math.max(30, Math.round(Number(dpi) || 300));
      return writeColumnChartPng(p, pages, paper, d);
    },
  },
  {
    name: 'section_export_dxf',
    description:
      '导出剖面 DXF（给 CAD 的矢量实体：按围岩类别分层，GAP 与人工地质界线各自单独成层）。需要先在界面上打开剖面图。说法：「把这个剖面导成 dxf 给 CAD」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .dxf 后缀'),
        withDatum: { type: 'boolean', description: '是否写入基准高程（对应界面上基准高程输入框有值），省略＝写' },
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, withDatum }: { destPath: string; withDatum?: boolean }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.dxf')) throw new Error('destPath 必须以 .dxf 结尾');
      const s = requireSectionScene();
      const st = useApp.getState();
      const project = st.projects.find((x) => x.id === st.projectId) ?? null;
      return writeSectionDxf(p, s.model(), { withDatum: withDatum !== false, projectName: project?.name });
    },
  },
  {
    name: 'section_export_svg',
    description:
      '导出剖面 SVG（矢量，可在 CAD 或浏览器里继续量；取屏幕上正在显示的那张剖面）。说法：「剖面存成矢量图」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .svg 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.svg')) throw new Error('destPath 必须以 .svg 结尾');
      return writeSectionSvg(p, requireSectionScene().svg());
    },
  },
  {
    name: 'section_export_png',
    description: '导出剖面 PNG（按 dpi 栅格化，取屏幕上正在显示的那张剖面）。说法：「剖面出张 png，300dpi」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .png 后缀'), dpi: num('像素密度，默认 300，最低 1') }, [
      'destPath',
    ]),
    requiredMode: 'read',
    run: async ({ destPath, dpi }: { destPath: string; dpi?: number }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      const s = requireSectionScene();
      return writeSectionPng(p, s.svg(), s.size(), Math.max(1, Math.round(Number(dpi) || 300)));
    },
  },
  {
    name: 'borehole3d_export_dxf',
    description:
      '导出三维钻孔 DXF（R2007，含 3D 模型与 2D 剖面；按围岩类别分层，GAP 与未分类各自成层）。要先 ui_navigate 到 column（三维页签）并等模型加载。说法：「三维模型导成 dxf 给 CAD」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .dxf 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.dxf')) throw new Error('destPath 必须以 .dxf 结尾');
      const s = require3dScene();
      const st = useApp.getState();
      const project = st.projects.find((x) => x.id === st.projectId) ?? null;
      return writeBorehole3dDxf(p, s.dxfHoles(), project?.cave_axis_azimuth ?? null);
    },
  },
  {
    name: 'borehole3d_export_png',
    description:
      '导出三维画面 PNG（三维模式取当前帧，平面模式取 echarts 平面图——所见即所导出）。要先 ui_navigate 到 column（三维页签）。说法：「三维这个角度截一张 png」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .png 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      return writeBorehole3dPng(p, require3dScene().pngBytes());
    },
  },
  {
    name: 'prefs_update',
    description:
      '改一个**界面偏好**（不是判定口径）。key 只接受这三项：reportRowsPerPage＝报表每页段数；' +
      'sectionRadius＝剖面里孔的显示半径 m；statsHintHoles＝统计页提示用几个孔。' +
      '值会按界面同一套解析函数校验后才落库。**判定阈值、判级表、F0.2 规则一律改不动**（不在白名单里，服务端直接拒绝）。说法：「报表每页改成 30 段」',
    inputSchema: obj(
      {
        key: {
          type: 'string',
          enum: ['reportRowsPerPage', 'sectionRadius', 'statsHintHoles'],
          description: '偏好名（白名单，别的键一律拒绝）',
        },
        value: { type: ['string', 'number'], description: '新值；按界面同款解析函数校验' },
      },
      ['key', 'value'],
    ),
    // 写的是库里的设置，所以按写类对待：需要 data 档且本轮已有成功备份（服务端判定）
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      key,
      value,
    }: {
      key: 'reportRowsPerPage' | 'sectionRadius' | 'statsHintHoles';
      value: string | number;
    }) => updatePref(String(key), value),
  },
  {
    name: 'backup_list',
    description:
      '列出自动备份文件（默认看 MCP 备份目录：<库文件同级>/mcp-backups，与 backup_now 的默认落点一致）。返回文件名与大小，供恢复前挑对文件。说法：「看看现在有哪些备份」',
    inputSchema: obj({
      dir: str('备份目录绝对路径；省略＝mcp-backups'),
      maxFiles: num('最多列多少个文件，默认 200'),
    }),
    requiredMode: 'read',
    run: async ({ dir, maxFiles }: { dir?: string; maxFiles?: number }) => {
      if (!isTauri()) throw new Error('列出备份要桌面版：浏览器开发模式访问不了本机文件');
      const d = dir == null ? await mcpBackupDir() : String(dir);
      const n = Math.max(1, Math.min(2000, Math.round(Number(maxFiles) || 200)));
      let listing: Awaited<ReturnType<typeof listFilesInDir>>;
      try {
        listing = await listFilesInDir(d, 0, n);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 默认目录在首次备份前本就不存在：列空不算错（重测 R-06）。
        // 显式传的目录、以及「不可读」类错误照抛——静默吞权限错误更误导
        if (dir == null && msg.includes('目录不存在')) {
          return { dir: d, count: 0, files: [], note: '尚无备份：backup_now 成功后这里才会有文件' };
        }
        throw e;
      }
      const files = (listing as unknown as { files?: unknown[] }).files;
      return { dir: d, count: Array.isArray(files) ? files.length : null, listing };
    },
  },
  {
    name: 'backup_restore',
    description:
      '把一个备份文件排队为**下次启动时生效**的恢复（与界面「从备份恢复」同一条路径：先只读校验、不合格直接拒绝，再自动给当前库留底）。**不会立即覆盖当前数据**，返回里会说明需重启。说法：「用最早那个备份恢复，下次启动生效」',
    inputSchema: obj({ srcPath: str('备份文件绝对路径（必须是 .db 且能通过完整性校验）') }, ['srcPath']),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ srcPath }: { srcPath: string }) => {
      if (!isTauri()) throw new Error('恢复要桌面版：浏览器开发模式访问不了本机文件');
      const src = String(srcPath);
      if (!src.toLowerCase().endsWith('.db')) throw new Error('srcPath 必须是 .db 备份文件');
      // 与界面同款的硬校验：先只读校验 + 健康门槛，不合格绝不排队（不留后患）
      const info = await verifyBackup(src);
      const blocker = healthBlocker(info);
      if (blocker != null) throw new Error(`不能用于恢复：${blocker}`);
      const plan = await stageRestore(src, backupStamp(Date.now()));
      return {
        staged: true,
        restartRequired: true,
        srcPath: src,
        safetyPath: plan.safetyPath,
        health: healthSummary(info),
        提示: '恢复还没生效：必须重启 RockCore 才会在启动最开始换身；换身前还会再自检一次，不合格自动回滚',
      };
    },
  },
  {
    name: 'project_delete',
    description:
      '删除整个项目（其钻孔、回次、分段、附件引用随之失效）。高危动作：必须回传与库里一致的项目名 expectName 做二次核对，防止 id 记错删错；需 data 档且本轮已有成功备份。说法：「把那个测试工点删掉」',
    inputSchema: obj({ projectId: int('项目 id'), expectName: str('与库里完全一致的项目名（防误删）') }, [
      'projectId',
      'expectName',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ projectId, expectName }: { projectId: number; expectName: string }) => {
      const s = useApp.getState();
      const p = s.projects.find((x) => x.id === Number(projectId));
      if (p == null) throw new Error(`找不到项目 id=${projectId}（可能已被删除），请先 project_refresh 再试`);
      if (String(expectName) !== p.name) {
        throw new Error(`名称核对不一致，已中止：你要删「${expectName}」，但 id=${projectId} 在库里是「${p.name}」`);
      }
      await s.removeProject(p.id);
      await s.refreshProjects();
      return { deleted: 'project', id: p.id, name: p.name };
    },
  },
  {
    name: 'borehole_delete',
    description:
      '删除一个钻孔及其回次与分段。高危：必须回传与库里一致的孔号 expectNumber 做二次核对；需 data 档 + 已成功备份。说法：「ZK7 是重复录的，删掉」',
    inputSchema: obj({ boreholeId: int('钻孔 id'), expectNumber: str('与库里完全一致的孔号（防误删）') }, [
      'boreholeId',
      'expectNumber',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ boreholeId, expectNumber }: { boreholeId: number; expectNumber: string }) => {
      const s = useApp.getState();
      const b = s.boreholes.find((x) => x.id === Number(boreholeId));
      if (b == null) throw new Error(`找不到钻孔 id=${boreholeId}（可能已被删除），请先 borehole_refresh 再试`);
      if (String(expectNumber) !== b.number) {
        throw new Error(
          `孔号核对不一致，已中止：你要删「${expectNumber}」，但 id=${boreholeId} 在库里是「${b.number}」`,
        );
      }
      await s.removeBorehole(b.id);
      await s.refreshBoreholes();
      return { deleted: 'borehole', id: b.id, number: b.number };
    },
  },
  {
    name: 'section_line_delete',
    description:
      '删除一条剖面线（其上人工圈定的地层界线一起删；不动任何钻孔、分段与回次数据）。需 data 档 + 已成功备份；必须回传与库里一致的剖面线名 expectName。说法：「第二条剖面是画错的，删了」',
    inputSchema: obj({ lineId: int('剖面线 id'), expectName: str('与库里完全一致的剖面线名（防误删）') }, [
      'lineId',
      'expectName',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ lineId, expectName }: { lineId: number; expectName: string }) => {
      const s = useApp.getState();
      const l = s.profileLines.find((x) => x.id === Number(lineId));
      if (l == null) throw new Error(`找不到剖面线 id=${lineId}（可能已被删除），请先 section_lines_refresh 再试`);
      if (String(expectName) !== l.name) {
        throw new Error(`名称核对不一致，已中止：你要删「${expectName}」，但 id=${lineId} 在库里是「${l.name}」`);
      }
      // 免掉界面上的确认框（agent 面前没有对话框），但门槛一项没减：权限档、备份前置、审计、名称核对都在
      await s.removeProfileLine(l.id, true);
      await s.refreshProfileLines();
      return { deleted: 'section_line', id: l.id, name: l.name };
    },
  },
  {
    name: 'section_boundary_delete',
    description:
      '删除一条人工圈定的地层界线（只删这一条界线，不动剖面线与任何钻孔数据）。需 data 档 + 已成功备份；必须回传与库里一致的界线类型 expectKind 做核对。说法：「那条人工界线画歪了，删掉」',
    inputSchema: obj(
      { boundaryId: int('界线 id'), expectKind: { type: 'string', description: '与库里一致的界线类型（防误删）' } },
      ['boundaryId', 'expectKind'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ boundaryId, expectKind }: { boundaryId: number; expectKind: string }) => {
      const s = useApp.getState();
      const b = (s.profileBoundaries ?? []).find((x) => x.id === Number(boundaryId));
      if (b == null)
        throw new Error(`找不到地层界线 id=${boundaryId}（可能已被删除），请先 section_boundaries_refresh 再试`);
      if (String(expectKind) !== b.kind) {
        throw new Error(
          `类型核对不一致，已中止：你要删 kind=${expectKind}，但 id=${boundaryId} 在库里是 kind=${b.kind}`,
        );
      }
      await s.removeProfileBoundary(b.id);
      await s.refreshProfileBoundaries();
      return { deleted: 'section_boundary', id: b.id, kind: b.kind };
    },
  },
  {
    name: 'template_download',
    description:
      '把软件内置的导入模板（Excel）写到指定路径，供现场按模板填数或发给协作方。与界面「下载导入模板」取的是同一份内置资源。说法：「给我一个空白导入模板」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .xlsx 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
      if (!isTauri()) throw new Error('取内置模板要桌面版：浏览器开发模式读不到打包资源');
      const buf = await bundledTemplate();
      await writeFileBytes(p, new Uint8Array(buf));
      return { path: p, bytes: buf.byteLength };
    },
  },
  {
    name: 'import_issues_export',
    description:
      '把一个 Excel 的**解析结果**（孔号匹配、问题行、阻断项）导出成 JSON 文件，便于把"哪里不对"交给人或另一个工具去看；不写库。说法：「这个表哪里有问题，导个清单给我」',
    inputSchema: obj(
      {
        filePath: str('要解析的 xlsx 绝对路径'),
        destPath: str('输出 JSON 的绝对路径，必须带 .json 后缀'),
        startDepth: num('起始深度 m，默认 0'),
      },
      ['filePath', 'destPath'],
    ),
    requiredMode: 'read',
    run: async ({ filePath, destPath, startDepth }: { filePath: string; destPath: string; startDepth?: number }) => {
      const out = String(destPath);
      if (!out.toLowerCase().endsWith('.json')) throw new Error('destPath 必须以 .json 结尾');
      const s = useApp.getState();
      const depth = Number(startDepth) || 0;
      const preview = await s.previewFile(String(filePath), depth);
      const text = JSON.stringify({ filePath: String(filePath), startDepth: depth, preview }, null, 2);
      const bytes = new TextEncoder().encode(text);
      await writeFileBytes(out, bytes);
      return { path: out, bytes: bytes.byteLength };
    },
  },
  {
    name: 'attachment_list',
    description:
      '列出某个钻孔的附件（只给元信息：id、文件名、类型、大小、上传时间——不把二进制塞进对话）。说法：「ZK3 有哪些照片和 PDF」',
    inputSchema: obj({ boreholeId: int('钻孔 id；省略＝当前钻孔') }),
    requiredMode: 'read',
    run: async ({ boreholeId }: { boreholeId?: number }) => {
      const { db, holeId } = attachmentTarget(boreholeId);
      const rows = await listAttachments(db, holeId);
      return { boreholeId: holeId, count: rows.length, attachments: rows };
    },
  },
  {
    name: 'attachment_read',
    description:
      '把一个附件写到指定路径（落盘给人看或用其它工具打开）。不把二进制回给调用方，避免上下文被图片/文档撑爆。说法：「把那张岩心照片导出来看看」',
    inputSchema: obj({ attachmentId: int('附件 id（用 attachment_list 查）'), destPath: str('目标文件绝对路径') }, [
      'attachmentId',
      'destPath',
    ]),
    requiredMode: 'read',
    run: async ({ attachmentId, destPath }: { attachmentId: number; destPath: string }) => {
      const s = useApp.getState();
      if (s.db == null) throw new Error('数据库尚未就绪');
      const full = await getAttachment(s.db, Number(attachmentId));
      if (full == null) throw new Error(`找不到附件 id=${attachmentId}（先用 attachment_list 确认）`);
      const bytes = base64ToBytes(full.data_b64);
      await writeFileBytes(String(destPath), bytes);
      return { path: String(destPath), bytes: bytes.byteLength, fileName: full.file_name };
    },
  },
  {
    name: 'attachment_add',
    description:
      '把一个本机文件作为附件挂到指定钻孔（整批一个事务：要么全成要么全不入库）。需 data 档 + 已成功备份。说法：「把这份编录 PDF 挂到 ZK3 上」',
    inputSchema: obj(
      {
        filePath: str('本机文件绝对路径'),
        boreholeId: int('钻孔 id；省略＝当前钻孔'),
        fileName: str('入库显示名；省略＝用文件名'),
      },
      ['filePath'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ filePath, boreholeId, fileName }: { filePath: string; boreholeId?: number; fileName?: string }) => {
      if (!isTauri()) throw new Error('读本机文件要桌面版：浏览器开发模式访问不了文件系统');
      const { db, holeId } = attachmentTarget(boreholeId);
      const src = String(filePath);
      const buf = await readFileBytes(src);
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength === 0) throw new Error('文件是空的，不入库（避免留一个打不开的附件）');
      const name = fileName == null ? src.split(/[\\/]/).pop() || src : String(fileName);
      await addAttachments(db, holeId, [
        { fileName: name, mime: guessMime(name), sizeBytes: bytes.byteLength, dataB64: bytesToBase64(bytes) },
      ]);
      return { boreholeId: holeId, fileName: name, bytes: bytes.byteLength };
    },
  },
  {
    name: 'attachment_remove',
    description:
      '删除一个附件（只删库里这一条附件记录，不动钻孔、回次与分段）。高危：必须回传与库里一致的文件名 expectFileName 做二次核对。需 data 档 + 已成功备份。说法：「那张糊掉的照片删掉」',
    inputSchema: obj({ attachmentId: int('附件 id'), expectFileName: str('与库里完全一致的文件名（防误删）') }, [
      'attachmentId',
      'expectFileName',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ attachmentId, expectFileName }: { attachmentId: number; expectFileName: string }) => {
      const s = useApp.getState();
      if (s.db == null) throw new Error('数据库尚未就绪');
      const id = Number(attachmentId);
      const full = await getAttachment(s.db, id);
      if (full == null) throw new Error(`找不到附件 id=${id}（可能已删除），请先 attachment_list 再试`);
      if (String(expectFileName) !== full.file_name) {
        throw new Error(
          `文件名核对不一致，已中止：你要删「${expectFileName}」，但 id=${id} 在库里是「${full.file_name}」`,
        );
      }
      await deleteAttachment(s.db, id);
      return { deleted: 'attachment', id, fileName: full.file_name };
    },
  },
  {
    name: 'batch_attach_preview',
    description:
      '扫一个目录，按文件名里的孔号**预览**批量挂接结果（匹配到哪个孔、哪些没匹配、各多大），**一个字节都不写**。' +
      '先预览再提交，避免把上千个文件挂错孔。返回的 snapshotDigest 要在 batch_attach_commit 原样带回：' +
      '提交时目录有任何增删改会被拒绝。说法：「这个目录里的照片能对上哪些孔」',
    inputSchema: obj(
      {
        dir: str('目录绝对路径'),
        depth: num('递归深度，默认 3'),
        maxFiles: num('最多扫描文件数，默认 5000'),
        maxMb: num(`单文件大小上限 MB，默认 ${BATCH_ATTACH_MAX_MB}（只影响 willAttach 计数）`),
      },
      ['dir'],
    ),
    requiredMode: 'read',
    run: async ({
      dir,
      depth,
      maxFiles,
      maxMb,
    }: {
      dir: string;
      depth?: number;
      maxFiles?: number;
      maxMb?: number;
    }) => {
      const { rows } = await scanAttachRows(
        String(dir),
        Math.round(Number(depth) || 3),
        Math.round(Number(maxFiles) || 5000),
      );
      const matched = rows.filter((r) => r.matched != null);
      const maxBytes = (Number(maxMb) || BATCH_ATTACH_MAX_MB) * 1024 * 1024;
      const typed = matched.filter((r) => attachmentMime(r.fileName) != null);
      return {
        dir: String(dir),
        total: rows.length,
        matched: matched.length,
        unmatched: rows.length - matched.length,
        willAttach: typed.filter((r) => r.sizeBytes <= maxBytes).length,
        unsupportedType: matched.length - typed.length,
        overSizeLimit: typed.length - typed.filter((r) => r.sizeBytes <= maxBytes).length,
        snapshotDigest: await attachSnapshotDigest(rows),
        byHole: matched.reduce<Record<string, number>>((acc, r) => {
          acc[String(r.matched)] = (acc[String(r.matched)] ?? 0) + 1;
          return acc;
        }, {}),
        // 未匹配的名单只给前 50 条，避免把整个目录塞进对话
        unmatchedSample: rows
          .filter((r) => r.matched == null)
          .slice(0, 50)
          .map((r) => r.fileName),
      };
    },
  },
  {
    name: 'batch_attach_commit',
    description:
      '按文件名里的孔号把一批文件**实际挂接**到对应钻孔（与界面「批量挂接」同一匹配器、同一读取校验、同一分批写库）。' +
      '只挂能匹配上孔的文件，匹配不上的**一律跳过并回报名单**，绝不猜孔。' +
      '**务必带回 batch_attach_preview 的 snapshotDigest**：预览之后目录有任何增删改会整批拒绝，防止挂到一半文件已换。' +
      '需 data 档 + 已成功备份。说法：「把这个目录的岩心照片按孔号自动挂上去」',
    inputSchema: obj(
      {
        dir: str('目录绝对路径'),
        depth: num('递归深度，默认 3'),
        maxFiles: num('最多扫描文件数，默认 5000'),
        maxMb: num(`单文件大小上限 MB，默认 ${BATCH_ATTACH_MAX_MB}（与界面默认一致）`),
        snapshotDigest: str('batch_attach_preview 返回的 snapshotDigest，原样带回'),
      },
      ['dir'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      dir,
      depth,
      maxFiles,
      maxMb,
      snapshotDigest,
    }: {
      dir: string;
      depth?: number;
      maxFiles?: number;
      maxMb?: number;
      snapshotDigest?: string;
    }) => {
      const { db, rows } = await scanAttachRows(
        String(dir),
        Math.round(Number(depth) || 3),
        Math.round(Number(maxFiles) || 5000),
      );
      let staleWarning: string | undefined;
      if (snapshotDigest != null) {
        const nowDigest = await attachSnapshotDigest(rows);
        if (nowDigest !== String(snapshotDigest)) {
          throw new Error(
            `预览之后目录有变化（文件增删、改名或内容改动），已中止挂接：请重新 batch_attach_preview，用新 snapshotDigest 再提交。当前扫到 ${rows.length} 个文件`,
          );
        }
      } else {
        staleWarning = '未带 snapshotDigest：跳过了「预览后目录未变」校验，建议先 preview 再原样带回提交';
      }
      const s = useApp.getState();
      const maxBytes = (Number(maxMb) || BATCH_ATTACH_MAX_MB) * 1024 * 1024;
      const matched = rows.filter((r) => r.matched != null);
      const skipped = rows.filter((r) => r.matched == null).map((r) => r.fileName);
      const failed: Array<{ fileName: string; reason: string }> = [];
      let attached = 0;
      for (const holeNumber of [...new Set(matched.map((r) => String(r.matched)))]) {
        const hole = s.boreholes.find((b) => b.number === holeNumber);
        if (hole == null) {
          for (const r of matched.filter((x) => String(x.matched) === holeNumber)) {
            failed.push({ fileName: r.fileName, reason: `项目里找不到钻孔 ${holeNumber}` });
          }
          continue;
        }
        const items: Array<{ fileName: string; mime: string; sizeBytes: number; dataB64: string }> = [];
        for (const r of matched.filter((x) => String(x.matched) === holeNumber)) {
          const out = await readAttachment(r.path, maxBytes);
          if (!out.ok) {
            failed.push({ fileName: r.fileName, reason: out.reason });
            continue;
          }
          items.push(out.item);
          if (items.length >= ATTACH_WRITE_BATCH) {
            await addAttachments(db, hole.id, items.splice(0, items.length));
            attached += ATTACH_WRITE_BATCH;
          }
        }
        if (items.length > 0) {
          await addAttachments(db, hole.id, items);
          attached += items.length;
        }
      }
      // 附件列表由附件面板自己按当前孔重新取；这里不越权去刷别人的本地状态
      return {
        dir: String(dir),
        attached,
        failedCount: failed.length,
        failedSample: failed.slice(0, 50),
        skippedUnmatched: skipped.length,
        skippedSample: skipped.slice(0, 50),
        warning: staleWarning,
      };
    },
  },
  {
    name: 'batch_import_issues_export',
    description:
      '一次体检多个 Excel，把它们的问题行汇总导出成 xlsx（与界面「导出问题清单」用**同一个引擎函数**、同一套列与样式），不写库。' +
      '说法：「这一批表都有哪些问题，出个 xlsx 给现场核对」',
    inputSchema: obj(
      {
        files: { type: 'array', items: { type: 'string' }, description: 'xlsx 绝对路径列表（最多 200 个）' },
        destPath: str('输出 xlsx 绝对路径，必须带 .xlsx 后缀'),
      },
      ['files', 'destPath'],
    ),
    requiredMode: 'read',
    run: async ({ files, destPath }: { files: string[]; destPath: string }) => {
      const out = String(destPath);
      if (!out.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
      const list = Array.isArray(files) ? files.map(String) : [];
      if (list.length === 0) throw new Error('files 不能为空');
      if (list.length > 200) throw new Error('一次最多 200 个文件，请分批导出（别把内存与耗时一口气吃掉）');
      const s = useApp.getState();
      const rows: IssueExportRow[] = [];
      const perFile: Array<{ fileName: string; issues: number }> = [];
      const failed: Array<{ fileName: string; reason: string }> = [];
      for (const p of list) {
        const fileName = p.split(/[\\/]/).pop() ?? p;
        try {
          const preview = await s.previewFile(p, 0);
          const issues = buildIssueList(preview);
          perFile.push({ fileName, issues: issues.length });
          const holeNo = preview.boreholeNo ?? '';
          for (const issue of issues) rows.push({ fileName, holeNo, issue });
        } catch (ex) {
          failed.push({ fileName, reason: ex instanceof Error ? ex.message : String(ex) });
        }
      }
      // 与界面同口径：没有问题行就不产出空清单文件，改成明确报错
      if (rows.length === 0) {
        throw new Error(
          `这批文件没有可导出的问题行（检查了 ${perFile.length} 个文件${failed.length > 0 ? `，另有 ${failed.length} 个打不开` : ''}）`,
        );
      }
      const bytes = await buildIssueWorkbook(rows);
      await writeFileBytes(out, bytes);
      return {
        path: out,
        bytes: bytes.byteLength,
        rows: rows.length,
        filesChecked: perFile.length,
        filesWithIssues: perFile.filter((f) => f.issues > 0).length,
        failedCount: failed.length,
        failedSample: failed.slice(0, 20),
      };
    },
  },
  // ── 改软件（code 档）：全部薄封装 evolveRuntime，不写第二套逻辑；受保护文件在本层就被拒 ──
  {
    name: 'code_env',
    description:
      '读"改软件"这件事的工作环境：工作副本源码目录在哪、有没有随包的基线哈希。改代码前先看清自己在改哪一份。说法：「现在能改的是哪份源码」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => ({ env: await getEvolveRuntime().env(), meta: await getEvolveRuntime().readMeta() }),
  },
  {
    name: 'source_list',
    description: '列出工作副本里可改的前端源码相对路径（工作副本根之下的文件）。说法：「前端有哪些源码文件」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const files = await getEvolveRuntime().listSource();
      return { count: files.length, files: files.slice(0, 400) };
    },
  },
  {
    name: 'source_read',
    description:
      '读工作副本里一个文件的当前内容（相对路径，如 src/views/StatsView.tsx）。' +
      '**只限工作副本内路径；读不受写禁区限制**——`package.json`、`tauri.conf.json` 这类改不动的文件允许读（读不是写）。' +
      '说法：「把统计页源码给我看看」',
    inputSchema: obj({ path: str('相对工作副本根的路径') }, ['path']),
    requiredMode: 'code',
    run: async ({ path }: { path: string }) => {
      const rel = assertReadableSource(String(path));
      const text = await getEvolveRuntime().readSource(rel);
      return { path: rel, bytes: text.length, lines: text.split('\n').length, content: text };
    },
  },
  {
    name: 'source_write',
    description:
      '整体改写工作副本里的一个源码文件。**写之前先把原字节存进快照目录**（返回 snapshotDir 与 stamp，可整批回退）；' +
      '判定口径与门禁文件（`src/engine/**` 口径、黄金哈希基线、`package.json`、`tauri.conf.json` 等）**一律 E_PROTECTED 拒绝，任何档都改不动**。' +
      '改完必须 guard_run 再 build_frontend / web_apply，否则不算生效。说法：「把统计页那个提示文案改掉」',
    inputSchema: obj({ path: str('相对路径'), content: str('新内容（整份替换）') }, ['path', 'content']),
    requiredMode: 'code',
    run: async ({ path, content }: { path: string; content: string }) => {
      const rel = assertWritableSource(String(path));
      const rt = getEvolveRuntime();
      const stamp = stampOf(Date.now());
      const dir = await codeSnapshotDir(stamp);
      const old = await rt.readSource(rel).catch(() => null);
      if (old != null) await snapshotSource(dir, rel, old);
      await rt.writeSource(rel, String(content));
      invalidateHotupdateGates();
      return {
        path: rel,
        written: true,
        previousExisted: old != null,
        stamp,
        snapshotDir: dir,
        下一步: 'guard_run → build_frontend → web_apply',
      };
    },
  },
  {
    name: 'source_patch',
    description:
      '对源码做**小范围替换**（比整份写 safer）：oldText 必须在文件里恰好出现一次，找不到报 E_PATCH_MISS、出现多次报 E_PATCH_AMBIGUOUS，绝不猜改哪一处。同样先存快照、同样拒绝受保护文件。说法：「把那句提示里的『保存』改成『写入』」',
    inputSchema: obj(
      { path: str('相对路径'), oldText: str('要被替换的原文（必须唯一）'), newText: str('替换成什么') },
      ['path', 'oldText', 'newText'],
    ),
    requiredMode: 'code',
    run: async ({ path, oldText, newText }: { path: string; oldText: string; newText: string }) => {
      const rel = assertWritableSource(String(path));
      const rt = getEvolveRuntime();
      const before = await rt.readSource(rel);
      const { text } = applyUniquePatch(before, String(oldText), String(newText));
      const stamp = stampOf(Date.now());
      const dir = await codeSnapshotDir(stamp);
      await snapshotSource(dir, rel, before);
      await rt.writeSource(rel, text);
      invalidateHotupdateGates();
      return {
        path: rel,
        patched: true,
        linesBefore: before.split('\n').length,
        linesAfter: text.split('\n').length,
        stamp,
        snapshotDir: dir,
      };
    },
  },
  {
    name: 'source_rollback',
    description:
      '把某个源码文件退回快照里的原字节（用 source_write / source_patch 返回的 stamp）。改坏了不用靠 git 恢复。说法：「刚才那个文件改坏了，退回去」',
    inputSchema: obj({ path: str('相对路径'), stamp: str('批次戳（改动工具返回的）') }, ['path', 'stamp']),
    requiredMode: 'code',
    run: async ({ path, stamp }: { path: string; stamp: string }) => {
      const rel = assertWritableSource(String(path));
      const original = await readSnapshot(await codeSnapshotDir(String(stamp)), rel);
      await getEvolveRuntime().writeSource(rel, original);
      invalidateHotupdateGates();
      return { path: rel, restored: true, stamp: String(stamp), lines: original.split('\n').length };
    },
  },
  {
    name: 'source_diff',
    description:
      '对照随包基线给出工作副本改了什么（含**受保护文件是否被改**的清单）。说法：「我改了哪些文件，动没动判定文件」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const { diff, changedProtected } = await getEvolveRuntime().sourceDiff();
      return { changedProtected, diff };
    },
  },
  {
    name: 'guard_run',
    description:
      '跑四步门禁（受保护哈希 → tsc → 黄金哈希 → 构建），任何一步失败即停、后面步骤标跳过。MCP 侧**不提供解锁受保护改动**的开关，所以动了判定口径一定红。说法：「跑一遍门禁看看能不能出包」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const { report, env } = await getEvolveRuntime().guard({ allowProtectedChanges: false });
      // 只记"最后一次真实读数"：绿了才算通过，红了立刻作废（下一步 web_apply 会拒）
      lastGuardGreen = report.ok === true;
      return { ok: report.ok, steps: report.steps, env };
    },
  },
  {
    name: 'build_frontend',
    description:
      '用随包构建链出前端产物（vite build）。改完代码要先 guard_run 全绿再这里出 dist。说法：「重新构建一下前端」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const r = await getEvolveRuntime().run('build');
      lastBuildOk = r.ok === true;
      return { ok: r.ok, code: r.code, output: r.output.slice(-4000) };
    },
  },
  {
    name: 'web_apply',
    description:
      '把新构建出的前端换进正在装的软件里（先自动把现有 web/ 备份成 backupId，再换入，然后触发重载）。' +
      '**重载失败会自动回滚到刚才那份备份**并把原因报出来。这一步之前必须先 guard_run 全绿。说法：「让刚才的改动生效」',
    inputSchema: obj({ keep: num('保留几份历史备份，默认沿用软件内的保留策略') }),
    requiredMode: 'code',
    run: async ({ keep }: { keep?: number }) => {
      const rt = getEvolveRuntime();
      // 热更前的硬闸：没跑过门禁、门禁是红、或最近一次构建失败，一律不许把新前端换上去。
      // 换上去的 dist 直接决定现场能不能用，坏 dist 只能靠重装解决，所以这里宁可拒。
      if (!lastGuardGreen || !lastBuildOk) {
        throw new Error(
          `E_GUARD_NOT_GREEN｜换前端之前必须先 guard_run 全绿、再 build_frontend 成功` +
            `（当前 guard=${lastGuardGreen ? '绿' : '未通过或没跑过'}，build=${lastBuildOk ? '成功' : '未通过或没跑过'}）；` +
            `任何一次源码改动都会把这两项重新置为未验证`,
        );
      }
      const r = await rt.deploy({ keep: keep == null ? undefined : Number(keep) });
      try {
        const reloaded = await rt.reload();
        return { applied: true, backupId: r.backupId, bytes: r.bytes, pruned: r.pruned, reload: reloaded };
      } catch (ex) {
        await rt.restore(r.backupId).catch(() => undefined);
        throw new Error(
          `换入后重载失败：${ex instanceof Error ? ex.message : String(ex)}；已自动回滚到备份 ${r.backupId}`,
        );
      }
    },
  },
  {
    name: 'web_backups',
    description: '列出前端热更的历史备份（id、文件数、字节），供回滚挑对那一份。说法：「之前换过几次前端，各是多大」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const list = await getEvolveRuntime().backups();
      return { count: list.length, backups: list };
    },
  },
  {
    name: 'web_rollback',
    description:
      '把前端退回某一次备份（配合 web_backups 的 id）。这是"改坏了立刻恢复现场"的入口。说法：「刚那次热更不对劲，退回上一个版本」',
    inputSchema: obj({ backupId: str('备份 id') }, ['backupId']),
    requiredMode: 'code',
    run: async ({ backupId }: { backupId: string }) => {
      await getEvolveRuntime().restore(String(backupId));
      return { restored: true, backupId: String(backupId) };
    },
  },
  {
    name: 'settings_font_scale',
    description:
      '改界面字号档位（比例值，与设置页那排按钮一致）。说法：「字体调大一号」。判定阈值与判级表不在此列、也改不动',
    inputSchema: obj({ ratio: num('字号比例') }, ['ratio']),
    requiredMode: 'read',
    run: async ({ ratio }: { ratio: number }) => {
      await useApp.getState().setFontScale(ratio);
      return { fontScale: useApp.getState().fontScale };
    },
  },
];

export function controlToolList(): ControlSpec[] {
  return CONTROL_OPS.map(({ name, description, inputSchema, requiredMode, requiresBackup }) => ({
    name,
    description,
    inputSchema,
    requiredMode,
    requiresBackup: requiresBackup === true,
  }));
}

export type ControlInvoke = { id: number; tool: string; args: Record<string, unknown> };

/** 一次 `mcp:invoke` 的完整处理：查表 → 执行 → 回 mcp_resolve。异常也回错误，不吞。 */
export async function handleControlInvoke(e: { payload: ControlInvoke }): Promise<void> {
  const { id, tool, args } = e.payload;
  const reply = (ok: boolean, result: unknown, error: unknown) =>
    invoke('mcp_resolve', { id, ok, result: result ?? null, error: error ?? null }).catch(() => undefined);
  if (tool === '__list__') {
    await reply(true, controlToolList(), null);
    return;
  }
  const op = CONTROL_OPS.find((o) => o.name === tool);
  if (op == null) {
    await reply(false, null, { code: 'E_UNKNOWN_CONTROL', message: `未注册的控制类工具：${tool}` });
    return;
  }
  try {
    await reply(true, await op.run(args || {}), null);
  } catch (ex) {
    await reply(false, null, { code: 'E_CONTROL_FAILED', message: ex instanceof Error ? ex.message : String(ex) });
  }
}

/**
 * 挂到回环桥上：GUI 收到 Rust 转来的 `mcp:invoke` 就在这里执行，结果经 `mcp_resolve` 回传。
 * 只应在桌面版（Tauri）挂载；浏览器开发模式没有这个事件源，直接返回空清理函数。
 */
export async function mountMcpBridge(): Promise<() => void> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return () => {};
  return listen<ControlInvoke>('mcp:invoke', (e) => {
    void handleControlInvoke(e);
  });
}
