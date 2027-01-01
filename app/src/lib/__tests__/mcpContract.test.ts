/**
 * 控制类注册表的**逐条可行性**测试（C2 的证据来源）。
 *
 * 验的是什么：每条工具真跑 `run()`，断言它调到了**界面上同一个 store action / lib 函数**、
 * 参数正确、异常会往上抛（由桥回成结构化错误）。
 * 不验的是什么：真机 GUI 端到端（要人把软件打开、外部 agent 真连进来），那一步在用户侧。
 *
 * 结尾把逐条结果写成 `.build/tmp/mcp-control/report.json`，供 `control-report-check.mjs` 判红/判绿。
 */
// 本文件**不写任何文件**：契约取证由判据脚本直接解析 vitest 结果生成，测试不许给自己发合格证。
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
    busy: null,
    dataLoading: false,
    fontScale: 1,
    projects: [{ id: 7, name: '测试工点' }],
    boreholes: [{ id: 3, number: 'ZK3' }],
    segments: [{ id: 21, borehole_id: 3, seq: 1 }],
    batches: [],
    runStats: [],
    runStatsCount: 0,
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
    setFontScale: fn(),
    removeProject: fn(),
    removeBorehole: fn(),
  });
}
freshState();

// 读 Rust 源码原文用 Vite ?raw（本项目没装 @types/node，别用 node:fs）
// 目录枚举与它的报错分类在 paths.rs
const PATHS_RS =
  Object.values(
    import.meta.glob('../../../src-tauri/src/paths.rs', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>,
  )[0] ?? '';

vi.mock('../../store/app', () => ({ useApp: { getState: () => state } }));
// 注意 mock 的路径是**相对本测试文件**解析的：本文件在 lib/__tests__ 下，
// 所以 db 要写 ../../db（写成 ../db 会指到不存在的 lib/db，mock 不生效、真函数被跑起来）。
vi.mock('../../db', () => ({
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
  // 导出前的类别闸门（报告 D-02）：默认放行，拦截行为另有专门用例钉
  assertClassesUpToDate: vi.fn(async () => undefined),
  countStaleClasses: vi.fn(async () => 0),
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

import { CONTROL_OPS, controlToolList, handleControlInvoke, mountMcpBridge } from '../mcp';

import { listProjectSegments } from '../../db';
import { addAttachments, assertClassesUpToDate, deleteAttachment, listAttachments, setSetting } from '../../db';
import { writeSegmentExport } from '../exports';
import { buildReportWorkbook } from '../../engine/reportExport';
import { buildReportModel } from '../../engine/reportModel';
import { listFilesInDir, readFileBytes, stageRestore, verifyBackup, writeFileBytes } from '../tauri';
import { healthBlocker } from '../backup';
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
    | 'setSetting'
    | 'listFilesInDir'
    | 'stageRestore'
    | 'writeFileBytes'
    | 'listAttachments'
    | 'addAttachments'
    | 'deleteAttachment';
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
  {
    name: 'stats_export_excel',
    args: { destPath: 'C:/out/成果表.xlsx', scope: 'project' },
    expectLib: 'writeSegmentExport',
  },
  { name: 'stats_export_csv', args: { destPath: 'C:/out/成果表.csv', scope: 'hole' }, expectLib: 'writeSegmentExport' },
  { name: 'report_export_excel', args: { destPath: 'C:/out/报表.xlsx' }, expectLib: 'buildReportWorkbook' },
  { name: 'project_delete', args: { projectId: 7, expectName: '测试工点' }, expect: 'removeProject' },
  { name: 'borehole_delete', args: { boreholeId: 3, expectNumber: 'ZK3' }, expect: 'removeBorehole' },
  { name: 'batch_attach_preview', args: { dir: 'C:/o/照片' }, expectLib: 'listFilesInDir' },
  {
    name: 'batch_import_issues_export',
    args: { files: ['C:/o/a.xlsx', 'C:/o/b.xlsx'], destPath: 'C:/o/体检清单.xlsx' },
    expectLib: 'writeFileBytes',
  },
  { name: 'batch_attach_commit', args: { dir: 'C:/o/照片' }, expectLib: 'addAttachments' },
  { name: 'attachment_list', args: {}, expectLib: 'listAttachments' },
  { name: 'attachment_read', args: { attachmentId: 81, destPath: 'C:/o/岩心.jpg' }, expectLib: 'writeFileBytes' },
  { name: 'attachment_add', args: { filePath: 'C:/o/编录.pdf' }, expectLib: 'addAttachments' },
  { name: 'attachment_remove', args: { attachmentId: 81, expectFileName: '岩心.jpg' }, expectLib: 'deleteAttachment' },
  { name: 'photo_assess_guide', args: {} },
  { name: 'template_download', args: { destPath: 'C:/o/模板.xlsx' }, expectLib: 'writeFileBytes' },
  {
    name: 'import_issues_export',
    args: { filePath: 'C:/o/a.xlsx', destPath: 'C:/o/问题.json' },
    expectLib: 'writeFileBytes',
  },
  { name: 'backup_list', args: {}, expectLib: 'listFilesInDir' },
  { name: 'backup_restore', args: { srcPath: 'C:/x/rockcore-1.db' }, expectLib: 'stageRestore' },
  { name: 'prefs_update', args: { key: 'reportRowsPerPage', value: 30 }, expectLib: 'setSetting' },
  { name: 'settings_font_scale', args: { ratio: 1.15 }, expect: 'setFontScale' },
];

afterEach(() => {
  freshState();
  invokeMock.mockClear();
});

describe('控制类注册表逐条可行性', () => {
  it('声明的工具数与注册表一致，且每条该有的字段都在', () => {
    expect(CONTROL_OPS.length).toBe(CASES.length);
    for (const op of CONTROL_OPS) {
      expect(op.name).toBeTruthy();
      expect(op.description.length).toBeGreaterThan(20);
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
      if (c.expectLib === 'setSetting') expect(setSetting).toHaveBeenCalled();
      if (c.expectLib === 'listFilesInDir') expect(listFilesInDir).toHaveBeenCalled();
      if (c.expectLib === 'stageRestore') expect(stageRestore).toHaveBeenCalled();
      if (c.expectLib === 'writeFileBytes') expect(writeFileBytes).toHaveBeenCalled();
      if (c.expectLib === 'listAttachments') expect(listAttachments).toHaveBeenCalled();
      if (c.expectLib === 'addAttachments') expect(addAttachments).toHaveBeenCalled();
      if (c.expectLib === 'deleteAttachment') expect(deleteAttachment).toHaveBeenCalled();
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

  it('ui_navigate import＝切到导入页（导入是一页，不是弹框）', async () => {
    const nav = CONTROL_OPS.find((o) => o.name === 'ui_navigate')!;
    mockOf('setTab').mockClear();
    expect(await nav.run({ view: 'import' })).toEqual({ activeTab: 'import' });
    expect(mockOf('setTab')).toHaveBeenCalledWith('import');
  });

  it('老视图名 stats / report 仍接受，但落到并好的「成果」页并说明原因', async () => {
    const nav = CONTROL_OPS.find((o) => o.name === 'ui_navigate')!;
    for (const old of ['stats', 'report']) {
      mockOf('setTab').mockClear();
      const res = (await nav.run({ view: old })) as { activeTab: string; note: string };
      expect(res.activeTab).toBe('results');
      expect(res.note).toContain('已并入「成果」页');
      expect(mockOf('setTab')).toHaveBeenCalledWith('results');
    }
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
      expect(PATHS_RS, `Rust 报错文案漂移，前端映射会落空：缺「${phrase}」`).toContain(phrase);
    }
    expect(PATHS_RS).toContain('if level == 0'); // 根目录不可读必须硬报错，不能静默枚举成空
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
    expect(mockOf('setTab')).toHaveBeenCalledWith('results'); // 老键落到并好的成果页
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
    expect(bridgeNames.length).toBeGreaterThanOrEqual(38);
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

it('ui_navigate 传不认识的视图名必须抛错（否则 setTab 安静不切，后面导出会拿错视图）', async () => {
  const nav = CONTROL_OPS.find((o) => o.name === 'ui_navigate')!;
  mockOf('setTab').mockClear();
  await expect(nav.run({ view: 'no_such_view' })).rejects.toThrow(/未知视图/);
  expect(mockOf('setTab')).not.toHaveBeenCalled();
  await nav.run({ view: 'report' });
  expect(mockOf('setTab')).toHaveBeenCalledWith('results');
});

it('判定口径类的键必须被拒绝（prefs_update 只认界面偏好白名单，不是配置后门）', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'prefs_update')!;
  const before = vi.mocked(setSetting).mock.calls.length;
  for (const bad of ['threshold.rqd', 'classificationTable', 'f02Rules', 'config', 'applyConfig']) {
    await expect(op.run({ key: bad, value: '1' })).rejects.toThrow(/E_READONLY_SETTING/);
  }
  expect(vi.mocked(setSetting).mock.calls.length).toBe(before);
});
it('库里类别与当前口径不一致时，report_export_excel 被闸门拦下、不产出成果（报告 D-02）', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'report_export_excel')!;
  vi.mocked(buildReportWorkbook).mockClear();
  vi.mocked(assertClassesUpToDate).mockRejectedValueOnce(
    new Error('E_STALE_CLASS｜3 段的围岩类别或判定依据与当前判定口径不一致'),
  );
  await expect(op.run({ destPath: 'C:/out/报表.xlsx' })).rejects.toThrow(/E_STALE_CLASS/);
  expect(vi.mocked(buildReportWorkbook).mock.calls.length).toBe(0); // 拦在生成工作簿之前
});

it('segment_save_edits 拒收派生字段：类别与依据是软件算的，AI 不许替它填（报告 D-03）', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'segment_save_edits')!;
  const before = mockOf('saveSegmentEdits').mock.calls.length;
  for (const bad of [
    { id: 21, rockClass: 2 },
    { id: 21, basis: '我替软件判的' },
    { id: 21, f02Profile: '某方案' },
  ]) {
    await expect(op.run({ writes: [bad] })).rejects.toThrow(/E_DERIVED_FIELD/);
  }
  expect(mockOf('saveSegmentEdits').mock.calls.length).toBe(before); // 一条都不许落库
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

it('选择类必须先查库：不存在的 id 返回 E_NOT_FOUND，界面选择一次都没被改动（报告 I-02）', async () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['project_select', { projectId: 999999 }, 'selectProject'],
    ['borehole_select', { boreholeId: 999999 }, 'selectBorehole'],
  ];
  for (const [name, args, key] of cases) {
    const op = CONTROL_OPS.find((o) => o.name === name)!;
    const f = state[key] as ReturnType<typeof vi.fn>;
    const before = f.mock.calls.length;
    await expect(op.run(args)).rejects.toThrow(/E_NOT_FOUND/);
    expect(f.mock.calls.length, `${name} 不许在查不到时还去改界面选择`).toBe(before);
  }
  // 提示里要带上"现在库里到底有几个"，调用方才知道下一步该刷新还是该换项目
  const op = CONTROL_OPS.find((o) => o.name === 'borehole_select')!;
  await expect(op.run({ boreholeId: 999999 })).rejects.toThrow(/项目「测试工点」[\s\S]*1 个孔/);
});

it('选择类成功时回显名称：调用方能立刻核对停在哪个项目、哪个孔上', async () => {
  const p = await CONTROL_OPS.find((o) => o.name === 'project_select')!.run({ projectId: 7 });
  expect(p).toEqual({ projectId: 7, name: '测试工点' });
  const b = await CONTROL_OPS.find((o) => o.name === 'borehole_select')!.run({ boreholeId: 3 });
  expect(b).toEqual({ boreholeId: 3, number: 'ZK3' });
  // ui_state 也一并把名字带出来（只有 id 时看不出自己停在不存在的对象上）
  const s = await CONTROL_OPS.find((o) => o.name === 'ui_state')!.run({});
  expect(s).toMatchObject({ projectName: '测试工点', boreholeNumber: 'ZK3' });
});

it('mp4 这类不在白名单里的文件挂不进来，且一条附件都没写（报告 F-02：单文件与批量必须同一口径）', async () => {
  const op = CONTROL_OPS.find((o) => o.name === 'attachment_add')!;
  const before = vi.mocked(addAttachments).mock.calls.length;
  for (const bad of ['C:/o/岩心视频.mp4', 'C:/o/图纸.dwg', 'C:/o/说明.docx']) {
    await expect(op.run({ filePath: bad })).rejects.toThrow(/E_ATTACH_REJECT｜不支持的类型/);
  }
  expect(vi.mocked(addAttachments).mock.calls.length).toBe(before);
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
// 附件的类型口径不 mock：lib/attachments 的白名单、大小上限、转码全部跑真源，
// 只有它底下的"读盘"落在 ../tauri 的替身上。报告 F-02 的病根就是 MCP 这边另写一套类型，
// 所以这里再造一个假白名单等于把要守的东西 mock 掉了。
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
    const { normalizeBoreholeInput } = await import('../mcp/input');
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
    const { normalizeProjectInput } = await import('../mcp/input');
    const p = normalizeProjectInput({ name: '  测试项目  ' });
    expect(p.name).toBe('测试项目');
    expect(p.project_number).toBe('');
    expect(p.cave_axis_azimuth).toBeNull();
    expect(() => normalizeProjectInput({ name: '   ' })).toThrow(/name/);
    expect(() => normalizeProjectInput({ name: 'A', locaion: 'x' })).toThrow(/不认识字段/);
  });

  it('import_preview 摘要（P2-02）：阻断全文在、full 保原样、体积显著更小', async () => {
    const { summarizeImportPreview } = await import('../mcp/input');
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
