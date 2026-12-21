import { describe, expect, it } from 'vitest';
import {
  AI_AUTO_APPROVE_LOW_RISK_KEY,
  createRockCoreEvolveAdapter,
  readAuditLog,
  type RockCoreAppState,
} from '../evolveAdapter';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../../engine/enums';
import type { AuditEvent, ConfirmRequest, EvolveConfig } from '../../../../evolve/src/index';
import type { BoreholeRow, ProjectRow, SegmentRow, Sql } from '../../db/repos';

const project = (over: Partial<ProjectRow> = {}): ProjectRow => ({
  id: 7,
  project_number: 'P-001',
  name: '演示工程',
  phase: '详细勘察',
  cave_axis_azimuth: 45,
  survey_unit: '',
  compiler: '',
  reviewer: '',
  created_at: '2026-12-19',
  ...over,
});

const borehole = (over: Partial<BoreholeRow> = {}): BoreholeRow =>
  ({
    id: 1,
    project_id: 7,
    number: 'ZK01',
    orifice_elevation: 100,
    total_depth: 8,
    measured_depth: 8,
    groundwater_depth: 5,
    azimuth: 45,
    inclination_angle: 90,
    orifice_x: 0,
    orifice_y: 0,
    orifice_z: 100,
    remark: '',
    created_at: '',
    updated_at: '',
    ...over,
  }) as BoreholeRow;

const segment = (over: Partial<SegmentRow> = {}): SegmentRow =>
  ({
    id: 11,
    borehole_id: 1,
    batch_id: 1,
    seq: 1,
    depth_start: 0,
    depth_end: 1.2,
    thickness_m: 1.2,
    run_count: 1,
    total_pieces: 1,
    spacing_cm: 120,
    rqd: 100,
    integrity_level: IntegrityLevel.Intact,
    integrity_override: null,
    rock_type: RockType.HardRock,
    structure_type: RockStructureType.Massive,
    hardness: RockHardnessLevel.StrongRock,
    homogeneity: RockHomogeneity.NotSet,
    groundwater: GroundwaterCondition.NotSet,
    cave_angle_lt30: null,
    rock_class: RockClass.II,
    basis: '表 F.0.2 判定',
    ...over,
  }) as SegmentRow;

const cfg: EvolveConfig = {
  baseUrl: 'https://example.test/v1',
  apiKey: 'sk-secret',
  model: 'test-model',
  operable: true,
  maxToolRounds: 6,
  temperature: null,
  maxTokens: null,
};

function makeState(over: Partial<RockCoreAppState> = {}): RockCoreAppState {
  return {
    db: {} as Sql,
    projectId: 7,
    projects: [project()],
    boreholes: [borehole()],
    boreholeId: 1,
    segments: [segment()],
    runStatsCount: 5,
    activeTab: 'segments',
    profileLines: [],
    fontScale: 1,
    config: { thresholds: { caveAxisAngleThreshold: 30 } },
    ...over,
  } as unknown as RockCoreAppState;
}

function setup(over: Partial<RockCoreAppState> = {}) {
  const confirmed: ConfirmRequest[] = [];
  const audits: AuditEvent[] = [];
  const state = makeState(over);
  const adapter = createRockCoreEvolveAdapter({
    getState: () => state,
    listBoreholes: async () => [borehole({ id: 2, number: 'ZK02' })],
    listSegments: async () => [segment({ id: 22, borehole_id: 2, seq: 1, integrity_level: IntegrityLevel.Poor })],
    confirm: async (req) => {
      confirmed.push(req);
      return true;
    },
    loadAiConfig: async () => ({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      operable: cfg.operable,
      maxToolRounds: cfg.maxToolRounds,
      temperature: null,
      maxTokens: null,
    }),
    storage: { get: async () => null, set: async () => undefined },
    audit: (e) => {
      audits.push(e);
    },
  });
  return { adapter, state, confirmed, audits };
}

const toolOf = (adapter: ReturnType<typeof setup>['adapter'], name: string) => {
  const t = adapter.tools.find((x) => x.name === name);
  if (t == null) throw new Error(`缺少工具 ${name}`);
  return t;
};

describe('RockCore 适配器：工具清单与状态快照', () => {
  it('工具清单齐全：8 个只读工具 + 阶段 2 写/操作工具（含导入预览与提交）', () => {
    const { adapter } = setup();
    const names = adapter.tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'get_borehole',
        'get_context',
        'get_settings_public',
        'get_stats',
        'list_boreholes',
        'list_projects',
        'list_segments',
        'list_views',
        'create_project',
        'create_borehole',
        'switch_view',
        'preview_import',
        'commit_import',
        'update_segment',
        'batch_apply',
        'recompute_project',
        'export_report_excel',
        'backup_now',
        'write_plugin',
        'read_source',
        'write_source',
        'run_guard',
        'apply_evolution',
        'rollback_evolution',
      ].sort(),
    );
    const byName = new Map(adapter.tools.map((t) => [t.name, t.risk] as const));
    expect(byName.get('create_project')).toBe('write');
    expect(byName.get('create_borehole')).toBe('write');
    expect(byName.get('switch_view')).toBe('read');
    expect(byName.get('preview_import')).toBe('write');
    expect(byName.get('commit_import')).toBe('write');
    expect(byName.get('update_segment')).toBe('write');
    expect(byName.get('batch_apply')).toBe('write');
    expect(byName.get('recompute_project')).toBe('write');
    expect(byName.get('export_report_excel')).toBe('write');
    expect(byName.get('backup_now')).toBe('write');
    expect(adapter.tools.find((t) => t.name === 'backup_now')?.highRisk).toBe(true);
    expect(byName.get('write_plugin')).toBe('write');
    expect(adapter.tools.filter((t) => t.risk === 'read')).toHaveLength(10);
  });

  it('get_context：当前项目/钻孔/视图/数据量都在快照里', async () => {
    const { adapter } = setup();
    const ctx = (await toolOf(adapter, 'get_context').handler({})) as {
      activeView: { key: string; label: string };
      project: { name: string } | null;
      borehole: { number: string } | null;
      counts: { loadedSegments: number };
    };
    expect(ctx.activeView).toMatchObject({ key: 'segments', label: '分段与围岩分类' });
    expect(ctx.project?.name).toBe('演示工程');
    expect(ctx.borehole?.number).toBe('ZK01');
    expect(ctx.counts.loadedSegments).toBe(1);
    expect(adapter.getContext()).toMatchObject({ app: 'RockCore' });
  });

  it('list_projects：返回项目摘要', async () => {
    const { adapter } = setup();
    const res = (await toolOf(adapter, 'list_projects').handler({})) as {
      currentProjectId: number;
      projects: Array<{ name: string; caveAxisAzimuth: number }>;
    };
    expect(res.currentProjectId).toBe(7);
    expect(res.projects[0]).toMatchObject({ name: '演示工程', caveAxisAzimuth: 45 });
  });

  it('list_boreholes：当前项目读状态；别的项目走 deps.listBoreholes；没项目时给错误', async () => {
    const { adapter } = setup();
    const cur = (await toolOf(adapter, 'list_boreholes').handler({})) as { boreholes: Array<{ number: string }> };
    expect(cur.boreholes.map((b) => b.number)).toEqual(['ZK01']);
    const other = (await toolOf(adapter, 'list_boreholes').handler({ projectId: 99 })) as {
      boreholes: Array<{ number: string }>;
    };
    expect(other.boreholes.map((b) => b.number)).toEqual(['ZK02']);
    const s2 = setup({ projectId: null });
    const err = (await toolOf(s2.adapter, 'list_boreholes').handler({})) as { error?: string };
    expect(err.error).toContain('没有选中项目');
  });

  it('get_borehole：默认当前孔；找不到 id 返回可读错误', async () => {
    const { adapter } = setup();
    const ok = (await toolOf(adapter, 'get_borehole').handler({})) as { number: string; groundwaterDepth: number };
    expect(ok).toMatchObject({ number: 'ZK01', groundwaterDepth: 5 });
    const miss = (await toolOf(adapter, 'get_borehole').handler({ boreholeId: 123 })) as { error?: string };
    expect(miss.error).toContain('没有找到钻孔');
  });
});

describe('RockCore 适配器：分段/统计/视图/设置', () => {
  it('list_segments：当前孔用状态里的分段，标签翻译成中文，支持分页', async () => {
    const segs = [
      segment({ id: 11, seq: 1 }),
      segment({ id: 12, seq: 2, integrity_level: IntegrityLevel.Poor, rock_class: RockClass.IV }),
      segment({ id: 13, seq: 3, integrity_level: IntegrityLevel.Broken, rock_class: null }),
    ];
    const { adapter } = setup({ segments: segs });
    const page = (await toolOf(adapter, 'list_segments').handler({ limit: 2, offset: 1 })) as {
      total: number;
      segments: Array<{ seq: number; integrityLevel: string; rockClass: string | null; integrityOverridden: boolean }>;
    };
    expect(page.total).toBe(3);
    expect(page.segments.map((s) => s.seq)).toEqual([2, 3]);
    expect(page.segments[0].integrityLevel).toBe('完整性差');
    expect(page.segments[0].rockClass).toContain('类');
    expect(page.segments[1].rockClass).toBeNull();
  });

  it('list_segments：别的孔走 deps.listSegments；没 db 时给错误', async () => {
    const { adapter } = setup({ db: {} as Sql });
    const other = (await toolOf(adapter, 'list_segments').handler({ boreholeId: 2 })) as {
      total: number;
      segments: Array<{ integrityLevel: string }>;
    };
    expect(other.total).toBe(1);
    expect(other.segments[0].integrityLevel).toBe('完整性差');
    const noDb = setup({ db: null });
    const err = (await toolOf(noDb.adapter, 'list_segments').handler({ boreholeId: 2 })) as { error?: string };
    expect(err.error).toContain('无法读取');
  });

  it('get_stats：段数、总厚、厚度加权 RQD、按等级/类别的段数与厚度', async () => {
    const segs = [
      segment({ id: 11, thickness_m: 1.2, rqd: 100, integrity_level: IntegrityLevel.Intact, rock_class: RockClass.II }),
      segment({
        id: 12,
        thickness_m: 0.8,
        rqd: 50,
        integrity_level: IntegrityLevel.Poor,
        rock_class: RockClass.IV,
      }),
    ];
    const { adapter } = setup({ segments: segs });
    const res = (await toolOf(adapter, 'get_stats').handler({})) as {
      segmentCount: number;
      totalThicknessM: number;
      thicknessWeightedRqd: number;
      byIntegrityLevel: Record<string, { count: number; thicknessM: number }>;
      byRockClass: Record<string, { count: number }>;
    };
    expect(res.segmentCount).toBe(2);
    expect(res.totalThicknessM).toBe(2);
    expect(res.thicknessWeightedRqd).toBe(80);
    expect(res.byIntegrityLevel['完整']).toEqual({ count: 1, thicknessM: 1.2 });
    expect(res.byIntegrityLevel['完整性差']).toEqual({ count: 1, thicknessM: 0.8 });
    expect(Object.values(res.byRockClass).map((v) => v.count)).toEqual([1, 1]);
  });

  it('list_views：9 个视图，当前视图标 active', async () => {
    const { adapter } = setup();
    const res = (await toolOf(adapter, 'list_views').handler({})) as {
      activeTab: string;
      views: Array<{ key: string; active: boolean }>;
    };
    expect(res.views).toHaveLength(9);
    expect(res.views.filter((v) => v.active).map((v) => v.key)).toEqual(['segments']);
  });

  it('get_settings_public：不含 Key 明文（只给 hasApiKey）', async () => {
    const { adapter } = setup();
    const res = (await toolOf(adapter, 'get_settings_public').handler({})) as {
      ai: { baseUrl: string; model: string; operable: boolean; maxToolRounds: number; hasApiKey: boolean };
      thresholds: { caveAxisAngleThreshold: number };
    };
    expect(res.ai).toMatchObject({
      baseUrl: 'https://example.test/v1',
      model: 'test-model',
      operable: true,
      maxToolRounds: 6,
      hasApiKey: true,
    });
    expect(JSON.stringify(res)).not.toContain('sk-secret');
    expect(res.thresholds.caveAxisAngleThreshold).toBe(30);
  });
});

// 权限收编后新增的依赖：getConfig 的 operable 由三档模式决定，不再读旧开关（用户拍板，决策 D-5 A）
import { setAiMode } from '../aiMode';

describe('RockCore 适配器：配置、确认与审计', () => {
  it('getConfig：把 AI 配置交给核心（含 key），operable 由三档模式决定', async () => {
    const { adapter } = setup();
    // 计划模式：交给核心的必须是只读——这一条就是"计划档写不进"的深层保证
    setAiMode('plan');
    await expect(adapter.getConfig()).resolves.toEqual({ ...cfg, operable: false });
    // 操作软件档：可操作；其余字段仍按配置原样传递（含 key，核心要用它连端点）
    setAiMode('operate');
    await expect(adapter.getConfig()).resolves.toEqual({ ...cfg, operable: true });
    // 回到默认档，避免污染后续用例
    setAiMode('plan');
  });

  it('注入的 confirm 会被适配器原样使用（核心拿到的就是它）', async () => {
    const { adapter } = setup();
    await expect(
      adapter.confirm({ tool: 'x', title: '改分段', argsPreview: '{}', impact: '', risk: 'write', highRisk: true }),
    ).resolves.toBe(true);
  });

  it('默认 confirm：软件内确认框 Host 未挂载时返回 false（没拿到确认就不执行）', async () => {
    const adapter = createRockCoreEvolveAdapter();
    await expect(
      adapter.confirm({ tool: 'x', title: '改分段', argsPreview: '{}', impact: '', risk: 'write', highRisk: true }),
    ).resolves.toBe(false);
  });

  it('审计日志读写：localStorage 不可用时安全返回空', () => {
    expect(readAuditLog()).toEqual([]);
  });

  it('确认策略：ai.autoApproveLowRisk=1 时非高风险自动放行；高风险永远走确认框（Host 未挂载→false）', async () => {
    const store = new Map<string, string>([[AI_AUTO_APPROVE_LOW_RISK_KEY, '1']]);
    const db = {
      execute: async () => null,
      select: async <T>(sql: string, bind?: unknown[]): Promise<T[]> =>
        (sql.includes('FROM settings') && bind != null && store.has(String(bind[0]))
          ? [{ value: store.get(String(bind[0])) }]
          : []) as unknown as T[],
      transaction: async () => 0,
    } as unknown as Sql;
    const adapter = createRockCoreEvolveAdapter({ getState: () => makeState({ db }) });
    const low = {
      tool: 'create_project',
      title: '新建项目',
      argsPreview: '{}',
      impact: '',
      risk: 'write' as const,
      highRisk: false,
    };
    const high = { ...low, highRisk: true };
    await expect(adapter.confirm(low)).resolves.toBe(true);
    await expect(adapter.confirm(high)).resolves.toBe(false);
    store.set(AI_AUTO_APPROVE_LOW_RISK_KEY, '0');
    await expect(adapter.confirm(low)).resolves.toBe(false);
  });
});
