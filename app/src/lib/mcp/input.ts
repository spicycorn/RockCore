/**
 * 写类工具的入参归一：只认白名单字段、类型不对就报字段名，绝不"猜"用户想写什么。
 * 附带导入预览的摘要口径（`detail='full'` 才回整份预览）。
 */
import { type BoreholeInput, type ProjectInput } from '../../db/repos';
import { zenithToInclination } from '../../engine/boreholeGeometry';
import { type ImportSegment, type TemplateHoleParams } from '../../engine/excelImport';
import { integrityLevelLabel, rockHardnessLabel, rockStructureLabel, rockTypeLabel } from '../../engine/enums';

// ───────────────────────── 写工具入参归一（测评 P1-03/P1-06） ─────────────────────────
// 契约规则：必填给准、未知字段拒绝（静默忽略=静默写错）、顶角/倾角二选一并换算、
// 可选字符串缺省补空串——与界面表单同一落库口径，AI 与人的写入结果一致。
export const PROJECT_KEYS = [
  'project_number',
  'name',
  'phase',
  'cave_axis_azimuth',
  'survey_unit',
  'compiler',
  'reviewer',
];

export const BOREHOLE_KEYS = [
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

export function asRecord(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('E_PARAM｜input 必须是对象');
  return raw as Record<string, unknown>;
}

export function rejectUnknown(i: Record<string, unknown>, allowed: readonly string[], tool: string): void {
  const bad = Object.keys(i).filter((k) => i[k] !== undefined && !allowed.includes(k));
  if (bad.length > 0) {
    throw new Error(
      `E_PARAM｜${tool} 不认识字段 ${bad.join('、')}；可用字段：${allowed.join('、')}。拼错的字段不会被静默忽略`,
    );
  }
}

export function toNum(v: unknown, field: string): number | null {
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
export const lbl = (table: Record<number, string>, v: unknown): unknown => table[Number(v)] ?? v;

export type SummaryIssueRow = { runNo: number | null; depth: string; messages: string[] };

export type SummarySegment = {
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
export type SummaryRow = {
  status: string;
  runNo: number | null;
  depthStart: number;
  depthEnd: number;
  messages: string[];
};

export type PreviewSummarySource = {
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
