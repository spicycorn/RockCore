/**
 * 控制类注册表的**逐条可行性**测试（C2 的证据来源）。
 *
 * 验的是什么：每条工具真跑 `run()`，断言它调到了**界面上同一个 store action / lib 函数**、
 * 参数正确、异常会往上抛（由桥回成结构化错误）。
 * 不验的是什么：真机 GUI 端到端（要人把软件打开、外部 agent 真连进来），那一步在用户侧。
 *
 * 结尾把逐条结果写成 `.build/tmp/mcp-control/report.json`，供 `control-report-check.mjs` 判红/判绿。
 */
// 本文件**不写任何文件**：C2 的证据由判据脚本直接解析 vitest 结果生成。
// （原先在这里自己写 report.json 并记 pass:true，等于测试给自己发合格证——那是假证据。）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fn = () => vi.fn(async (..._a: unknown[]) => undefined);

const state: Record<string, unknown> = {};
const mockOf = (name: string): ReturnType<typeof vi.fn> => state[name] as ReturnType<typeof vi.fn>;
function freshState() {
  Object.assign(state, {
    ready: true,
    initError: null,
    activeTab: 'segments',
    projectId: 7,
    boreholeId: 3,
    profileLineId: 11,
    busy: null,
    dataLoading: false,
    fontScale: 1,
    projects: [{ id: 7, name: '测试工点' }],
    boreholes: [{ id: 3, number: 'ZK3' }],
    segments: [{ id: 21, borehole_id: 3, seq: 1 }],
    batches: [],
    runStats: [],
    runStatsCount: 0,
    profileLines: [{ id: 11, name: 'K12 剖面' }],
    profileBoundaries: [{ id: 61, kind: 'line', points: [], note: '' }],
    dbStatus: { dbPath: 'x.db', holes: 1, segments: 1, lastBackupAt: null },
    db: {},
    config: { thresholds: { caveAxisAngleThreshold: 30 } },
    setTab: vi.fn(),
    refreshProjects: fn(),
    selectProject: fn(),
    saveProject: vi.fn(async () => 9),
    refreshBoreholes: fn(),
    selectBorehole: fn(),
    saveBorehole: vi.fn(async () => 5),
    createBoreholeFromTemplate: vi.fn(async () => 6),
    applyTemplateParams: vi.fn(async () => 2),
    refreshBoreholeData: fn(),
    ensureRunStats: fn(),
    splitSegmentAt: vi.fn(async () => true),
    mergeSegmentsAt: vi.fn(async () => true),
    saveSegmentEdits: fn(),
    regradeSegments: vi.fn(async () => ({ auto: 3 })),
    regradeImpact: vi.fn(async () => ({ hole: { auto: 3 } })),
    previewFile: vi.fn(async () => ({
      error: null,
      rows: [],
      segments: [],
      segmentNote: '',
      boreholeNo: null,
      holeParams: {},
      holeParamIssues: [],
      dataQualityNotes: [],
    })),
    commitImport: fn(),
    commitBatch: fn(),
    refreshProfileLines: fn(),
    selectProfileLine: fn(),
    saveProfileLine: vi.fn(async () => 77),
    saveProfileBoundary: vi.fn(async () => 78),
    refreshProfileBoundaries: fn(),
    setFontScale: fn(),
    removeProject: fn(),
    removeBorehole: fn(),
    removeProfileLine: fn(),
    removeProfileBoundary: fn(),
  });
}
freshState();

// 读 Rust 源码原文用 Vite ?raw（本项目没装 @types/node，别用 node:fs）
const MAIN_RS =
  Object.values(
    import.meta.glob('../../../src-tauri/src/main.rs', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>,
  )[0] ?? '';

vi.mock('../../store/app', () => ({ useApp: { getState: () => state } }));
// 注意 mock 的路径是**相对本测试文件**解析的：本文件在 lib/__tests__ 下，
// 所以 db 要写 ../../db（写成 ../db 会指到不存在的 lib/db，mock 不生效、真函数被跑起来）。
vi.mock('../../db/repos', () => ({
  listProjectSegments: vi.fn(async () => [{ id: 31, borehole_id: 3, seq: 1 }]),
  listSegments: vi.fn(async () => [{ id: 41, borehole_id: 3, seq: 1 }]),
  getSetting: vi.fn(async () => ''),
  setSetting: vi.fn(async () => undefined),
  listAttachments: vi.fn(async () => [{ id: 81, file_name: '岩心.jpg', mime: 'image/jpeg', size_bytes: 3 }]),
  getAttachment: vi.fn(async () => ({
    id: 81,
    file_name: '岩心.jpg',
    mime: 'image/jpeg',
    size_bytes: 3,
    data_b64: 'YWJj',
  })),
  addAttachments: vi.fn(async () => undefined),
  deleteAttachment: vi.fn(async () => undefined),
}));
vi.mock('../exports', () => ({
  writeSegmentExport: vi.fn(async () => 1234),
  segmentExportBaseName: vi.fn(() => '分段成果_ZK3'),
}));
vi.mock('../../views/statsRows', () => ({
  EXPORT_HEADERS: ['段号', '顶深(m)'],
  exportRows: vi.fn(() => [['1', '0.00']]),
}));
// 报表导出走 engine/reportExport 与 lib/tauri 写盘：mock 掉写盘，
// 但**保留**「必须调用这两个共用函数」的断言，这样才能证明 MCP 用的是界面同一条路径。
// 写盘与备份相关的既有 IPC 全部替身化；断言仍要求 MCP 走同一批函数与同一套健康门槛
vi.mock('../tauri', () => ({
  writeFileBytes: vi.fn(async () => undefined),
  readFileBytes: vi.fn(async () => new Uint8Array([97, 98, 99]).buffer),
  isTauri: vi.fn(() => true),
  bundledTemplate: vi.fn(async () => new ArrayBuffer(8)),
  listFilesInDir: vi.fn(async () => ({
    files: [
      { path: 'C:/o/rockcore-1.db', name: 'rockcore-1.db', size_bytes: 10 },
      { path: 'C:/o/ZK3-1.jpg', name: 'ZK3-1.jpg', size_bytes: 3 },
    ],
    truncated: false,
  })),
  verifyBackup: vi.fn(async () => ({ table_count: 12, integrity: 'ok' })),
  stageRestore: vi.fn(async () => ({ safetyPath: 'C:/x/rockcore.pre-restore-20261222.db' })),
}));
// 备份两条工具走的是既有 IPC（list_files_in_dir / verify_backup / stage_restore），
// 这里把它们替身化，但断言仍要求 MCP 用的是同一批函数与同一套健康门槛
vi.mock('../backup', () => ({
  backupStamp: vi.fn(() => '20261222-213700'),
  healthBlocker: vi.fn(() => null),
  healthSummary: vi.fn(() => '12 张表 · 完整性 ok'),
}));
// 导入流程宿主（UI 组件链）：ui_navigate 的 import 兼容别名只调它的 startImport。
// mock 路径相对本文件解析：lib/__tests__ 下要到 src/components 得写 ../../
vi.mock('../../components/ImportFlow', () => ({
  startImport: vi.fn(),
}));
// 报表口径装配在 engine/reportModel，工作簿写在 engine/reportExport——两个都要 mock 掉副作用，
// 但断言仍然检查「确实调用了它们」，以此证明 MCP 走的是界面同一条路径而不是另起一套。
vi.mock('../../engine/reportModel', () => ({
  buildReportModel: vi.fn((m: { signMode?: string }) => ({ ...m, rows: [{}, {}] })),
  parseReportHeaderPrefs: vi.fn(() => ({})),
  REPORT_HEADER_PREFS_KEY: 'report.headerPrefs',
  parseReportRowsPerPage: vi.fn((raw: string) => Math.max(5, Number(raw) || 40)),
  REPORT_ROWS_PER_PAGE_KEY: 'report.rowsPerPage',
}));
vi.mock('../../engine/reportExport', () => ({
  buildReportWorkbook: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
// 柱状图导出依赖屏幕上真实渲染的页面节点：这里用假的取页器替身，
// 但断言仍要求 MCP 走 lib/columnChartExport 这两个共用写出函数（与界面同一份）。
vi.mock('../columnChartExport', () => ({
  columnChartPageSource: vi.fn(() => ({
    pages: () => [{}, {}] as never[],
    paper: () => ({ wMm: 297, hMm: 210 }),
    fileName: (ext: string) => `柱状图.${ext}`,
  })),
  writeColumnChartSvg: vi.fn(async () => ({ pages: 2, bytes: 7 })),
  writeColumnChartPng: vi.fn(async () => ({ files: ['柱状图_1.png'], dpi: 300 })),
}));
// 剖面导出同理：假场景替身 + 断言走 lib/sectionExport 的共用写出函数
vi.mock('../sectionExport', () => ({
  sectionScene: vi.fn(() => ({
    svg: () => ({}) as never,
    model: () =>
      ({ holes: [{}], boundaries: [], line: { name: 'K12 剖面' }, datum: { elevationM: 100 }, notes: [] }) as never,
    size: () => ({ w: 1200, h: 600 }),
  })),
  writeSectionDxf: vi.fn(async () => ({ bytes: 10, holes: 1, boundaries: 0 })),
  writeSectionSvg: vi.fn(async () => ({ bytes: 11 })),
  writeSectionPng: vi.fn(async () => ({ bytes: 12, dpi: 300 })),
}));
// 三维导出同理：假场景替身（孔模型 + 当前帧字节），断言走 lib/borehole3dExport 的共用写出函数
vi.mock('../borehole3dExport', () => ({
  borehole3dScene: vi.fn(() => ({
    // 装配口径在视图里，这里只给一个形状正确的假装配结果，验证「MCP 用的就是这个场景槽交出来的东西」
    dxfHoles: () =>
      [
        {
          number: 'ZK3',
          orificeX: 1,
          orificeY: 2,
          orificeElevation: 3,
          azimuth: 90,
          zenith: 90,
          totalDepth: 10,
          segments: [],
        },
      ] as never[],
    pngBytes: () => new Uint8Array([1, 2, 3]),
    fileName: (kind: string) => `三维.${kind}`,
  })),
  writeBorehole3dDxf: vi.fn(async () => ({ bytes: 20, holes: 1 })),
  writeBorehole3dPng: vi.fn(async () => ({ bytes: 21 })),
}));

const invokeMock = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (a: string, b: unknown) => invokeMock(a, b),
}));
type InvokeCb = (e: { payload: unknown }) => void;
let handler: InvokeCb | null = null;
const listenMock = vi.fn(async (_ev: string, h: InvokeCb) => {
  handler = h;
  return () => {};
});
vi.mock('@tauri-apps/api/event', () => ({
  listen: (ev: string, h: InvokeCb) => listenMock(ev, h),
}));

import { CONTROL_OPS, controlToolList, handleControlInvoke, mountMcpBridge } from '../mcpOps';

// 改软件类工具必须走 evolveRuntime 那一份真源（读写、门禁、热更、回滚）；整体替身化后逐条断言被调到
const rtMock = vi.hoisted(() => ({
  env: vi.fn(async () => ({ app_dir: 'C:/RockCore/app', web_dir: 'C:/RockCore/web' })),
  readMeta: vi.fn(async () => null),
  listSource: vi.fn(async () => ['src/App.tsx', 'src/views/StatsView.tsx']),
  readSource: vi.fn(async () => 'const label = "保存";\n'),
  writeSource: vi.fn(async () => undefined),
  sourceDiff: vi.fn(async () => ({ diff: { changed: ['src/App.tsx'] }, changedProtected: [] })),
  guard: vi.fn(async () => ({ report: { ok: true, steps: [{ name: 'tsc', status: 'pass' }] }, env: {} })),
  run: vi.fn(async () => ({ ok: true, code: 0, output: 'built in 1s' })),
  deploy: vi.fn(async () => ({ backupId: 'b1', bytes: 10, pruned: [] })),
  backups: vi.fn(async () => [{ id: 'b1', files: 3, bytes: 10 }]),
  restore: vi.fn(async () => undefined),
  reload: vi.fn(async () => 'reloaded'),
}));
vi.mock('../evolveRuntime', () => ({ getEvolveRuntime: vi.fn(() => rtMock) }));
import { listProjectSegments } from '../../db/repos';
import { addAttachments, deleteAttachment, listAttachments, setSetting } from '../../db/repos';
import { writeSegmentExport } from '../exports';
import { buildReportWorkbook } from '../../engine/reportExport';
import { buildReportModel } from '../../engine/reportModel';
import { listFilesInDir, readFileBytes, stageRestore, verifyBackup, writeFileBytes } from '../tauri';
import { healthBlocker } from '../backup';
import { columnChartPageSource, writeColumnChartPng, writeColumnChartSvg } from '../columnChartExport';
import { sectionScene, writeSectionDxf, writeSectionPng, writeSectionSvg } from '../sectionExport';
import { borehole3dScene, writeBorehole3dDxf, writeBorehole3dPng } from '../borehole3dExport';
import { buildIssueList } from '../../engine/excelImport';

/** 每条工具 → 期望被调用的那个界面同款函数（这才是「不复制业务逻辑」的证据） */
const CASES: Array<{
  name: string;
  args: Record<string, unknown>;
  expect?: string;
  expectLib?:
    | 'listProjectSegments'
    | 'writeSegmentExport'
    | 'buildReportWorkbook'
    | 'writeColumnChartSvg'
    | 'writeColumnChartPng'
    | 'writeSectionDxf'
    | 'writeSectionSvg'
    | 'writeSectionPng'
    | 'writeBorehole3dDxf'
    | 'writeBorehole3dPng'
    | 'setSetting'
    | 'listFilesInDir'
    | 'stageRestore'
    | 'writeFileBytes'
    | 'listAttachments'
    | 'addAttachments'
    | 'deleteAttachment';
  /** 改软件类工具：断言真调到了 evolveRuntime 的那份真源方法 */
  expectRuntime?: string;
}> = [
  { name: 'ui_state', args: {} },
  { name: 'ui_navigate', args: { view: 'stats' }, expect: 'setTab' },
  { name: 'project_refresh', args: {}, expect: 'refreshProjects' },
  { name: 'project_select', args: { projectId: 7 }, expect: 'selectProject' },
  { name: 'project_save', args: { input: { name: '新工点' } }, expect: 'saveProject' },
  { name: 'borehole_refresh', args: {}, expect: 'refreshBoreholes' },
  { name: 'borehole_select', args: { boreholeId: 3 }, expect: 'selectBorehole' },
  { name: 'borehole_save', args: { input: { number: 'ZK9' } }, expect: 'saveBorehole' },
  { name: 'borehole_create_from_template', args: { number: 'ZK9', params: {} }, expect: 'createBoreholeFromTemplate' },
  { name: 'borehole_apply_template_params', args: { boreholeId: 3, params: {} }, expect: 'applyTemplateParams' },
  { name: 'segments_refresh', args: {}, expect: 'refreshBoreholeData' },
  { name: 'run_stats_ensure', args: {}, expect: 'ensureRunStats' },
  { name: 'segment_split', args: { segmentId: 21, depth: 12.5 }, expect: 'splitSegmentAt' },
  { name: 'segment_merge', args: { segmentIds: [21, 22] }, expect: 'mergeSegmentsAt' },
  { name: 'segment_save_edits', args: { writes: [{ id: 21 }] }, expect: 'saveSegmentEdits' },
  { name: 'recompute', args: { scope: 'hole' }, expect: 'regradeSegments' },
  { name: 'recompute_impact', args: {}, expect: 'regradeImpact' },
  { name: 'import_preview', args: { filePath: 'C:/x/a.xlsx' }, expect: 'previewFile' },
  { name: 'import_commit', args: { filePath: 'C:/x/a.xlsx' }, expect: 'commitImport' },
  { name: 'import_batch_commit', args: { items: [{ a: 1 }] }, expect: 'commitBatch' },
  { name: 'section_lines_refresh', args: {}, expect: 'refreshProfileLines' },
  { name: 'section_boundaries_refresh', args: {}, expect: 'refreshProfileBoundaries' },
  { name: 'section_select', args: { lineId: 11 }, expect: 'selectProfileLine' },
  {
    name: 'section_save',
    args: {
      kind: 'line',
      name: 'K13',
      points: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
    },
    expect: 'saveProfileLine',
  },
  {
    name: 'stats_export_excel',
    args: { destPath: 'C:/out/成果表.xlsx', scope: 'project' },
    expectLib: 'writeSegmentExport',
  },
  { name: 'stats_export_csv', args: { destPath: 'C:/out/成果表.csv', scope: 'hole' }, expectLib: 'writeSegmentExport' },
  { name: 'report_export_excel', args: { destPath: 'C:/out/报表.xlsx' }, expectLib: 'buildReportWorkbook' },
  { name: 'column_chart_export_svg', args: { destPath: 'C:/o/柱状图.svg' }, expectLib: 'writeColumnChartSvg' },
  {
    name: 'column_chart_export_png',
    args: { destPath: 'C:/o/柱状图.png', dpi: 200 },
    expectLib: 'writeColumnChartPng',
  },
  { name: 'section_export_dxf', args: { destPath: 'C:/o/剖面.dxf' }, expectLib: 'writeSectionDxf' },
  { name: 'section_export_svg', args: { destPath: 'C:/o/剖面.svg' }, expectLib: 'writeSectionSvg' },
  { name: 'section_export_png', args: { destPath: 'C:/o/剖面.png', dpi: 150 }, expectLib: 'writeSectionPng' },
  { name: 'project_delete', args: { projectId: 7, expectName: '测试工点' }, expect: 'removeProject' },
  { name: 'borehole_delete', args: { boreholeId: 3, expectNumber: 'ZK3' }, expect: 'removeBorehole' },
  { name: 'section_line_delete', args: { lineId: 11, expectName: 'K12 剖面' }, expect: 'removeProfileLine' },
  { name: 'section_boundary_delete', args: { boundaryId: 61, expectKind: 'line' }, expect: 'removeProfileBoundary' },
  { name: 'batch_attach_preview', args: { dir: 'C:/o/照片' }, expectLib: 'listFilesInDir' },
  {
    name: 'batch_import_issues_export',
    args: { files: ['C:/o/a.xlsx', 'C:/o/b.xlsx'], destPath: 'C:/o/体检清单.xlsx' },
    expectLib: 'writeFileBytes',
  },
  { name: 'batch_attach_commit', args: { dir: 'C:/o/照片' }, expectLib: 'addAttachments' },
  { name: 'code_env', args: {}, expectRuntime: 'env' },
  { name: 'source_list', args: {}, expectRuntime: 'listSource' },
  { name: 'source_read', args: { path: 'src/views/StatsView.tsx' }, expectRuntime: 'readSource' },
  { name: 'source_write', args: { path: 'src/App.tsx', content: 'x' }, expectRuntime: 'writeSource' },
  {
    name: 'source_patch',
    args: { path: 'src/App.tsx', oldText: 'const label = "保存";', newText: 'const label = "写入";' },
    expectRuntime: 'writeSource',
  },
  { name: 'source_diff', args: {}, expectRuntime: 'sourceDiff' },
  { name: 'guard_run', args: {}, expectRuntime: 'guard' },
  { name: 'build_frontend', args: {}, expectRuntime: 'run' },
  { name: 'web_apply', args: {}, expectRuntime: 'deploy' },
  { name: 'web_backups', args: {}, expectRuntime: 'backups' },
  { name: 'web_rollback', args: { backupId: 'b1' }, expectRuntime: 'restore' },
  { name: 'source_rollback', args: { path: 'src/App.tsx', stamp: '20261222-231100' }, expectRuntime: 'writeSource' },
  { name: 'attachment_list', args: {}, expectLib: 'listAttachments' },
  { name: 'attachment_read', args: { attachmentId: 81, destPath: 'C:/o/岩心.jpg' }, expectLib: 'writeFileBytes' },
  { name: 'attachment_add', args: { filePath: 'C:/o/编录.pdf' }, expectLib: 'addAttachments' },
  { name: 'attachment_remove', args: { attachmentId: 81, expectFileName: '岩心.jpg' }, expectLib: 'deleteAttachment' },
  { name: 'template_download', args: { destPath: 'C:/o/模板.xlsx' }, expectLib: 'writeFileBytes' },
  {
    name: 'import_issues_export',
    args: { filePath: 'C:/o/a.xlsx', destPath: 'C:/o/问题.json' },
    expectLib: 'writeFileBytes',
  },
  { name: 'backup_list', args: {}, expectLib: 'listFilesInDir' },
  { name: 'backup_restore', args: { srcPath: 'C:/x/rockcore-1.db' }, expectLib: 'stageRestore' },
  { name: 'prefs_update', args: { key: 'reportRowsPerPage', value: 30 }, expectLib: 'setSetting' },
  { name: 'borehole3d_export_dxf', args: { destPath: 'C:/o/三维.dxf' }, expectLib: 'writeBorehole3dDxf' },
  { name: 'borehole3d_export_png', args: { destPath: 'C:/o/三维.png' }, expectLib: 'writeBorehole3dPng' },
  { name: 'settings_font_scale', args: { ratio: 1.15 }, expect: 'setFontScale' },
];

afterEach(() => {
  freshState();
  invokeMock.mockClear();
});

describe('控制类注册表逐条可行性', () => {
  it('声明的工具数与注册表一致，且每条都有七项字段', () => {
    expect(CONTROL_OPS.length).toBe(CASES.length);
    for (const op of CONTROL_OPS) {
      expect(op.name).toBeTruthy();
      expect(op.description.length).toBeGreaterThan(20);
      expect(['read', 'data', 'code']).toContain(op.requiredMode);
      const schema = op.inputSchema as { type?: string; properties?: object };
      expect(schema.type).toBe('object');
      expect(schema.properties).toBeTruthy();
    }
    expect(controlToolList().length).toBe(CONTROL_OPS.length);
  });

  for (const c of CASES) {
    it(`${c.name}：真跑 run() 并走到界面同款函数`, async () => {
      const op = CONTROL_OPS.find((o) => o.name === c.name);
      expect(op, `注册表里找不到 ${c.name}`).toBeTruthy();
      const res = await op!.run(c.args);
      expect(res).toBeTruthy();
      if (c.expect) {
        const f = state[c.expect] as ReturnType<typeof vi.fn>;
        expect(typeof f, `${c.name} 应该调用 store 的 ${c.expect}，但该字段不存在`).toBe('function');
        expect(f).toHaveBeenCalled();
      }
      if (c.expectLib === 'writeSegmentExport') {
        expect(writeSegmentExport).toHaveBeenCalled();
      }
      if (c.expectLib === 'buildReportWorkbook') {
        expect(buildReportModel).toHaveBeenCalled();
        expect(buildReportWorkbook).toHaveBeenCalled();
        expect(writeFileBytes).toHaveBeenCalled();
      }
      if (c.expectLib === 'writeColumnChartSvg') expect(writeColumnChartSvg).toHaveBeenCalled();
      if (c.expectLib === 'writeColumnChartPng') expect(writeColumnChartPng).toHaveBeenCalled();
      if (c.expectLib === 'writeSectionDxf') expect(writeSectionDxf).toHaveBeenCalled();
      if (c.expectLib === 'writeSectionSvg') expect(writeSectionSvg).toHaveBeenCalled();
      if (c.expectLib === 'writeSectionPng') expect(writeSectionPng).toHaveBeenCalled();
      if (c.expectLib === 'writeBorehole3dDxf') expect(writeBorehole3dDxf).toHaveBeenCalled();
      if (c.expectLib === 'writeBorehole3dPng') expect(writeBorehole3dPng).toHaveBeenCalled();
      if (c.expectLib === 'setSetting') expect(setSetting).toHaveBeenCalled();
      if (c.expectLib === 'listFilesInDir') expect(listFilesInDir).toHaveBeenCalled();
      if (c.expectLib === 'stageRestore') expect(stageRestore).toHaveBeenCalled();
      if (c.expectLib === 'writeFileBytes') expect(writeFileBytes).toHaveBeenCalled();
      if (c.expectLib === 'listAttachments') expect(listAttachments).toHaveBeenCalled();
      if (c.expectLib === 'addAttachments') expect(addAttachments).toHaveBeenCalled();
      if (c.expectLib === 'deleteAttachment') expect(deleteAttachment).toHaveBeenCalled();
      if (c.expectRuntime) {
        expect((rtMock as unknown as Record<string, ReturnType<typeof vi.fn>>)[c.expectRuntime]).toHaveBeenCalled();
      }
      if (c.name === 'stats_export_excel') expect(listProjectSegments).toHaveBeenCalled();
    });
  }

  it('项目范围导出会走 listProjectSegments，孔范围走当前段', async () => {
    vi.mocked(writeSegmentExport).mockClear();
    vi.mocked(listProjectSegments).mockClear();
    const csv = CONTROL_OPS.find((o) => o.name === 'stats_export_csv')!;
    await csv.run({ destPath: 'C:/o/a.csv', scope: 'hole' });
    expect(listProjectSegments).not.toHaveBeenCalled();
    await csv.run({ destPath: 'C:/o/b.csv', scope: 'project' });
    expect(listProjectSegments).toHaveBeenCalledTimes(1);
  });

  it('section_save 回传刚保存的 id；没存进库不许报成功（重测 R-03/R-04）', async () => {
    const op = CONTROL_OPS.find((o) => o.name === 'section_save')!;
    const bk = (op.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties.boundaryKind;
    expect(bk.enum).toEqual(['polyline', 'polygon']); // 与 DB CHECK 同源，非法值到不了 run()
    const pts = [
      { x: 0, y: 1 },
      { x: 5, y: 2 },
    ];
    expect(await op.run({ kind: 'line', name: 'K1', points: pts })).toEqual({ kind: 'line', profileLineId: 77 });
    expect(await op.run({ kind: 'boundary', boundaryKind: 'polygon', points: pts })).toEqual({
      kind: 'boundary',
      profileBoundaryId: 78,
    });
    state.saveProfileLine = vi.fn(async () => null);
    await expect(op.run({ kind: 'line', name: 'K2', points: pts })).rejects.toThrow(/没存进去/);
  });

  it('ui_navigate import＝打开导入流程而不是页签（重测 Q1=A 兼容别名）', async () => {
    const { startImport } = await import('../../components/ImportFlow');
    const nav = CONTROL_OPS.find((o) => o.name === 'ui_navigate')!;
    const res = (await nav.run({ view: 'import' })) as { opened: string };
    expect(res.opened).toBe('import-flow');
    expect(vi.mocked(startImport)).toHaveBeenCalledTimes(1);
    expect(mockOf('setTab')).not.toHaveBeenCalled(); // 它不是切页签
  });

  it('backup_list：默认目录不存在→空列表；权限错误与显式目录照报（重测 R-06）', async () => {
    const op = CONTROL_OPS.find((o) => o.name === 'backup_list')!;
    vi.mocked(listFilesInDir).mockRejectedValueOnce(new Error('目录不存在: C:/data/mcp-backups'));
    expect(await op.run({})).toMatchObject({ count: 0, files: [] });
    vi.mocked(listFilesInDir).mockRejectedValueOnce(new Error('目录不可读（权限不足？）: C:/data/mcp-backups'));
    await expect(op.run({})).rejects.toThrow(/不可读/);
    vi.mocked(listFilesInDir).mockRejectedValueOnce(new Error('目录不存在: C:/别的目录'));
    await expect(op.run({ dir: 'C:/别的目录' })).rejects.toThrow(/不存在/); // 显式路径静默空会误导
  });

  it('Rust list_files_in_dir 报错分类文本锁（前端 R-06 映射与它同源）', () => {
    for (const phrase of ['目录不存在', '目录不可读', '这不是一个目录']) {
      expect(MAIN_RS, `Rust 报错文案漂移，前端映射会落空：缺「${phrase}」`).toContain(phrase);
    }
    expect(MAIN_RS).toContain('if level == 0'); // 根目录不可读必须硬报错，不能静默枚举成空
  });

  it('路径后缀写错必须抛错（不能默默写出错文件）', async () => {
    const op = CONTROL_OPS.find((o) => o.name === 'stats_export_excel')!;
    await expect(op.run({ destPath: 'C:/o/a.csv', scope: 'hole' })).rejects.toThrow(/\.xlsx/);
  });
});

describe('回环桥事件回路', () => {
  // mountMcpBridge 在非 Tauri 环境下应当**直接不装监听**（浏览器开发模式不该有桥），
  // 所以这里要模拟出桌面版环境，否则测的是它跳过挂载的分支。
  beforeEach(() => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  });
  afterEach(() => {
    handler = null;
    vi.unstubAllGlobals();
  });

  it('挂载后能处理 __list__ / 已知工具 / 未知工具，并都回 mcp_resolve', async () => {
    await mountMcpBridge();
    expect(handler).toBeTruthy(); // 桌面版必须真的装上监听

    await handleControlInvoke({ payload: { id: 1, tool: '__list__', args: {} } });
    expect(invokeMock).toHaveBeenCalledWith(
      'mcp_resolve',
      expect.objectContaining({ id: 1, ok: true, result: expect.any(Array) }),
    );

    invokeMock.mockClear();
    await handleControlInvoke({ payload: { id: 2, tool: 'ui_navigate', args: { view: 'report' } } });
    expect(mockOf('setTab')).toHaveBeenCalledWith('report');
    expect(invokeMock).toHaveBeenCalledWith('mcp_resolve', expect.objectContaining({ id: 2, ok: true }));

    invokeMock.mockClear();
    await handleControlInvoke({ payload: { id: 3, tool: 'no_such_tool', args: {} } });
    const calls = invokeMock.mock.calls as unknown as Array<[string, unknown]>;
    const call = calls.find((x) => x[0] === 'mcp_resolve');
    expect(call?.[1]).toEqual(expect.objectContaining({ id: 3, ok: false }));
    expect(JSON.stringify(call?.[1])).toContain('E_UNKNOWN_CONTROL');
  });

  it('store 抛错时回 E_CONTROL_FAILED，不吞异常', async () => {
    state.refreshProjects = vi.fn(async () => {
      throw new Error('库被占用');
    });
    await mountMcpBridge();
    await handleControlInvoke({ payload: { id: 4, tool: 'project_refresh', args: {} } });
    const calls = invokeMock.mock.calls as unknown as Array<[string, unknown]>;
    const call = calls.find((x) => x[0] === 'mcp_resolve');
    expect(JSON.stringify(call?.[1])).toContain('E_CONTROL_FAILED');
    expect(JSON.stringify(call?.[1])).toContain('库被占用');
  });
});

describe('工具表名字全局唯一', () => {
  // 重名条目会让严格的 MCP 客户端整表拒收——一个坏名字让全部工具消失。
  // 唯一性由 CI 守着：Rust 表内、桥表内、两表交集三个维度都不许有重名。
  // 本项目不开 @types/node，读源码走 Vite 的 ?raw glob（../../../ 到 app/ 再进 src-tauri）
  const rustSrc =
    Object.values(
      import.meta.glob('../../../src-tauri/src/mcp.rs', { query: '?raw', import: 'default', eager: true }) as Record<
        string,
        string
      >,
    )[0] ?? '';
  const rustNames = [...rustSrc.matchAll(/\bs\("([a-z0-9_]+)"/g)].map((m) => m[1]);
  const bridgeNames = CONTROL_OPS.map((o) => o.name);

  it('抽取器没空转：两表都拿到有规模的名单', () => {
    expect(rustNames.length).toBeGreaterThanOrEqual(10);
    expect(bridgeNames.length).toBeGreaterThanOrEqual(50);
  });
  it('Rust 表内名字唯一', () => {
    expect(new Set(rustNames).size).toBe(rustNames.length);
  });
  it('桥注册表内名字唯一', () => {
    expect(new Set(bridgeNames).size).toBe(bridgeNames.length);
  });
  it('两表交集必须为空（撞名=客户端整表拒收）', () => {
    const clash = rustNames.filter((n) => bridgeNames.includes(n));
    expect(clash, `Rust 与桥层撞名：${clash.join(',')} ——删 Rust 侧的占位，桥层是实现方`).toEqual([]);
  });
});

/**
 * 用例标题里必须带上工具名（C2 判据靠标题把"哪条工具被真跑过"对上注册表名单）。
 * 这条自检保证以后新增工具忘了写用例时，判据能直接发现对不上。
 */
it('每条注册表工具都有一条以它名字命名的可行性用例', () => {
  for (const op of CONTROL_OPS) {
    expect(
      CASES.some((c) => c.name === op.name),
      `工具 ${op.name} 没有可行性用例`,
    ).toBe(true);
  }
  for (const c of CASES) {
    expect(
      CONTROL_OPS.some((o) => o.name === c.name),
      `用例 ${c.name} 在注册表里不存在`,
    ).toBe(true);
  }
});
it('柱状图没在界面上渲染时，导出必须报明确错误（不能写个空文件冒充成功）', async () => {
  // 每次调用只消耗一个 Once，两个工具各调一次 → 必须给两次都铺上 null
  vi.mocked(columnChartPageSource).mockReturnValueOnce(null).mockReturnValueOnce(null);
  const svg = CONTROL_OPS.find((o) => o.name === 'column_chart_export_svg')!;
  const png = CONTROL_OPS.find((o) => o.name === 'column_chart_export_png')!;
  // 断言用「调用次数前后不变」，不是先 clear 再断言没调用（那种写法永远为真，等于没断言）
  const beforeSvg = vi.mocked(writeColumnChartSvg).mock.calls.length;
  const beforePng = vi.mocked(writeColumnChartPng).mock.calls.length;
  await expect(svg.run({ destPath: 'C:/o/a.svg' })).rejects.toThrow(/柱状图/);
  await expect(png.run({ destPath: 'C:/o/a.png' })).rejects.toThrow(/柱状图/);
  expect(vi.mocked(writeColumnChartSvg).mock.calls.length).toBe(beforeSvg);
  expect(vi.mocked(writeColumnChartPng).mock.calls.length).toBe(beforePng);
});
it('剖面没在界面上显示时，三个导出都必须抛错且不写文件', async () => {
  const dxf = CONTROL_OPS.find((o) => o.name === 'section_export_dxf')!;
  const svg = CONTROL_OPS.find((o) => o.name === 'section_export_svg')!;
  const png = CONTROL_OPS.find((o) => o.name === 'section_export_png')!;
  const before = {
    dxf: vi.mocked(writeSectionDxf).mock.calls.length,
    svg: vi.mocked(writeSectionSvg).mock.calls.length,
    png: vi.mocked(writeSectionPng).mock.calls.length,
  };
  vi.mocked(sectionScene).mockReturnValueOnce(null).mockReturnValueOnce(null).mockReturnValueOnce(null);
  await expect(dxf.run({ destPath: 'C:/o/a.dxf' })).rejects.toThrow(/剖面/);
  await expect(svg.run({ destPath: 'C:/o/a.svg' })).rejects.toThrow(/剖面/);
  await expect(png.run({ destPath: 'C:/o/a.png' })).rejects.toThrow(/剖面/);
  expect(vi.mocked(writeSectionDxf).mock.calls.length).toBe(before.dxf);
  expect(vi.mocked(writeSectionSvg).mock.calls.length).toBe(before.svg);
  expect(vi.mocked(writeSectionPng).mock.calls.length).toBe(before.png);
});

it('ui_navigate 传不认识的视图名必须抛错（否则 setTab 安静不切，后面导出会拿错视图）', async () => {
  const nav = CONTROL_OPS.find((o) => o.name === 'ui_navigate')!;
  mockOf('setTab').mockClear();
  await expect(nav.run({ view: 'no_such_view' })).rejects.toThrow(/未知视图/);
  expect(mockOf('setTab')).not.toHaveBeenCalled();
  await nav.run({ view: 'column' });
  expect(mockOf('setTab')).toHaveBeenCalledWith('column');
});

it('三维没在界面上显示时，两条导出都必须抛错且不写文件', async () => {
  const dxf = CONTROL_OPS.find((o) => o.name === 'borehole3d_export_dxf')!;
  const png = CONTROL_OPS.find((o) => o.name === 'borehole3d_export_png')!;
  const beforeDxf = vi.mocked(writeBorehole3dDxf).mock.calls.length;
  const beforePng = vi.mocked(writeBorehole3dPng).mock.calls.length;
  vi.mocked(borehole3dScene).mockReturnValueOnce(null).mockReturnValueOnce(null);
  await expect(dxf.run({ destPath: 'C:/o/a.dxf' })).rejects.toThrow(/三维/);
  await expect(png.run({ destPath: 'C:/o/a.png' })).rejects.toThrow(/三维/);
  expect(vi.mocked(writeBorehole3dDxf).mock.calls.length).toBe(beforeDxf);
  expect(vi.mocked(writeBorehole3dPng).mock.calls.length).toBe(beforePng);
});
it('判定口径类的键必须被拒绝（prefs_update 只认界面偏好白名单，不是配置后门）', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'prefs_update')!;
  const before = vi.mocked(setSetting).mock.calls.length;
  for (const bad of ['threshold.rqd', 'classificationTable', 'f02Rules', 'config', 'applyConfig']) {
    await expect(op.run({ key: bad, value: '1' })).rejects.toThrow(/E_READONLY_SETTING/);
  }
  expect(vi.mocked(setSetting).mock.calls.length).toBe(before);
});
it('备份文件不合格时 backup_restore 必须拒绝，且不排队恢复', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'backup_restore')!;
  const before = vi.mocked(stageRestore).mock.calls.length;
  const beforeVerify = vi.mocked(verifyBackup).mock.calls.length;
  vi.mocked(healthBlocker).mockReturnValueOnce('完整性检查不通过');
  await expect(op.run({ srcPath: 'C:/x/bad.db' })).rejects.toThrow(/不能用于恢复/);
  expect(vi.mocked(stageRestore).mock.calls.length).toBe(before);
  expect(vi.mocked(verifyBackup).mock.calls.length).toBe(beforeVerify + 1);
  await expect(op.run({ srcPath: 'C:/x/bad.txt' })).rejects.toThrow(/\.db/);
});
it('删除类必须做名称二次核对：对不上就中止，且删除函数一次都没被调用', async () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['project_delete', { projectId: 7, expectName: '别的项目' }, 'removeProject'],
    ['borehole_delete', { boreholeId: 3, expectNumber: 'ZK99' }, 'removeBorehole'],
    ['section_line_delete', { lineId: 11, expectName: '画错的剖面' }, 'removeProfileLine'],
    ['section_boundary_delete', { boundaryId: 61, expectKind: 'polygon' }, 'removeProfileBoundary'],
  ];
  for (const [name, args, key] of cases) {
    const op = CONTROL_OPS.find((o) => o.name === name)!;
    const f = state[key] as ReturnType<typeof vi.fn>;
    const before = f.mock.calls.length;
    await expect(op.run(args)).rejects.toThrow(/核对不一致/);
    expect(f.mock.calls.length).toBe(before);
  }
  // id 根本不存在时也不能闷头删，要提示先刷新
  const op = CONTROL_OPS.find((o) => o.name === 'project_delete')!;
  await expect(op.run({ projectId: 999, expectName: '测试工点' })).rejects.toThrow(/找不到项目/);
});
it('template_download 后缀写错必须抛错，且不落盘', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'template_download')!;
  const before = vi.mocked(writeFileBytes).mock.calls.length;
  await expect(op.run({ destPath: 'C:/o/模板.csv' })).rejects.toThrow(/\.xlsx/);
  expect(vi.mocked(writeFileBytes).mock.calls.length).toBe(before);
});
it('attachment_remove 文件名对不上必须中止；空文件不许入库', async () => {
  const rm = CONTROL_OPS.find((o) => o.name === 'attachment_remove')!;
  const before = vi.mocked(deleteAttachment).mock.calls.length;
  await expect(rm.run({ attachmentId: 81, expectFileName: '别的照片.jpg' })).rejects.toThrow(/核对不一致/);
  expect(vi.mocked(deleteAttachment).mock.calls.length).toBe(before);

  const add = CONTROL_OPS.find((o) => o.name === 'attachment_add')!;
  const beforeAdd = vi.mocked(addAttachments).mock.calls.length;
  vi.mocked(readFileBytes).mockResolvedValueOnce(new ArrayBuffer(0));
  await expect(add.run({ filePath: 'C:/o/空.pdf' })).rejects.toThrow(/空/);
  expect(vi.mocked(addAttachments).mock.calls.length).toBe(beforeAdd);
});

it('判定口径与门禁文件必须被拒：source_write / source_patch 一次都不许写它', async () => {
  const write = CONTROL_OPS.find((o) => o.name === 'source_write')!;
  const patch = CONTROL_OPS.find((o) => o.name === 'source_patch')!;
  const before = rtMock.writeSource.mock.calls.length;
  for (const rel of [
    'src/engine/integrity.ts',
    'src/engine/classify.ts',
    'src/engine/f02Rules.ts',
    'src/engine/classificationTable.ts',
    'package.json',
    'src-tauri/tauri.conf.json',
  ]) {
    await expect(write.run({ path: rel, content: 'x' })).rejects.toThrow(/E_PROTECTED/);
    await expect(patch.run({ path: rel, oldText: 'a', newText: 'b' })).rejects.toThrow(/E_PROTECTED/);
  }
  expect(rtMock.writeSource.mock.calls.length).toBe(before);
  // 越界路径也不许通过
  await expect(write.run({ path: '../../etc/passwd', content: 'x' })).rejects.toThrow(/E_PARAM/);
  expect(rtMock.writeSource.mock.calls.length).toBe(before);
});

it('source_patch 的 oldText 找不到或有歧义时必须报错且不写文件', async () => {
  const patch = CONTROL_OPS.find((o) => o.name === 'source_patch')!;
  const before = rtMock.writeSource.mock.calls.length;
  await expect(patch.run({ path: 'src/App.tsx', oldText: '这段文字不存在', newText: 'y' })).rejects.toThrow(
    /E_PATCH_MISS/,
  );
  rtMock.readSource.mockResolvedValueOnce('dup\ndup\n');
  await expect(patch.run({ path: 'src/App.tsx', oldText: 'dup', newText: 'y' })).rejects.toThrow(/E_PATCH_AMBIGUOUS/);
  expect(rtMock.writeSource.mock.calls.length).toBe(before);
});

it('source_read 是读不是写：能看不能改的文件（package.json）必须读得到（PLAN-my278l3l S1）', async () => {
  const read = CONTROL_OPS.find((o) => o.name === 'source_read')!;
  rtMock.readSource.mockResolvedValueOnce('{"name":"rockcore","version":"0.0.1"}\n');
  const r = (await read.run({ path: 'package.json' })) as { path: string; content: string };
  expect(r.path).toBe('package.json');
  expect(r.content).toContain('"rockcore"');
});

it('source_read 的只读校验不是敞口：.. 穿越仍必须 E_PARAM 拒掉（PLAN-my278l3l S1 反例）', async () => {
  const read = CONTROL_OPS.find((o) => o.name === 'source_read')!;
  const before = rtMock.readSource.mock.calls.length;
  await expect(read.run({ path: '../../etc/passwd' })).rejects.toThrow(/E_PARAM/);
  await expect(read.run({ path: 'src/../..x' })).rejects.toThrow(/E_PARAM/);
  expect(rtMock.readSource.mock.calls.length).toBe(before);
});

it('web_apply 重载失败必须自动回滚到刚才那份备份', async () => {
  const apply = CONTROL_OPS.find((o) => o.name === 'web_apply')!;
  // 前置（D-8 批准补的两行）：换前端现在必须先过门禁与构建，否则走不到 deploy。
  // 下面断言的契约——"重载失败必须自动回滚到刚才那份备份"——没有任何改变。
  rtMock.guard.mockResolvedValueOnce({ report: { ok: true, steps: [] }, env: {} } as never);
  await CONTROL_OPS.find((o) => o.name === 'guard_run')!.run({});
  rtMock.run.mockResolvedValueOnce({ ok: true, code: 0, output: 'built' } as never);
  await CONTROL_OPS.find((o) => o.name === 'build_frontend')!.run({});
  const beforeRestore = rtMock.restore.mock.calls.length;
  rtMock.reload.mockRejectedValueOnce(new Error('WebView 重载失败'));
  await expect(apply.run({})).rejects.toThrow(/已自动回滚到备份 b1/);
  expect(rtMock.restore.mock.calls.length).toBe(beforeRestore + 1);
  expect((rtMock.restore.mock.calls[beforeRestore] as unknown[])[0]).toBe('b1');
});

it('门禁为红时不许换前端：web_apply 必须报 E_GUARD_NOT_GREEN，且一次 deploy 都不许发生', async () => {
  const apply = CONTROL_OPS.find((o) => o.name === 'web_apply')!;
  const guard = CONTROL_OPS.find((o) => o.name === 'guard_run')!;
  const build = CONTROL_OPS.find((o) => o.name === 'build_frontend')!;
  const beforeDeploy = rtMock.deploy.mock.calls.length;
  // 门禁红 → 即便后面构建成功，也不允许换前端（坏 dist 上线只能靠重装解决）
  rtMock.guard.mockResolvedValueOnce({ report: { ok: false, steps: [] }, env: {} } as never);
  await guard.run({});
  rtMock.run.mockResolvedValueOnce({ ok: true, code: 0, output: 'built' } as never);
  await build.run({});
  await expect(apply.run({})).rejects.toThrow(/E_GUARD_NOT_GREEN/);
  expect(rtMock.deploy.mock.calls.length).toBe(beforeDeploy);
});

it('构建失败时 web_apply 必须不可用；源码一改，之前的门禁结论立刻作废', async () => {
  const apply = CONTROL_OPS.find((o) => o.name === 'web_apply')!;
  const guard = CONTROL_OPS.find((o) => o.name === 'guard_run')!;
  const build = CONTROL_OPS.find((o) => o.name === 'build_frontend')!;
  const write = CONTROL_OPS.find((o) => o.name === 'source_write')!;
  const beforeDeploy = rtMock.deploy.mock.calls.length;
  // 1) 构建红 → 拒
  rtMock.guard.mockResolvedValueOnce({ report: { ok: true, steps: [] }, env: {} } as never);
  await guard.run({});
  rtMock.run.mockResolvedValueOnce({ ok: false, code: 2, output: 'vite build failed' } as never);
  await build.run({});
  await expect(apply.run({})).rejects.toThrow(/E_GUARD_NOT_GREEN/);
  // 2) 重新走绿一次，确认可用（证明上一条是"因为红才拒"，不是永远拒）
  rtMock.guard.mockResolvedValueOnce({ report: { ok: true, steps: [] }, env: {} } as never);
  await guard.run({});
  rtMock.run.mockResolvedValueOnce({ ok: true, code: 0, output: 'built' } as never);
  await build.run({});
  await apply.run({});
  expect(rtMock.deploy.mock.calls.length).toBe(beforeDeploy + 1);
  // 3) 改一次源码 → 之前的绿作废，必须重新过门禁才能再换
  await write.run({ path: 'src/views/StatsView.tsx', content: 'export const x = 1;\n' });
  await expect(apply.run({})).rejects.toThrow(/E_GUARD_NOT_GREEN/);
  expect(rtMock.deploy.mock.calls.length).toBe(beforeDeploy + 1);
});

it('改软件类工具全部要求 code 档（不存在低档就能改源码的空门）', () => {
  const codeTools = CONTROL_OPS.filter((o) =>
    [
      'source_list',
      'source_read',
      'source_write',
      'source_patch',
      'source_rollback',
      'source_diff',
      'guard_run',
      'build_frontend',
      'web_apply',
      'web_backups',
      'web_rollback',
      'code_env',
    ].includes(o.name),
  );
  expect(codeTools).toHaveLength(12);
  for (const t of codeTools) expect(t.requiredMode).toBe('code');
});

it('batch_import_issues_export 没有问题行时不产出空清单文件；没有文件时直接拒', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'batch_import_issues_export')!;
  const before = vi.mocked(writeFileBytes).mock.calls.length;
  vi.mocked(buildIssueList).mockReturnValueOnce([]);
  await expect(op.run({ files: ['C:/o/干净.xlsx'], destPath: 'C:/o/空.xlsx' })).rejects.toThrow(/没有可导出的问题行/);
  await expect(op.run({ files: [], destPath: 'C:/o/x.xlsx' })).rejects.toThrow(/files 不能为空/);
  await expect(op.run({ files: ['C:/o/a.xlsx'], destPath: 'C:/o/x.csv' })).rejects.toThrow(/\.xlsx/);
  expect(vi.mocked(writeFileBytes).mock.calls.length).toBe(before);
});
// 批量挂接必须走界面同款真源：匹配器与读取校验都替身化，断言 MCP 调的就是它们
vi.mock('../../engine/attachmentMatch', () => ({
  matchHoleByFileName: vi.fn(
    (fileName: string, numbers: string[]) => numbers.find((n) => fileName.includes(n)) ?? null,
  ),
}));
// 问题清单必须由引擎那两个真源产出（与界面「导出问题清单」同一函数），替身化后断言 MCP 调的就是它们
vi.mock('../../engine/excelImport', () => ({
  buildIssueList: vi.fn(() => [{ row: 3, level: 'error', text: '深度重叠' }]),
  buildIssueWorkbook: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock('../attachments', () => ({
  ATTACH_WRITE_BATCH: 5,
  // 真源同款判定口径的替身：图片/pdf 收，其余不收
  attachmentMime: (name: string) => (/\.(jpe?g|png|gif|webp|bmp|pdf)$/i.test(name) ? 'image/jpeg' : null),
  readAttachment: vi.fn(async () => ({
    ok: true as const,
    item: { fileName: 'ZK3-1.jpg', mime: 'image/jpeg', sizeBytes: 3, dataB64: 'YWJj' },
  })),
}));
it('batch_attach_commit 对不上孔号的文件一律跳过，绝不猜孔挂接', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'batch_attach_commit')!;
  const before = vi.mocked(addAttachments).mock.calls.length;
  vi.mocked(listFilesInDir).mockResolvedValueOnce({
    files: [{ path: 'C:/o/无孔号的照片.jpg', name: '无孔号的照片.jpg', size_bytes: 3 }],
    truncated: false,
  } as never);
  const res = (await op.run({ dir: 'C:/o/照片' })) as { attached: number; skippedUnmatched: number };
  expect(res.attached).toBe(0);
  expect(res.skippedUnmatched).toBe(1);
  expect(vi.mocked(addAttachments).mock.calls.length).toBe(before);
});

describe('批量挂接快照一致性（重测 R-08 回归锁）', () => {
  const twoFiles = {
    files: [
      { path: 'C:/o/ZK3-1.jpg', name: 'ZK3-1.jpg', size: 3, mtime_ms: 1700000000000 },
      { path: 'C:/o/ZK3-2.jpg', name: 'ZK3-2.jpg', size: 4, mtime_ms: 1700000000001 },
    ],
    truncated: false,
  };

  it('preview 给 willAttach/unsupportedType 计数与 snapshotDigest', async () => {
    const op = CONTROL_OPS.find((o) => o.name === 'batch_attach_preview')!;
    vi.mocked(listFilesInDir).mockResolvedValueOnce({
      files: [...twoFiles.files, { path: 'C:/o/ZK3-说明.txt', name: 'ZK3-说明.txt', size: 9, mtime_ms: 1 }],
      truncated: false,
    } as never);
    const res = (await op.run({ dir: 'C:/o/照片' })) as Record<string, unknown>;
    expect(res.matched).toBe(3);
    expect(res.willAttach).toBe(2);
    expect(res.unsupportedType).toBe(1);
    expect(res.overSizeLimit).toBe(0);
    expect(String(res.snapshotDigest)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('commit：digest 不一致拒绝；一致放行；不带只给 warning', async () => {
    const preview = CONTROL_OPS.find((o) => o.name === 'batch_attach_preview')!;
    const commit = CONTROL_OPS.find((o) => o.name === 'batch_attach_commit')!;
    vi.mocked(listFilesInDir).mockResolvedValueOnce(twoFiles as never);
    const pv = (await preview.run({ dir: 'C:/o/照片' })) as { snapshotDigest: string };
    // 预览后多了一张图：必须整批拒绝，而不是把新文件混挂或漏挂
    vi.mocked(listFilesInDir).mockResolvedValueOnce({
      files: [...twoFiles.files, { path: 'C:/o/ZK3-3.jpg', name: 'C:/o/ZK3-3.jpg', size: 5, mtime_ms: 2 }],
      truncated: false,
    } as never);
    await expect(commit.run({ dir: 'C:/o/照片', snapshotDigest: pv.snapshotDigest })).rejects.toThrow(
      /预览之后目录有变化/,
    );
    vi.mocked(listFilesInDir).mockResolvedValueOnce(twoFiles as never);
    expect(
      ((await commit.run({ dir: 'C:/o/照片', snapshotDigest: pv.snapshotDigest })) as { attached: number }).attached,
    ).toBe(2);
    vi.mocked(listFilesInDir).mockResolvedValueOnce(twoFiles as never);
    expect(((await commit.run({ dir: 'C:/o/照片' })) as { warning?: string }).warning).toMatch(/snapshotDigest/);
  });
});

describe('写工具入参归一（测评 P1-03/P1-06 回归锁）', () => {
  it('borehole_save：顶角自动换算倾角；直传倾角原样；双传与拼错字段明确报错', async () => {
    const { normalizeBoreholeInput } = await import('../mcpOps');
    const viaZen = normalizeBoreholeInput({ number: 'DXK01', zenith_angle: 47.7 });
    expect(viaZen.inclination_angle).toBeCloseTo(42.3, 1);
    const viaInc = normalizeBoreholeInput({ number: 'DXK01', inclination_angle: 42.3 });
    expect(viaInc.inclination_angle).toBeCloseTo(42.3, 1);
    expect(() => normalizeBoreholeInput({ number: 'A', zenith_angle: 47.7, inclination_angle: 42.3 })).toThrow(
      /二选一/,
    );
    expect(() => normalizeBoreholeInput({ number: 'A', zenith_angel: 47.7 })).toThrow(/不认识字段/);
    expect(() => normalizeBoreholeInput({ zenith_angle: 10 })).toThrow(/number/);
    expect(() => normalizeBoreholeInput({ number: 'A', inclination_angle: 'abc' })).toThrow(/必须是数字/);
  });

  it('project_save：只传 name 可建（其余补默认）；空名与未知字段明确报错', async () => {
    const { normalizeProjectInput } = await import('../mcpOps');
    const p = normalizeProjectInput({ name: '  测试项目  ' });
    expect(p.name).toBe('测试项目');
    expect(p.project_number).toBe('');
    expect(p.cave_axis_azimuth).toBeNull();
    expect(() => normalizeProjectInput({ name: '   ' })).toThrow(/name/);
    expect(() => normalizeProjectInput({ name: 'A', locaion: 'x' })).toThrow(/不认识字段/);
  });

  it('import_preview 摘要（P2-02）：阻断全文在、full 保原样、体积显著更小', async () => {
    const { summarizeImportPreview } = await import('../mcpOps');
    const rows = Array.from({ length: 105 }, (_, i) => ({
      runNo: i + 1,
      depthStart: i * 3,
      depthEnd: i * 3 + 3,
      status: i === 0 ? 'blocked' : i < 8 ? 'warning' : 'ok',
      messages: ['m'.repeat(40)],
      pieces: Array.from({ length: 8 }, () => 30),
    }));
    const segments = Array.from({ length: 11 }, (_, i) => ({
      no: i + 1,
      depthStart: i * 28,
      depthEnd: i * 28 + 28,
      thicknessM: 28,
      runCount: 9,
      totalPieces: 60,
      spacingCm: 46,
      rqd: 74,
      minRqd: 55,
      minSpacingCm: 20,
      level: 2,
      rockType: 1,
      structureType: 2,
      hardness: 1,
    }));
    const pv = {
      error: null,
      rows,
      segments,
      segmentNote: 'x',
      boreholeNo: 'DXK01',
      holeParams: {},
      holeParamIssues: [],
      dataQualityNotes: ['n'],
    };
    const fullSize = JSON.stringify({ detail: 'full', ...pv }).length;
    const sum = summarizeImportPreview(pv, undefined);
    if (sum.detail !== 'summary') throw new Error('detail 省略时必须回摘要形态');
    const sumSize = JSON.stringify(sum).length;
    expect(sum.counts).toEqual({ rows: 105, blocked: 1, warning: 7, ok: 97, segments: 11 });
    expect(sum.blockedRows[0].messages).toBeTruthy(); // 阻断行必须全文在
    expect(sum.segments).toHaveLength(11); // 分段决策表不缩水
    expect(sum.segments[0].integrity).toBeTruthy(); // 中文标签替代裸数字
    expect(sumSize * 5).toBeLessThan(fullSize); // 至少省 80%
    const full = summarizeImportPreview(pv, 'full');
    if (full.detail !== 'full') throw new Error("detail='full' 必须回全量形态");
    expect(full.rows).toHaveLength(105); // full 保原样（老流程不破坏）
  });

  it('写工具 schema 不许是自由 object：project_save/borehole_save 必须带字段级 properties+required', async () => {
    for (const name of ['project_save', 'borehole_save']) {
      const op = CONTROL_OPS.find((o) => o.name === name);
      const input = ((op?.inputSchema as Record<string, unknown>)?.properties as Record<string, unknown>)
        ?.input as Record<string, unknown>;
      expect(input, `${name} 缺 input 定义`).toBeTruthy();
      expect(Object.keys((input.properties ?? {}) as object).length, `${name} input.properties 为空`).toBeGreaterThan(
        3,
      );
      expect((input.required as string[]) ?? []).toContain(name === 'project_save' ? 'name' : 'number');
      expect(input.additionalProperties).toBe(false);
    }
  });
});
