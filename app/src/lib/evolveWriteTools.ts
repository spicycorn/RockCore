/**
 * AI 写 / 操作工具（RockCore 侧）。
 *
 * 阶段 2 起逐批加入；每个写/操作工具都走 evolve 的 dispatchTool：
 *   「可操作」开关 → 软件内确认 → 执行 → 审计。
 * 这里只做参数校验与调用现有 store 动作：不自己判权限、不绕过确认、不直接写 SQL。
 */

import { useApp } from '../store/app';
import type { TabKey } from '../store/app';
import {
  getSetting,
  listProjectSegments,
  segmentF02,
  type BoreholeInput,
  type ProjectInput,
  type SegmentClassificationWrite,
  type SegmentRow,
  type Sql,
} from '../db/repos';
import { normalizeHoleNo, type ImportPreview } from '../engine/excelImport';
import { autoGroundwater, boreholeCaveAngle } from '../engine/boreholeGeometry';
import { classifySegments, type SegmentF02, type SegmentClassification } from '../engine/classify';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  type RockHardnessLevel,
  type RockHomogeneity,
  type RockStructureType,
  type RockType,
  groundwaterLabel,
  integrityLevelLabel,
  rockClassText,
  rockHardnessLabel,
  rockHomogeneityLabel,
  rockStructureLabel,
  rockTypeLabel,
} from '../engine/enums';
import { VIEW_TABS } from './views';
import { backupDatabase, writeFileBytes, type DbInfo } from './tauri';
import { formatBytes, recordBackup, suggestBackupName } from './backup';
import {
  DEFAULT_REPORT_HEADER_PREFS,
  DEFAULT_REPORT_ROWS_PER_PAGE,
  REPORT_HEADER_PREFS_KEY,
  REPORT_ROWS_PER_PAGE_KEY,
  buildReportModel,
  parseReportHeaderPrefs,
  parseReportRowsPerPage,
} from '../engine/reportModel';
import { buildReportWorkbook } from '../engine/reportExport';
import {
  PLUGIN_MAIN_MAX_CHARS,
  isProtectedPath,
  normalizeRelPath,
  validatePluginManifest,
  type ToolDefinition,
} from '../../../evolve/src/index';
import { getEvolveRuntime } from './evolveRuntime';
import type { RockCoreAppState, RockCoreEvolveDeps } from './evolveAdapter';

/**
 * 写工具额外可注入的 IO（默认走真实实现；用例逐项替换，不碰磁盘/不跑 exceljs）。
 * 注：RockCoreEvolveDeps 没有这些字段——都是可选的，适配器直接传它即可。
 */
export interface WriteToolDeps extends RockCoreEvolveDeps {
  getSetting?: (db: Sql, key: string) => Promise<string | null>;
  listProjectSegments?: (db: Sql, projectId: number) => Promise<SegmentRow[]>;
  writeFile?: (path: string, bytes: Uint8Array) => Promise<void>;
  backupDatabase?: (dest: string) => Promise<DbInfo>;
  recordBackup?: (db: Sql | null, atMs: number) => Promise<void>;
  reportWorkbook?: typeof buildReportWorkbook;
}

type NumberResult = { ok: true; value: number | null } | { ok: false; error: string };

/** 可选数值参数：缺省/空 = null；给了就必须是有限数字 */
/** 参数里的字符串值（非字符串/缺省给空串；避免 String(unknown) 的隐式 [object Object]） */
function textOf(args: Record<string, unknown>, key: string): string {
  const raw = args[key];
  return typeof raw === 'string' ? raw : '';
}

function optionalNumber(args: Record<string, unknown>, key: string): NumberResult {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: `${key} 必须是数字` };
  return { ok: true, value: raw };
}

function optionalText(args: Record<string, unknown>, key: string): string | undefined {
  const raw = args[key];
  return typeof raw === 'string' ? raw : undefined;
}

/** 中文标签 → 枚举值（界面/工具返回给模型的都是中文标签，写回时再翻回枚举） */
function labelToValue<T extends number>(
  map: Record<T, string>,
  label: unknown,
  field: string,
): { value: T } | { error: string } {
  if (typeof label !== 'string') return { error: `${field} 必须是文字标签（见 list_segments 返回的值）` };
  const hit = Object.entries(map).find(([, v]) => v === label);
  if (hit == null) {
    return { error: `${field} 的取值「${label}」不认识；可选：${Object.values(map).join('、')}` };
  }
  return { value: Number(hit[0]) as T };
}

/** update_segment / batch_apply 的 patch（只带要改的字段） */
interface SegmentPatch {
  override?: IntegrityLevel | null;
  rockType?: RockType;
  structureType?: RockStructureType;
  hardness?: RockHardnessLevel;
  homogeneity?: RockHomogeneity;
  groundwater?: GroundwaterCondition;
  caveAngleLt30?: boolean | null;
}

function parseSegmentPatch(raw: unknown): { patch: SegmentPatch } | { error: string } {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'patch 必须是对象（只带要改的字段；不要传整个分段）' };
  }
  const a = raw as Record<string, unknown>;
  const patch: SegmentPatch = {};

  if (a.integrityOverride !== undefined) {
    if (a.integrityOverride === 'auto' || a.integrityOverride === null) {
      patch.override = null;
    } else {
      const allowed: Array<[IntegrityLevel, string]> = [
        [IntegrityLevel.Intact, integrityLevelLabel[IntegrityLevel.Intact]],
        [IntegrityLevel.RelativelyIntact, integrityLevelLabel[IntegrityLevel.RelativelyIntact]],
        [IntegrityLevel.Poor, integrityLevelLabel[IntegrityLevel.Poor]],
        [IntegrityLevel.RelativelyBroken, integrityLevelLabel[IntegrityLevel.RelativelyBroken]],
        [IntegrityLevel.Broken, integrityLevelLabel[IntegrityLevel.Broken]],
      ];
      const hit = allowed.find(([, label]) => label === a.integrityOverride);
      if (hit == null) {
        return { error: `integrityOverride 只能是 'auto' 或：${allowed.map(([, l]) => l).join('、')}` };
      }
      patch.override = hit[0];
    }
  }
  if (a.rockType !== undefined) {
    const r = labelToValue(rockTypeLabel, a.rockType, 'rockType');
    if ('error' in r) return r;
    patch.rockType = r.value;
  }
  if (a.structureType !== undefined) {
    const r = labelToValue(rockStructureLabel, a.structureType, 'structureType');
    if ('error' in r) return r;
    patch.structureType = r.value;
  }
  if (a.hardness !== undefined) {
    const r = labelToValue(rockHardnessLabel, a.hardness, 'hardness');
    if ('error' in r) return r;
    patch.hardness = r.value;
  }
  if (a.homogeneity !== undefined) {
    const r = labelToValue(rockHomogeneityLabel, a.homogeneity, 'homogeneity');
    if ('error' in r) return r;
    patch.homogeneity = r.value;
  }
  if (a.groundwater !== undefined) {
    if (a.groundwater === 'auto') {
      patch.groundwater = GroundwaterCondition.NotSet;
    } else {
      const r = labelToValue(groundwaterLabel, a.groundwater, 'groundwater');
      if ('error' in r) return r;
      patch.groundwater = r.value;
    }
  }
  if (a.caveAngleLt30 !== undefined) {
    const v = a.caveAngleLt30;
    if (v === 'auto') patch.caveAngleLt30 = null;
    else if (v === 'yes' || v === true) patch.caveAngleLt30 = true;
    else if (v === 'no' || v === false) patch.caveAngleLt30 = false;
    else return { error: "caveAngleLt30 只能是 'auto' / 'yes' / 'no'" };
  }
  if (Object.keys(patch).length === 0) {
    return {
      error:
        'patch 里没有任何可改字段（integrityOverride/rockType/structureType/hardness/homogeneity/groundwater/caveAngleLt30）',
    };
  }
  return { patch };
}

/**
 * 用与分段页相同的口径算出一个分段的完整回写：覆盖等级 → 生效 F.0.2 参数（地下水/洞轴夹角
 * 未人工指定时按孔参自动补）→ classifySegments（当前规则表）→ SegmentClassificationWrite。
 */
function buildWriteFor(state: RockCoreAppState, row: SegmentRow, p: SegmentPatch): SegmentClassificationWrite {
  const borehole = state.boreholes.find((b) => b.id === row.borehole_id) ?? null;
  const project = state.projects.find((pr) => pr.id === state.projectId) ?? null;
  const base = segmentF02(row);
  const gwRaw = p.groundwater ?? base.groundwater;
  const caveRaw = p.caveAngleLt30 !== undefined ? p.caveAngleLt30 : base.caveAxisAngleLessThan30;
  const autoGw = autoGroundwater(
    row.depth_end,
    borehole?.inclination_angle ?? null,
    borehole?.groundwater_depth ?? null,
  );
  const gwEffective =
    gwRaw !== GroundwaterCondition.NotSet
      ? gwRaw
      : autoGw == null
        ? GroundwaterCondition.NotSet
        : autoGw
          ? GroundwaterCondition.Wet
          : GroundwaterCondition.Dry;
  const autoCave = boreholeCaveAngle(
    borehole?.azimuth ?? null,
    borehole?.inclination_angle ?? null,
    project?.cave_axis_azimuth ?? null,
  );
  const threshold = state.config.thresholds.caveAxisAngleThreshold;
  const caveEffective = caveRaw ?? (autoCave == null ? null : autoCave < threshold);
  const f02: SegmentF02 = {
    rockType: p.rockType ?? base.rockType,
    structureType: p.structureType ?? base.structureType,
    hardnessLevel: p.hardness ?? base.hardnessLevel,
    homogeneity: p.homogeneity ?? base.homogeneity,
    groundwater: gwEffective,
    caveAxisAngleLessThan30: caveEffective,
  };
  const override: IntegrityLevel | null =
    p.override !== undefined ? p.override : (row.integrity_override as IntegrityLevel | null);
  const level = (override ?? row.integrity_level) as IntegrityLevel;
  const summary = classifySegments(
    [{ depthStart: row.depth_start, depthEnd: row.depth_end, runs: [{ key: row.id }] }],
    new Map([[row.id, level]]),
    () => f02,
    state.config.f02Rules,
  );
  const c: SegmentClassification | undefined = summary.classifications[0];
  return {
    id: row.id,
    integrityOverride: override,
    rockType: f02.rockType,
    structureType: f02.structureType,
    hardness: f02.hardnessLevel,
    homogeneity: f02.homogeneity,
    groundwater: gwRaw,
    caveAngleLt30: caveRaw,
    rockClass: c?.result.success === true ? c.result.rockClass : null,
    basis: c?.result.basis ?? null,
    f02Profile: state.config.f02Rules.name,
  };
}

async function segmentsFor(
  deps: RockCoreEvolveDeps,
  state: RockCoreAppState,
  boreholeId: number,
): Promise<SegmentRow[] | null> {
  if (boreholeId === state.boreholeId) return state.segments;
  if (state.db == null) return null;
  return deps.listSegments(state.db, boreholeId);
}

function classText(rockClass: RockClass | null): string {
  return rockClass == null ? '未分类' : rockClassText(rockClass);
}

/** preview_import 的解析结果暂存：commit_import 凭 previewId 取回；最多留 20 份，旧的自然淘汰 */
interface PreviewEntry {
  preview: ImportPreview;
  path: string;
  fileName: string;
  startDepth: number;
}
const previews = new Map<string, PreviewEntry>();
let previewSeq = 0;
const PREVIEW_MAX = 20;

/** 用例/调试用：清空预览暂存（正常流程 commit 成功也会删） */
export function clearPreviewCache(): void {
  previews.clear();
}

/**
 * S1：项目 / 钻孔 / 视图 三个工具；S2：导入（preview_import / commit_import）。
 *  - create_project / create_borehole：risk=write（需要可操作 + 确认）
 *  - switch_view：risk=read（只切界面，不写库，不需要确认）
 *  - preview_import：risk=write（读文件并解析，不入库，但要走确认）
 *  - commit_import：risk=write + highRisk（整体替换该孔旧数据，逐次确认不可免）
 */
export function buildWriteTools(deps: WriteToolDeps): ToolDefinition[] {
  const readSetting = deps.getSetting ?? getSetting;
  const readProjectSegments = deps.listProjectSegments ?? listProjectSegments;
  const writeFile = deps.writeFile ?? writeFileBytes;
  const doBackup = deps.backupDatabase ?? backupDatabase;
  const recordBk = deps.recordBackup ?? recordBackup;
  const makeReportWorkbook = deps.reportWorkbook ?? buildReportWorkbook;

  return [
    {
      name: 'create_project',
      title: '新建项目',
      description:
        '新建一个项目并切换过去。参数：name（必填）、number 项目编号、phase 勘察阶段、caveAxisAzimuth 洞轴线方位角(0–360)、surveyUnit 勘察单位、compiler 编写、reviewer 审核。',
      params: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '项目名称（必填）' },
          number: { type: 'string', description: '项目编号' },
          phase: { type: 'string', description: '勘察阶段，如 详细勘察' },
          caveAxisAzimuth: { type: 'number', description: '洞轴线方位角（度，0–360）；用于洞轴夹角判断' },
          surveyUnit: { type: 'string', description: '勘察单位（报表抬头）' },
          compiler: { type: 'string', description: '编写（报表签字栏）' },
          reviewer: { type: 'string', description: '审核（报表签字栏）' },
        },
        required: ['name'],
      },
      risk: 'write',
      impact: (args) => `将新建项目「${typeof args.name === 'string' ? args.name : ''}」并切换为当前项目`,
      handler: async (args) => {
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (name === '') return { error: '项目名称不能为空' };
        const cave = optionalNumber(args, 'caveAxisAzimuth');
        if (!cave.ok) return { error: cave.error };
        if (cave.value != null && (cave.value < 0 || cave.value > 360)) {
          return { error: 'caveAxisAzimuth 应在 0–360 度之间' };
        }
        const input: ProjectInput = {
          project_number: (optionalText(args, 'number') ?? '').trim(),
          name,
          phase: (optionalText(args, 'phase') ?? '').trim(),
          cave_axis_azimuth: cave.value,
        };
        const surveyUnit = optionalText(args, 'surveyUnit');
        if (surveyUnit !== undefined) input.survey_unit = surveyUnit;
        const compiler = optionalText(args, 'compiler');
        if (compiler !== undefined) input.compiler = compiler;
        const reviewer = optionalText(args, 'reviewer');
        if (reviewer !== undefined) input.reviewer = reviewer;
        const id = await useApp.getState().saveProject(null, input);
        if (id == null) return { error: '保存项目失败（数据库未就绪？）' };
        return {
          ok: true,
          id,
          name,
          projectNumber: input.project_number,
          phase: input.phase,
          caveAxisAzimuth: cave.value,
        };
      },
    },
    {
      name: 'create_borehole',
      title: '新建钻孔',
      description:
        '在当前项目里新建一个钻孔并选中它。参数：number（孔号，必填）、orificeX/Y/Z 孔口坐标、orificeElevation 孔口高程、groundwaterDepth 水位埋深、azimuth 方位角、inclinationAngle 倾角（90=竖直向下）、measuredDepth 测量孔深。孔深由导入的 Σ回次进尺 自动算，不在这里填。',
      params: {
        type: 'object',
        properties: {
          number: { type: 'string', description: '孔号（必填，如 ZK01）' },
          orificeX: { type: 'number' },
          orificeY: { type: 'number' },
          orificeZ: { type: 'number' },
          orificeElevation: { type: 'number', description: '孔口高程 (m)' },
          groundwaterDepth: { type: 'number', description: '地下水位埋深 (m)' },
          azimuth: { type: 'number', description: '孔向方位角 (°)' },
          inclinationAngle: { type: 'number', description: '倾角 (°)：90=竖直向下，0=水平' },
          measuredDepth: { type: 'number', description: '测量孔深 (m)，仅核对用' },
        },
        required: ['number'],
      },
      risk: 'write',
      impact: (args) => `将在当前项目新建钻孔「${typeof args.number === 'string' ? args.number : ''}」并切换为当前钻孔`,
      handler: async (args) => {
        const state = useApp.getState();
        if (state.projectId == null) return { error: '当前没有选中项目：请先新建或选择一个项目' };
        const number = typeof args.number === 'string' ? args.number.trim() : '';
        if (number === '') return { error: '孔号不能为空' };
        const clash = state.boreholes.find((b) => normalizeHoleNo(b.number) === normalizeHoleNo(number));
        if (clash != null) return { error: `项目里已有孔号「${clash.number}」，不能重复建孔` };

        const fields = [
          'orificeX',
          'orificeY',
          'orificeZ',
          'orificeElevation',
          'groundwaterDepth',
          'azimuth',
          'inclinationAngle',
          'measuredDepth',
        ] as const;
        const values: Record<(typeof fields)[number], number | null> = {
          orificeX: null,
          orificeY: null,
          orificeZ: null,
          orificeElevation: null,
          groundwaterDepth: null,
          azimuth: null,
          inclinationAngle: null,
          measuredDepth: null,
        };
        for (const key of fields) {
          const r = optionalNumber(args, key);
          if (!r.ok) return { error: r.error };
          values[key] = r.value;
        }
        const input: BoreholeInput = {
          number,
          orifice_elevation: values.orificeElevation,
          total_depth: null,
          measured_depth: values.measuredDepth,
          groundwater_depth: values.groundwaterDepth,
          azimuth: values.azimuth,
          inclination_angle: values.inclinationAngle,
          orifice_x: values.orificeX,
          orifice_y: values.orificeY,
          orifice_z: values.orificeZ,
        };
        const id = await state.saveBorehole(null, input);
        if (id == null) return { error: '新建钻孔失败（数据库未就绪？）' };
        return { ok: true, id, number, projectId: state.projectId };
      },
    },
    {
      name: 'preview_import',
      title: '解析 Excel 导入预览',
      description:
        '解析一个 v14/v13 Excel 台账（不入库）：返回 previewId（commit_import 用）、孔号、行数、阻断/警告数、问题样例、是否匹配项目内钻孔。参数：path（xlsx 绝对路径）、startDepth（起始深度 m，默认 0）。',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'xlsx 文件的绝对路径' },
          startDepth: { type: 'number', description: '起始深度 (m)，默认 0' },
        },
        required: ['path'],
      },
      risk: 'write',
      impact: (args) => `将读取并解析 Excel 文件（不入库）：${typeof args.path === 'string' ? args.path : ''}`,
      handler: async (args) => {
        const path = typeof args.path === 'string' ? args.path.trim() : '';
        if (path === '') return { error: 'path 不能为空（需要 xlsx 文件的绝对路径）' };
        const depth = optionalNumber(args, 'startDepth');
        if (!depth.ok) return { error: depth.error };
        const startDepth = depth.value ?? 0;
        if (startDepth < 0) return { error: 'startDepth 不能为负数' };
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        let preview: ImportPreview;
        try {
          preview = await state.previewFile(path, startDepth);
        } catch (ex) {
          return { error: `解析失败：${ex instanceof Error ? ex.message : String(ex)}` };
        }
        if (preview.error != null) return { error: preview.error };

        const fileName = path.split(/[\\/]/).pop() ?? path;
        const previewId = `pv-${++previewSeq}`;
        previews.set(previewId, { preview, path, fileName, startDepth });
        while (previews.size > PREVIEW_MAX) {
          const oldest = previews.keys().next().value;
          if (oldest === undefined) break;
          previews.delete(oldest);
        }

        const blocked = preview.rows.filter((r) => r.status === 'blocked').length;
        const warn = preview.rows.filter((r) => r.status === 'warning').length;
        const templateNo = preview.boreholeNo;
        const matched =
          templateNo != null
            ? (state.boreholes.find((b) => normalizeHoleNo(b.number) === normalizeHoleNo(templateNo)) ?? null)
            : null;
        return {
          previewId,
          fileName,
          startDepth,
          boreholeNo: templateNo,
          holeParams: preview.holeParams,
          rowCount: preview.rows.length,
          blockedCount: blocked,
          warningCount: warn,
          segmentCount: preview.segments.length,
          segmentNote: preview.segmentNote,
          matchedBorehole: matched != null ? { id: matched.id, number: matched.number } : null,
          unknownHoleNo: templateNo != null && matched == null,
          noHoleNoAndNoSelection: templateNo == null && state.boreholeId == null,
          issues: preview.rows
            .filter((r) => r.status !== 'ok')
            .slice(0, 10)
            .map((r) => ({ rowNumber: r.rowNumber, runNo: r.runNo, status: r.status, messages: r.messages })),
        };
      },
    },
    {
      name: 'commit_import',
      title: '提交导入（覆盖目标钻孔的旧数据）',
      description:
        '把 preview_import 的预览提交入库（整体替换该钻孔旧的回次与分段）。参数：previewId（必填）、boreholeId（可选：表内没填孔号时指定目标孔）、allowCreateHole（布尔：孔号在项目里不存在时必须 true 才按孔号新建并导入）、writeParams（布尔，默认 true：把预览里的孔参数写入目标孔）。有阻断行的预览不能提交。',
      params: {
        type: 'object',
        properties: {
          previewId: { type: 'string', description: 'preview_import 返回的 id' },
          boreholeId: { type: 'number', description: '表内没填孔号时，写到哪个钻孔（默认当前选中孔）' },
          allowCreateHole: { type: 'boolean', description: '孔号在项目内不存在时，是否按该孔号新建钻孔并导入' },
          writeParams: { type: 'boolean', description: '是否把预览里的孔参数写入目标孔，默认 true' },
        },
        required: ['previewId'],
      },
      risk: 'write',
      highRisk: true,
      impact: () => '将整体替换目标钻孔的回次与分段数据（旧数据被覆盖，不可撤销）',
      handler: async (args) => {
        const rawId = args.previewId;
        const entry = typeof rawId === 'string' ? previews.get(rawId) : undefined;
        if (entry == null) return { error: '预览不存在或已过期：请先调用 preview_import 重新解析文件' };
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        const { preview } = entry;

        const blocked = preview.rows.filter((r) => r.status === 'blocked').length;
        if (blocked > 0) {
          return { error: `预览里有 ${blocked} 行阻断问题，不能导入：先修正文件再重新 preview_import` };
        }

        const templateNo = preview.boreholeNo;
        const matched =
          templateNo != null
            ? (state.boreholes.find((b) => normalizeHoleNo(b.number) === normalizeHoleNo(templateNo)) ?? null)
            : null;
        let targetId: number | null = null;
        let createdHole = false;
        if (matched != null) {
          targetId = matched.id;
        } else if (templateNo == null) {
          const explicit = typeof args.boreholeId === 'number' ? args.boreholeId : null;
          targetId = explicit ?? state.boreholeId;
          if (targetId == null) {
            return { error: '表内没填孔号，且没有指定/选中目标钻孔：请传 boreholeId，或先在左侧选一个钻孔' };
          }
          if (!state.boreholes.some((b) => b.id === targetId)) {
            return { error: `钻孔 id=${targetId} 不在当前项目里` };
          }
        } else {
          if (args.allowCreateHole !== true) {
            return {
              error: `孔号「${templateNo}」在项目内不存在：如确要按该孔号新建并导入，请传 allowCreateHole=true`,
            };
          }
          const newId = await state.createBoreholeFromTemplate(templateNo, preview.holeParams);
          if (newId == null) return { error: '新建钻孔失败（数据库未就绪或没有选中项目？）' };
          targetId = newId;
          createdHole = true;
        }

        const paramCount = Object.values(preview.holeParams).filter((v) => typeof v === 'number').length;
        let wroteParams = 0;
        if (args.writeParams !== false && !createdHole && paramCount > 0) {
          wroteParams = await state.applyTemplateParams(targetId, preview.holeParams);
        }

        const ok = await state.commitImport(preview, entry.fileName, entry.startDepth, targetId);
        if (!ok) return { error: '提交导入失败（没有可用目标孔或数据库未就绪）' };
        previews.delete(rawId as string);
        return {
          ok: true,
          boreholeId: targetId,
          fileName: entry.fileName,
          rowCount: preview.rows.length,
          segmentCount: preview.segments.length,
          createdHole,
          wroteParams,
        };
      },
    },
    {
      name: 'update_segment',
      title: '改一个分段的围岩参数',
      description:
        '修改一个分段（list_segments 的 id）的围岩参数并马上重算该段围岩类别。patch 只带要改的字段：integrityOverride（"auto" 或 完整/较完整/完整性差/较破碎/破碎）、rockType（硬质岩/软质岩）、structureType（结构类型中文名）、hardness（坚硬程度中文名）、homogeneity（均一无软弱夹层/有软弱夹层）、groundwater（"auto" 或 自动（按水位）/无水/有水（渗水）/有水）、caveAngleLt30（"auto"/"yes"/"no"）。参数取中文标签见 list_segments 的返回。',
      params: {
        type: 'object',
        properties: {
          segmentId: { type: 'number', description: '分段 id（list_segments 返回）' },
          boreholeId: { type: 'number', description: '钻孔 id；省略 = 当前选中钻孔' },
          patch: {
            type: 'object',
            description: '只带要改的字段（见工具说明）',
            properties: {
              integrityOverride: { type: 'string', description: '"auto" 或 完整/较完整/完整性差/较破碎/破碎' },
              rockType: { type: 'string', description: '硬质岩 / 软质岩' },
              structureType: { type: 'string', description: '岩体结构类型中文名' },
              hardness: { type: 'string', description: '坚硬程度中文名' },
              homogeneity: { type: 'string', description: '均一无软弱夹层 / 有软弱夹层' },
              groundwater: { type: 'string', description: '"auto" 或 无水 / 有水（渗水）/ 有水' },
              caveAngleLt30: { type: 'string', description: '"auto" / "yes" / "no"' },
            },
            additionalProperties: false,
          },
        },
        required: ['segmentId', 'patch'],
      },
      risk: 'write',
      impact: (args) => `将修改分段 id=${typeof args.segmentId === 'number' ? args.segmentId : '?'} 并重算该段围岩类别`,
      handler: async (args) => {
        const segId = args.segmentId;
        if (typeof segId !== 'number' || !Number.isFinite(segId)) return { error: 'segmentId 必须是数字' };
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        const boreholeId = typeof args.boreholeId === 'number' ? args.boreholeId : state.boreholeId;
        if (boreholeId == null) return { error: '没有指定 boreholeId，当前也没有选中钻孔' };
        const rows = await segmentsFor(deps, state, boreholeId);
        if (rows == null) return { error: `无法读取钻孔 ${boreholeId} 的分段（数据库未就绪或未加载）` };
        const row = rows.find((r) => r.id === segId);
        if (row == null) return { error: `钻孔 ${boreholeId} 里没有分段 id=${segId}` };
        const parsed = parseSegmentPatch(args.patch);
        if ('error' in parsed) return { error: parsed.error };
        const write = buildWriteFor(state, row, parsed.patch);
        await state.saveSegmentEdits([write]);
        return {
          ok: true,
          segmentId: segId,
          boreholeId,
          integrityLevel:
            integrityLevelLabel[write.integrityOverride ?? (row.integrity_level as IntegrityLevel)] ?? '未评定',
          rockClass: classText(write.rockClass),
          basis: write.basis,
        };
      },
    },
    {
      name: 'batch_apply',
      title: '批量应用围岩参数到多个分段',
      description:
        '把一个 patch（规则同 update_segment，但不能改 integrityOverride）批量应用到指定分段（segmentIds）或该孔全部分段（all=true）。只改 patch 里给了的字段，「（不变）」的字段保持各段现状；应用后逐段重算围岩类别并一次保存。',
      params: {
        type: 'object',
        properties: {
          boreholeId: { type: 'number', description: '钻孔 id；省略 = 当前选中钻孔' },
          segmentIds: { type: 'array', items: { type: 'number' }, description: '要改的分段 id 列表' },
          all: { type: 'boolean', description: 'true = 该钻孔全部分段（与 segmentIds 二选一）' },
          patch: {
            type: 'object',
            description: '只带要改的字段：rockType/structureType/hardness/homogeneity/groundwater/caveAngleLt30',
            properties: {
              rockType: { type: 'string' },
              structureType: { type: 'string' },
              hardness: { type: 'string' },
              homogeneity: { type: 'string' },
              groundwater: { type: 'string' },
              caveAngleLt30: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        required: ['patch'],
      },
      risk: 'write',
      impact: (args) =>
        args.all === true
          ? '将批量修改该钻孔全部分段的围岩参数并重算类别'
          : `将批量修改 ${Array.isArray(args.segmentIds) ? args.segmentIds.length : 0} 个分段的围岩参数并重算类别`,
      handler: async (args) => {
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        const boreholeId = typeof args.boreholeId === 'number' ? args.boreholeId : state.boreholeId;
        if (boreholeId == null) return { error: '没有指定 boreholeId，当前也没有选中钻孔' };
        const rows = await segmentsFor(deps, state, boreholeId);
        if (rows == null) return { error: `无法读取钻孔 ${boreholeId} 的分段（数据库未就绪或未加载）` };
        const all = args.all === true;
        const idsRaw = Array.isArray(args.segmentIds) ? args.segmentIds : [];
        const ids = idsRaw.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
        if (!all && ids.length === 0) {
          return { error: '请传 segmentIds（要改哪些段）或 all=true（改该孔全部分段）' };
        }
        const selected = all ? rows : rows.filter((r) => ids.includes(r.id));
        if (selected.length === 0) return { error: '没有匹配到分段：检查 segmentIds 是否属于该钻孔' };
        const parsed = parseSegmentPatch(args.patch);
        if ('error' in parsed) return { error: parsed.error };
        if (parsed.patch.override !== undefined) {
          return { error: 'batch_apply 不支持 integrityOverride：请用 update_segment 逐段改等级' };
        }
        const writes = selected.map((row) => buildWriteFor(state, row, parsed.patch));
        await state.saveSegmentEdits(writes);
        return { ok: true, boreholeId, updated: writes.length };
      },
    },
    {
      name: 'recompute_project',
      title: '一键重算分段判级与围岩类别',
      description:
        '按当前判定表重算本孔（scope="hole"，默认）或全项目（scope="project"）的完整性等级与围岩类别；人工覆盖的段不参与。',
      params: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['hole', 'project'], description: 'hole（默认）= 当前钻孔；project = 全项目' },
        },
      },
      risk: 'write',
      impact: (args) =>
        args.scope === 'project' ? '将重算全项目分段的判级与围岩类别' : '将重算当前钻孔分段的判级与围岩类别',
      handler: async (args) => {
        const raw = args.scope;
        if (raw !== undefined && raw !== 'hole' && raw !== 'project') {
          return { error: "scope 只能是 'hole' 或 'project'" };
        }
        const scope = raw === 'project' ? 'project' : 'hole';
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        const res = await state.regradeSegments(scope);
        if (res == null) return { error: '重算没有执行：当前没有可重算的钻孔（或数据库未就绪）' };
        return { ok: true, scope, ...res };
      },
    },
    {
      name: 'export_report_excel',
      title: '导出成果表 Excel',
      description:
        '把《钻孔围岩分类分段成果表》导出成 xlsx（三个工作表：成果表/说明/统计）。参数：scope（"borehole"=当前孔（默认）|"project"=全项目）、dest（要写的 xlsx 文件绝对路径，必填）。按当前设置里的报表抬头默认与每页行数，签字方式用「打印体」。',
      params: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['borehole', 'project'],
            description: 'borehole（默认）= 当前钻孔；project = 全项目',
          },
          dest: { type: 'string', description: '要写入的 xlsx 绝对路径（必填）' },
        },
        required: ['dest'],
      },
      risk: 'write',
      impact: (args) =>
        `将生成并写入 Excel 文件：${typeof args.dest === 'string' ? args.dest : ''}（${args.scope === 'project' ? '全项目' : '当前钻孔'}）`,
      handler: async (args) => {
        const rawScope = args.scope;
        if (rawScope !== undefined && rawScope !== 'borehole' && rawScope !== 'project') {
          return { error: "scope 只能是 'borehole' 或 'project'" };
        }
        const scope: 'borehole' | 'project' = rawScope === 'project' ? 'project' : 'borehole';
        const dest = typeof args.dest === 'string' ? args.dest.trim() : '';
        if (dest === '') return { error: 'dest 不能为空（要写的 xlsx 绝对路径）' };
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        if (state.projectId == null) return { error: '当前没有选中项目' };
        const project = state.projects.find((p) => p.id === state.projectId) ?? null;
        if (project == null) return { error: '找不到当前项目' };
        const borehole = state.boreholes.find((b) => b.id === state.boreholeId) ?? null;

        let boreholes = state.boreholes;
        let segments: SegmentRow[];
        try {
          if (scope === 'borehole') {
            if (borehole == null) return { error: '当前没有选中钻孔' };
            boreholes = [borehole];
            segments = await deps.listSegments(state.db, borehole.id);
          } else {
            segments = await readProjectSegments(state.db, project.id);
          }
        } catch (ex) {
          return { error: `读取分段失败：${ex instanceof Error ? ex.message : String(ex)}` };
        }

        const [rowsPerPageRaw, headerRaw] = await Promise.all([
          readSetting(state.db, REPORT_ROWS_PER_PAGE_KEY),
          readSetting(state.db, REPORT_HEADER_PREFS_KEY),
        ]);
        const rowsPerPage = parseReportRowsPerPage(rowsPerPageRaw);
        const globals = headerRaw == null ? { ...DEFAULT_REPORT_HEADER_PREFS } : parseReportHeaderPrefs(headerRaw);
        const model = buildReportModel({
          scope,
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
          signMode: 'printed',
        });
        try {
          const bytes = await makeReportWorkbook(model);
          await writeFile(dest, bytes);
          return {
            ok: true,
            dest,
            scope,
            rowCount: model.rows.length,
            bytes: bytes.length,
            rowsPerPage: rowsPerPage || DEFAULT_REPORT_ROWS_PER_PAGE,
          };
        } catch (ex) {
          return { error: `导出失败：${ex instanceof Error ? ex.message : String(ex)}` };
        }
      },
    },
    {
      name: 'backup_now',
      title: '立即备份数据库',
      description:
        '把当前数据库备份成一个单文件（VACUUM INTO，含 WAL 未落盘写入）。参数：dest（可选；备份文件绝对路径 .db）。省略 dest 时写到数据库同目录、文件名 rockcore-备份-<时间戳>.db。',
      params: {
        type: 'object',
        properties: {
          dest: { type: 'string', description: '备份文件绝对路径；省略 = 数据库同目录 + 时间戳文件名' },
        },
      },
      risk: 'write',
      highRisk: true,
      impact: (args) =>
        `将把整个数据库备份成单文件：${typeof args.dest === 'string' && args.dest !== '' ? args.dest : '数据库同目录（时间戳文件名）'}`,
      handler: async (args) => {
        const state = useApp.getState();
        if (state.db == null) return { error: '数据库未就绪' };
        let dest = typeof args.dest === 'string' ? args.dest.trim() : '';
        if (dest === '') {
          const dbPath = state.dbStatus?.dbPath ?? '';
          if (dbPath === '') {
            return { error: '不知道数据库落在哪个目录：请直接传 dest（备份文件绝对路径）' };
          }
          const dir = dbPath.replace(/[\\/][^\\/]*$/, '');
          if (dir === '' || dir === dbPath) {
            return { error: '拿不到数据库所在目录：请直接传 dest（备份文件绝对路径）' };
          }
          dest = `${dir}${dir.includes('\\') ? '\\' : '/'}${suggestBackupName(Date.now())}`;
        }
        try {
          const info = await doBackup(dest);
          await recordBk(state.db, Date.now());
          await state.refreshDbStatus();
          return {
            ok: true,
            dest,
            sizeBytes: info.size_bytes,
            sizeText: formatBytes(info.size_bytes),
            tableCount: info.table_count,
            integrity: info.integrity,
          };
        } catch (ex) {
          return { error: `备份失败：${ex instanceof Error ? ex.message : String(ex)}` };
        }
      },
    },
    {
      name: 'read_source',
      title: '读自进化源码工作副本',
      description:
        '读「自进化工作副本」（source/app 前端源码 + evolve/ 核心）里的文件，或列出可读文件清单。自进化工具只在安装包（release）里可用。参数：path（相对工作副本的路径，如 src/App.tsx；省略=列清单）。',
      params: { type: 'object', properties: { path: { type: 'string' } } },
      risk: 'read',
      handler: async (args) => {
        const runtime = getEvolveRuntime();
        const path = typeof args.path === 'string' ? args.path.trim() : '';
        try {
          if (path === '') {
            const files = await runtime.listSource();
            return { files, note: '用 read_source 带 path 读取内容' };
          }
          const content = await runtime.readSource(path);
          return {
            path,
            content:
              content.length > 20000 ? `${content.slice(0, 20000)}\n…（已截断，共 ${content.length} 字符）` : content,
            length: content.length,
          };
        } catch (ex) {
          return { error: ex instanceof Error ? ex.message : String(ex) };
        }
      },
    },
    {
      name: 'write_source',
      title: '改自进化源码工作副本',
      description:
        '把内容写进「自进化工作副本」（source/app）。只允许工作副本内的相对路径（不能 ../ 或绝对路径）。受保护文件默认拒绝：判定与口径文件 src/engine/integrity.ts、classify.ts、classificationTable.ts、f02Rules.ts、config.ts、enums.ts、statsModel.ts，以及 scripts/perfBaseline.*（黄金哈希计算与基线）与 evolve/src/（自进化核心）。确需改动必须显式传 allowProtected=true 并在说明里写清原因。src/engine/ 下**其余**文件（excelImport 导入解析、segments 分段、reportExport / dxfExport 导出、columnModel 柱状图、sectionModel / holeGeometry / boreholeGeometry 几何、attachmentMatch 照片匹配、perfUtils）可以改，但会逐次确认；其中 excelImport 与 segments 凡改变判定数值都会被 run_guard 的黄金哈希阶段挡下。改完要跑 run_guard 门禁，通过后再 apply_evolution 才会生效。',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对工作副本的路径，如 src/views/ImportView.tsx' },
          content: { type: 'string', description: '文件完整新内容' },
          allowProtected: { type: 'boolean', description: '显式解锁受保护文件（默认拒绝）' },
        },
        required: ['path', 'content'],
      },
      risk: 'write',
      impact: (args) =>
        `将改写工作副本 ${textOf(args, 'path')}（${typeof args.content === 'string' ? args.content.length : 0} 字符）——不会立即生效，需 run_guard + apply_evolution`,
      handler: async (args) => {
        const runtime = getEvolveRuntime();
        const path = typeof args.path === 'string' ? args.path : '';
        const content = typeof args.content === 'string' ? args.content : '';
        try {
          const norm = normalizeRelPath(path);
          if (isProtectedPath(norm) && args.allowProtected !== true) {
            return {
              error: `受保护文件不能直接改：${norm}（判定与口径文件 / 黄金哈希基线 / evolve 核心；src/engine/ 下其余文件不在拦截之列，但会逐次确认；确需改动请传 allowProtected=true 并说明原因）`,
            };
          }
          await runtime.writeSource(path, content);
          return { ok: true, path: norm, length: content.length };
        } catch (ex) {
          return { error: ex instanceof Error ? ex.message : String(ex) };
        }
      },
    },
    {
      name: 'run_guard',
      title: '跑自进化门禁',
      description:
        '对工作副本跑门禁：受保护文件哈希（对照随包基线，只含判定与口径文件）→ tsc 类型检查 → 判定数值黄金哈希（覆盖导入解析、分段、分类、完整性判定、默认参数、枚举）→ 前端构建。任何一步失败即停并返回每步详情。参数：allowProtectedChanges（可选，显式解锁受保护文件改动；默认拦截）。',
      params: { type: 'object', properties: { allowProtectedChanges: { type: 'boolean' } } },
      risk: 'write',
      impact: () => '将在工作副本里运行 tsc / 黄金哈希 / vite 构建（只读源码，不改数据库）',
      handler: async (args) => {
        try {
          const { report } = await getEvolveRuntime().guard(
            args.allowProtectedChanges === true ? { allowProtectedChanges: true } : {},
          );
          return { ok: report.ok, steps: report.steps };
        } catch (ex) {
          return { error: ex instanceof Error ? ex.message : String(ex) };
        }
      },
    },
    {
      name: 'apply_evolution',
      title: '应用前端自进化（门禁→备份→替换 web/→重新载入）',
      description:
        '把工作副本的门禁与部署一次做完：重跑门禁（受保护文件/tsc/黄金哈希/构建）→ 通过才把 source/app/dist 换进 web/（先备份旧 web/ 到 web-backups/<id>）→ 让主窗口重新载入。失败即拒绝生效、不替换。参数：allowProtectedChanges（显式解锁受保护改动）、note（给人看的改动说明）、keepBackups（保留最近几份备份，默认 3）。',
      params: {
        type: 'object',
        properties: {
          allowProtectedChanges: { type: 'boolean' },
          note: { type: 'string' },
          keepBackups: { type: 'number' },
        },
      },
      risk: 'write',
      highRisk: true,
      impact: (args) =>
        `将重跑门禁并把工作副本构建产物替换正在运行的前端 web/（先备份，可一键回滚）${typeof args.note === 'string' && args.note.trim() !== '' ? `；说明：${args.note.trim()}` : ''}`,
      handler: async (args) => {
        const runtime = getEvolveRuntime();
        try {
          const { diff, changedProtected } = await runtime.sourceDiff();
          const allow = args.allowProtectedChanges === true;
          if (changedProtected.length > 0 && !allow) {
            return {
              error: `受保护文件被改动（默认拦截）：${changedProtected.join('，')}；确需改动请传 allowProtectedChanges=true`,
            };
          }
          const { report } = await runtime.guard(allow ? { allowProtectedChanges: true } : {});
          if (!report.ok) return { ok: false, error: '门禁未通过，未替换前端', steps: report.steps };
          const keepRaw = Number(args.keepBackups);
          const keep = Number.isFinite(keepRaw) ? Math.floor(keepRaw) : 3;
          const dep = await runtime.deploy(keep >= 1 ? { keep } : {});
          const url = await runtime.reload();
          return {
            ok: true,
            backupId: dep.backupId,
            bytes: dep.bytes,
            pruned: dep.pruned,
            url,
            diff: {
              added: diff.added,
              removed: diff.removed,
              modified: diff.modified,
              deltaLines: diff.deltaLines,
              files: diff.files.slice(0, 30),
            },
            steps: report.steps,
          };
        } catch (ex) {
          return { error: ex instanceof Error ? ex.message : String(ex) };
        }
      },
    },
    {
      name: 'rollback_evolution',
      title: '回滚前端自进化（切回某个备份）',
      description:
        '把 web/ 换回 web-backups/<backupId> 里的备份并重新载入主窗口（在「自进化」面板能看到备份列表）。参数：backupId（必填，备份 id 如 b1700000000000）。',
      params: {
        type: 'object',
        properties: { backupId: { type: 'string' } },
        required: ['backupId'],
      },
      risk: 'write',
      highRisk: true,
      impact: (args) => `将把正在运行的前端 web/ 换回备份 ${textOf(args, 'backupId')} 并重新载入`,
      handler: async (args) => {
        const backupId = typeof args.backupId === 'string' ? args.backupId.trim() : '';
        if (backupId === '') return { error: 'backupId 必填' };
        try {
          const runtime = getEvolveRuntime();
          await runtime.restore(backupId);
          const url = await runtime.reload();
          return { ok: true, backupId, url };
        } catch (ex) {
          return { error: ex instanceof Error ? ex.message : String(ex) };
        }
      },
    },
    {
      name: 'write_plugin',
      title: '写入/更新一个插件',
      description:
        '把插件（plugin.json 元信息 + main.js 的 ESM 源码）保存到本机插件存储。保存后不会自动启用——用户要在「AI 工作台」抽屉里的「插件」面板点「启用」才会加载（该面板在计划模式下只能浏览，启停删需切到「修改软件」档）。插件只能调用软件的工具（同一套可操作开关/确认/审计），没有文件系统/shell 权限。参数：id（小写字母/数字/_/-）、name、version（x.y.z）、description（可选）、code（main.js 源码：必须 export function activate(ctx){...}，可再 export function deactivate(){}；ctx 提供 callTool(name,args) / registerCommand({id,title,run}) / log(msg)）、permissions（可选字符串数组）、overwrite（已有同名插件时必须 true 才覆盖）。',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id（小写字母/数字/_/-）' },
          name: { type: 'string', description: '插件显示名' },
          version: { type: 'string', description: '版本 x.y.z' },
          description: { type: 'string', description: '一句话说明' },
          code: { type: 'string', description: 'main.js 源码（ESM）' },
          permissions: { type: 'array', items: { type: 'string' }, description: '信息性权限声明' },
          overwrite: { type: 'boolean', description: '已有同名插件时是否覆盖（默认 false）' },
        },
        required: ['id', 'name', 'version', 'code'],
      },
      risk: 'write',
      impact: (args) =>
        `将把插件「${typeof args.name === 'string' ? args.name : ''}」（id ${typeof args.id === 'string' ? args.id : ''}）保存到本机插件存储（不会自动启用，需你在「插件」面板点启用）`,
      handler: async (args) => {
        const id = typeof args.id === 'string' ? args.id.trim() : '';
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        const version = typeof args.version === 'string' ? args.version.trim() : '';
        const description = typeof args.description === 'string' ? args.description : '';
        const permissions = Array.isArray(args.permissions)
          ? args.permissions.filter((x): x is string => typeof x === 'string')
          : undefined;
        const code = typeof args.code === 'string' ? args.code : '';
        const manifest = validatePluginManifest({
          id,
          name,
          version,
          description,
          ...(permissions != null ? { permissions } : {}),
          main: 'main.js',
        });
        if (!manifest.ok) return { error: manifest.error };
        if (code.trim() === '') return { error: 'code 不能为空（main.js 源码）' };
        if (code.length > PLUGIN_MAIN_MAX_CHARS) {
          return { error: `code 过长（>${PLUGIN_MAIN_MAX_CHARS} 字符）` };
        }
        if (!/activate/.test(code)) {
          return { error: '入口源码里没有 activate：需要 export function activate(ctx) {...}' };
        }
        const { getPluginRuntime, pluginSettingsFs } = await import('./evolvePlugins');
        const rt = getPluginRuntime();
        const existing = await rt.list();
        const has = existing.some((p) => p.id === manifest.manifest.id);
        if (has && args.overwrite !== true) {
          return { error: `已有同名插件「${id}」：要覆盖请传 overwrite=true（覆盖后需要重新启用）` };
        }
        if (rt.isEnabled(manifest.manifest.id)) await rt.disable(manifest.manifest.id);
        await pluginSettingsFs.write(
          manifest.manifest.id,
          'plugin.json',
          JSON.stringify({
            id: manifest.manifest.id,
            name: manifest.manifest.name,
            version: manifest.manifest.version,
            description: manifest.manifest.description ?? '',
            permissions: manifest.manifest.permissions ?? [],
            main: 'main.js',
          }),
        );
        await pluginSettingsFs.write(manifest.manifest.id, 'main.js', code);
        return {
          ok: true,
          id: manifest.manifest.id,
          name: manifest.manifest.name,
          version: manifest.manifest.version,
          needEnable: true,
          message: '插件已保存但未启用：请到「AI 工作台」抽屉里的「插件」面板点「启用」（需切到「修改软件」档）。',
        };
      },
    },
    {
      name: 'switch_view',
      title: '切换视图',
      description: `切换当前界面视图（标签页）。可选值：${VIEW_TABS.map((t) => `${t.key}（${t.label}）`).join('、')}。只切界面，不改数据。`,
      params: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: VIEW_TABS.map((t) => t.key),
            description: '视图 key',
          },
        },
        required: ['view'],
      },
      risk: 'read',
      handler: async (args) => {
        const raw = args.view;
        const keys = VIEW_TABS.map((t) => t.key);
        if (typeof raw !== 'string' || !(keys as string[]).includes(raw)) {
          return { error: `view 必须是这些之一：${keys.join(', ')}` };
        }
        useApp.getState().setTab(raw as TabKey);
        const meta = VIEW_TABS.find((t) => t.key === raw);
        return { ok: true, view: raw, label: meta?.label ?? raw };
      },
    },
  ];
}
