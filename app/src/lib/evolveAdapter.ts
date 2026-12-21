/**
 * RockCore ↔ evolve 通用核心的适配层（薄）。
 *
 * 只做三件事：
 *  ① 把现有只读数据包成工具（get_context / list_projects / list_boreholes / get_borehole /
 *     list_segments / get_stats / list_views / get_settings_public）；
 *  ② 把 confirm 接到软件内确认框（AiConfirm.confirmAiTool，绝不用系统弹窗）；
 *  ③ 把对话历史（settings 表，兜底 localStorage）与审计（localStorage 最近 200 条）落到本地。
 *
 * 约定：这里不出现任何判定口径——只读现有状态/调用现有只读函数；
 *      Key 只在 getConfig 里给核心，不进 getContext / get_settings_public。
 */

import { useApp } from '../store/app';
import {
  getSetting,
  listBoreholes as repoListBoreholes,
  listSegments as repoListSegments,
  setSetting,
  type BoreholeRow,
  type SegmentRow,
  type Sql,
} from '../db/repos';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
  groundwaterLabel,
  integrityLevelLabel,
  rockClassText,
  rockHardnessLabel,
  rockHomogeneityLabel,
  rockStructureLabel,
  rockTypeLabel,
} from '../engine/enums';
import { AI_DEFAULTS, loadAiConfig as loadAiConfigFn, type AiConfig } from './aiConfig';
import { VIEW_TABS } from './views';
import { buildWriteTools } from './evolveWriteTools';
import { withAiGate } from './aiGate';
import { getAiMode } from './aiMode';
import { confirmAiTool, setAiBusy } from '../components/AiConfirm';
import type {
  AuditEvent,
  ConfirmRequest,
  EvolveAdapter,
  EvolveConfig,
  EvolveStorage,
  ToolDefinition,
} from '../../../evolve/src/index';

/** 审计日志的本地存储键（localStorage；最近 AUDIT_LIMIT 条） */
export const AUDIT_LOG_KEY = 'rockcore.evolve.audit';
export const AUDIT_LIMIT = 200;

/** 非高风险写/操作是否自动放行（默认关，'1' = 放行；高风险永远逐次确认） */
export const AI_AUTO_APPROVE_LOW_RISK_KEY = 'ai.autoApproveLowRisk';

export function readAuditLog(): AuditEvent[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(AUDIT_LOG_KEY);
    if (raw == null) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AuditEvent[]) : [];
  } catch {
    return [];
  }
}

export function clearAuditLog(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUDIT_LOG_KEY);
  } catch {
    /* 清不掉也不该抛 */
  }
}

async function defaultAudit(event: AuditEvent): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  try {
    const list = [...readAuditLog(), event].slice(-AUDIT_LIMIT);
    localStorage.setItem(AUDIT_LOG_KEY, JSON.stringify(list));
  } catch {
    /* 审计写失败不能拖垮操作本身 */
  }
}

/** 历史/偏好存储：优先 settings 表；没有 db 时退回 localStorage（用例里也可注入） */
const defaultStorage: EvolveStorage = {
  async get(key: string): Promise<string | null> {
    const db = useApp.getState().db;
    if (db != null) {
      try {
        return await getSetting(db, key);
      } catch {
        /* 落到 localStorage */
      }
    }
    try {
      return typeof localStorage === 'undefined' ? null : localStorage.getItem(`rockcore.${key}`);
    } catch {
      return null;
    }
  },
  async set(key: string, value: string): Promise<void> {
    const db = useApp.getState().db;
    if (db != null) {
      try {
        await setSetting(db, key, value);
        return;
      } catch {
        /* 落到 localStorage */
      }
    }
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(`rockcore.${key}`, value);
    } catch {
      /* 存不下就算了，不拖垮对话 */
    }
  },
};

export type RockCoreAppState = ReturnType<typeof useApp.getState>;

/** 适配器依赖（默认实现直连 useApp/repos/ui；用例可逐项替换） */
export interface RockCoreEvolveDeps {
  getState: () => RockCoreAppState;
  listBoreholes: (db: Sql, projectId: number) => Promise<BoreholeRow[]>;
  listSegments: (db: Sql, boreholeId: number) => Promise<SegmentRow[]>;
  confirm: (req: ConfirmRequest) => Promise<boolean>;
  loadAiConfig: (db: Sql) => Promise<AiConfig>;
  storage: EvolveStorage;
  audit: (event: AuditEvent) => Promise<void> | void;
  systemPrompt?: () => string;
}

function findProject(state: RockCoreAppState, id: number | null) {
  return state.projects.find((p) => p.id === id) ?? null;
}

function findBorehole(state: RockCoreAppState, id: number | null) {
  return state.boreholes.find((b) => b.id === id) ?? null;
}

/** 当前软件的状态快照（给模型看的事实，不做推测） */
function snapshotOf(state: RockCoreAppState) {
  const project = findProject(state, state.projectId);
  const borehole = findBorehole(state, state.boreholeId);
  const view = VIEW_TABS.find((t) => t.key === state.activeTab);
  return {
    app: 'RockCore',
    activeView:
      view != null ? { key: view.key, label: view.label, group: view.group } : { key: String(state.activeTab) },
    project:
      project != null
        ? {
            id: project.id,
            name: project.name,
            number: project.project_number,
            phase: project.phase,
            caveAxisAzimuth: project.cave_axis_azimuth,
          }
        : null,
    borehole:
      borehole != null
        ? {
            id: borehole.id,
            number: borehole.number,
            totalDepth: borehole.total_depth,
            measuredDepth: borehole.measured_depth,
            groundwaterDepth: borehole.groundwater_depth,
            azimuth: borehole.azimuth,
            inclinationAngle: borehole.inclination_angle,
            orificeX: borehole.orifice_x,
            orificeY: borehole.orifice_y,
            orificeElevation: borehole.orifice_elevation,
          }
        : null,
    counts: {
      projects: state.projects.length,
      boreholes: state.boreholes.length,
      loadedSegments: state.segments.length,
      runStatsCount: state.runStatsCount,
      profileLines: state.profileLines.length,
    },
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function segmentItem(s: SegmentRow) {
  return {
    id: s.id,
    seq: s.seq,
    depthStart: s.depth_start,
    depthEnd: s.depth_end,
    thicknessM: s.thickness_m,
    runCount: s.run_count,
    totalPieces: s.total_pieces,
    spacingCm: s.spacing_cm,
    rqd: s.rqd,
    integrityLevel: integrityLevelLabel[s.integrity_level as IntegrityLevel] ?? String(s.integrity_level),
    integrityOverridden: s.integrity_override != null,
    rockType: rockTypeLabel[s.rock_type as RockType] ?? String(s.rock_type),
    structureType: rockStructureLabel[s.structure_type as RockStructureType] ?? String(s.structure_type),
    hardness: rockHardnessLabel[s.hardness as RockHardnessLevel] ?? String(s.hardness),
    homogeneity: rockHomogeneityLabel[s.homogeneity as RockHomogeneity] ?? String(s.homogeneity),
    groundwater: groundwaterLabel[s.groundwater as GroundwaterCondition] ?? String(s.groundwater),
    caveAngleLt30: s.cave_angle_lt30 == null ? null : s.cave_angle_lt30 === 1,
    rockClass: s.rock_class == null ? null : rockClassText(s.rock_class as RockClass),
    basis: s.basis,
  };
}

function aggregate(rows: SegmentRow[]) {
  const byLevel: Record<string, { count: number; thicknessM: number }> = {};
  const byClass: Record<string, { count: number; thicknessM: number }> = {};
  let totalThicknessM = 0;
  let rqdWeighted = 0;
  for (const s of rows) {
    totalThicknessM += s.thickness_m;
    rqdWeighted += (s.rqd ?? 0) * s.thickness_m;
    const level = integrityLevelLabel[s.integrity_level as IntegrityLevel] ?? String(s.integrity_level);
    const lv = (byLevel[level] ??= { count: 0, thicknessM: 0 });
    lv.count += 1;
    lv.thicknessM += s.thickness_m;
    const cls = s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass);
    const rc = (byClass[cls] ??= { count: 0, thicknessM: 0 });
    rc.count += 1;
    rc.thicknessM += s.thickness_m;
  }
  const tidy = (m: Record<string, { count: number; thicknessM: number }>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { count: v.count, thicknessM: round2(v.thicknessM) }]));
  return {
    segmentCount: rows.length,
    totalThicknessM: round2(totalThicknessM),
    thicknessWeightedRqd: totalThicknessM > 0 ? round2(rqdWeighted / totalThicknessM) : null,
    byIntegrityLevel: tidy(byLevel),
    byRockClass: tidy(byClass),
  };
}

function buildReadTools(deps: RockCoreEvolveDeps): ToolDefinition[] {
  async function segmentsOf(state: RockCoreAppState, id: number): Promise<SegmentRow[] | null> {
    if (id === state.boreholeId) return state.segments;
    if (state.db == null) return null;
    return deps.listSegments(state.db, id);
  }

  return [
    {
      name: 'get_context',
      title: '读取当前软件状态',
      description: '返回当前界面、当前项目、当前钻孔与数据量的结构化快照。',
      params: { type: 'object', properties: {} },
      risk: 'read',
      handler: async () => snapshotOf(deps.getState()),
    },
    {
      name: 'list_projects',
      title: '列出项目',
      description: '列出所有项目（编号、名称、阶段、洞轴方位）；不展开钻孔。',
      params: { type: 'object', properties: {} },
      risk: 'read',
      handler: async () => {
        const state = deps.getState();
        return {
          currentProjectId: state.projectId,
          projects: state.projects.map((p) => ({
            id: p.id,
            number: p.project_number,
            name: p.name,
            phase: p.phase,
            caveAxisAzimuth: p.cave_axis_azimuth,
          })),
        };
      },
    },
    {
      name: 'list_boreholes',
      title: '列出钻孔',
      description: '列出指定项目（省略 = 当前项目）的钻孔：孔号、孔深、孔口坐标/高程、水位埋深、方位角、倾角。',
      params: {
        type: 'object',
        properties: { projectId: { type: 'number', description: '项目 id；省略用当前项目' } },
      },
      risk: 'read',
      handler: async (args) => {
        const state = deps.getState();
        const projectId = typeof args.projectId === 'number' ? args.projectId : state.projectId;
        if (projectId == null) return { error: '当前没有选中项目' };
        let rows: BoreholeRow[];
        if (projectId === state.projectId) rows = state.boreholes;
        else if (state.db != null) rows = await deps.listBoreholes(state.db, projectId);
        else return { error: `当前只加载了选中项目的钻孔，无法读取项目 id=${projectId}` };
        return {
          projectId,
          currentBoreholeId: state.boreholeId,
          boreholes: rows.map((b) => ({
            id: b.id,
            number: b.number,
            totalDepth: b.total_depth,
            measuredDepth: b.measured_depth,
            groundwaterDepth: b.groundwater_depth,
            azimuth: b.azimuth,
            inclinationAngle: b.inclination_angle,
            orificeX: b.orifice_x,
            orificeY: b.orifice_y,
            orificeElevation: b.orifice_elevation,
          })),
        };
      },
    },
    {
      name: 'get_borehole',
      title: '读取钻孔详情',
      description: '返回一个钻孔（省略 = 当前钻孔）的孔口参数、孔深、测量孔深、水位、方位角、倾角。',
      params: {
        type: 'object',
        properties: { boreholeId: { type: 'number', description: '钻孔 id；省略用当前选中钻孔' } },
      },
      risk: 'read',
      handler: async (args) => {
        const state = deps.getState();
        const id = typeof args.boreholeId === 'number' ? args.boreholeId : state.boreholeId;
        if (id == null) return { error: '当前没有选中钻孔' };
        let b = findBorehole(state, id);
        if (b == null && state.db != null && state.projectId != null) {
          const rows = await deps.listBoreholes(state.db, state.projectId);
          b = rows.find((r) => r.id === id) ?? null;
        }
        if (b == null) return { error: `没有找到钻孔 id=${id}` };
        return {
          id: b.id,
          projectId: b.project_id,
          number: b.number,
          orificeX: b.orifice_x,
          orificeY: b.orifice_y,
          orificeElevation: b.orifice_elevation,
          totalDepth: b.total_depth,
          measuredDepth: b.measured_depth,
          groundwaterDepth: b.groundwater_depth,
          azimuth: b.azimuth,
          inclinationAngle: b.inclination_angle,
        };
      },
    },
    {
      name: 'list_segments',
      title: '读取分段',
      description:
        '分页读取一个钻孔（省略 = 当前钻孔）的完整性分段：深度、厚度、回次数、段数 n、平均间距 S(cm)、RQD、完整性等级、岩质/结构/坚硬/均一性、地下水、洞轴夹角<30、围岩类别、判定依据。',
      params: {
        type: 'object',
        properties: {
          boreholeId: { type: 'number', description: '钻孔 id；省略用当前选中钻孔' },
          limit: { type: 'number', description: '每页条数，默认 100，最大 200' },
          offset: { type: 'number', description: '偏移，默认 0' },
        },
      },
      risk: 'read',
      handler: async (args) => {
        const state = deps.getState();
        const id = typeof args.boreholeId === 'number' ? args.boreholeId : state.boreholeId;
        if (id == null) return { error: '当前没有选中钻孔' };
        const rows = await segmentsOf(state, id);
        if (rows == null) return { error: `当前只加载了选中孔的分段，无法读取钻孔 id=${id}` };
        const limit = Math.min(200, Math.max(1, typeof args.limit === 'number' ? Math.floor(args.limit) : 100));
        const offset = Math.max(0, typeof args.offset === 'number' ? Math.floor(args.offset) : 0);
        return {
          boreholeId: id,
          total: rows.length,
          offset,
          limit,
          segments: rows.slice(offset, offset + limit).map(segmentItem),
        };
      },
    },
    {
      name: 'get_stats',
      title: '读取统计摘要',
      description:
        '汇总一个钻孔（省略 = 当前钻孔）的分段：段数、总厚、厚度加权 RQD、按完整性等级/围岩类别的段数与厚度。',
      params: {
        type: 'object',
        properties: { boreholeId: { type: 'number', description: '钻孔 id；省略用当前选中钻孔' } },
      },
      risk: 'read',
      handler: async (args) => {
        const state = deps.getState();
        const id = typeof args.boreholeId === 'number' ? args.boreholeId : state.boreholeId;
        if (id == null) return { error: '当前没有选中钻孔' };
        const rows = await segmentsOf(state, id);
        if (rows == null) return { error: `当前只加载了选中孔的分段，无法读取钻孔 id=${id}` };
        return { boreholeId: id, ...aggregate(rows) };
      },
    },
    {
      name: 'list_views',
      title: '列出视图',
      description: '列出软件的全部视图（标签页）、分组与说明，并标明当前所在视图。',
      params: { type: 'object', properties: {} },
      risk: 'read',
      handler: async () => {
        const state = deps.getState();
        return {
          activeTab: state.activeTab,
          views: VIEW_TABS.map((t) => ({
            key: t.key,
            label: t.label,
            group: t.group,
            hint: t.hint,
            active: t.key === state.activeTab,
          })),
        };
      },
    },
    {
      name: 'get_settings_public',
      title: '读取公开设置',
      description: '返回设置摘要：AI 端点/模型/可操作开关/最大工具轮次（不含 Key）、判定阈值、字号。',
      params: { type: 'object', properties: {} },
      risk: 'read',
      handler: async () => {
        const state = deps.getState();
        let ai: Pick<AiConfig, 'baseUrl' | 'model' | 'operable' | 'maxToolRounds' | 'apiKey'> = {
          baseUrl: AI_DEFAULTS.baseUrl,
          model: AI_DEFAULTS.model,
          operable: AI_DEFAULTS.operable,
          maxToolRounds: AI_DEFAULTS.maxToolRounds,
          apiKey: AI_DEFAULTS.apiKey,
        };
        if (state.db != null) {
          try {
            ai = await deps.loadAiConfig(state.db);
          } catch {
            /* 读不到就用默认 */
          }
        }
        return {
          ai: {
            baseUrl: ai.baseUrl,
            model: ai.model,
            operable: ai.operable,
            maxToolRounds: ai.maxToolRounds,
            hasApiKey: ai.apiKey.trim() !== '',
          },
          thresholds: state.config.thresholds,
          fontScale: state.fontScale,
        };
      },
    },
  ];
}

/** RockCore → evolve 适配器（用例可传 overrides 替换全部外部依赖） */
export function createRockCoreEvolveAdapter(overrides: Partial<RockCoreEvolveDeps> = {}): EvolveAdapter {
  const getState = overrides.getState ?? (() => useApp.getState());
  /** 确认策略：高风险永远弹框；非高风险在设置里开了自动放行就直接 true（默认关） */
  const confirmWithAutoApprove = async (req: ConfirmRequest): Promise<boolean> => {
    if (!req.highRisk) {
      const db = getState().db;
      if (db != null) {
        try {
          if ((await getSetting(db, AI_AUTO_APPROVE_LOW_RISK_KEY)) === '1') return true;
        } catch {
          /* 读不到设置就走确认框 */
        }
      }
    }
    return confirmAiTool(req);
  };

  const deps: RockCoreEvolveDeps = {
    getState,
    listBoreholes: repoListBoreholes,
    listSegments: repoListSegments,
    confirm: confirmWithAutoApprove,
    loadAiConfig: loadAiConfigFn,
    storage: defaultStorage,
    audit: defaultAudit,
    ...overrides,
  };

  // AI 执行写/操作期间置全局忙碌标记（主界面据此禁用交互）；read 工具不置
  // 唯一权限闸门：读与写工具都在这里包一层，按当前 AI 模式判定（矩阵见 .pairforge/ai-modes-spec.md）。
  // 包在装配处而不是各 handler 里，是为了让"有没有闸门"只有一个答案；判定不过会返回可读 error，不会静默。
  const allTools = [...buildReadTools(deps), ...buildWriteTools(deps)].map(withAiGate);
  const tools: ToolDefinition[] = allTools.map((t) =>
    t.risk === 'read'
      ? t
      : {
          ...t,
          handler: async (args: Record<string, unknown>): Promise<unknown> => {
            setAiBusy(true);
            try {
              return await t.handler(args);
            } finally {
              setAiBusy(false);
            }
          },
        },
  );

  return {
    async getConfig(): Promise<EvolveConfig> {
      const state = deps.getState();
      const cfg: AiConfig =
        state.db != null
          ? await deps.loadAiConfig(state.db)
          : ({
              ...AI_DEFAULTS,
            } as AiConfig);
      return {
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        // 权限真相只有一处：由 AI 工作台的三档模式决定（计划模式=只读）。
        // 不再读 settings 里的旧「可操作」开关——两套开关并存会互相骗（用户拍板收编）。
        // 深层的「软件内确认 + 审计」一层原样保留，这里只决定"能不能写"，不降低任何确认强度。
        operable: getAiMode() !== 'plan',
        maxToolRounds: cfg.maxToolRounds,
        temperature: cfg.temperature,
        maxTokens: cfg.maxTokens,
      };
    },
    getContext: () => snapshotOf(deps.getState()),
    tools,
    confirm: deps.confirm,
    storage: deps.storage,
    audit: deps.audit,
    systemPrompt: (): string =>
      deps.systemPrompt?.() ??
      '宿主软件是 RockCore（岩心围岩评价桌面软件），有 9 个视图：导入、回次明细、分段与围岩分类、三维模型、柱状图、统计、成果表、剖面图、设置。工具只返回软件里的真实数据；不要把没有根据的规范结论说成已判定。',
  };
}
