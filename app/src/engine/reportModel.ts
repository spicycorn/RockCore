/**
 * 成果报表的装配层（计划 6）。
 *
 * 这里只管"报表该有什么"：抬头取哪一层的值、逐段行、按厚度的占比、缺项与口径说明。
 * 视图与 Excel 生成器都只消费这里的结构——同一个占比在三个地方各算一次就会分家，
 * 分段页 / 三维 / DXF 的口径必须一致这条老教训，不该在报表上再犯一遍。
 *
 * 不 import db/repos：那会形成 engine→db→engine 的环（repos 反过来要 import engine 判级），
 * 所以段行用本文件声明的最小输入类型，跟 columnModel 同一个做法。
 */

import { IntegrityLevel, integrityLevelLabel, RockClass, rockClassNumeral, rockClassText } from './enums';

// ---------------------------------------------------------------------------
// 抬头偏好：settings 键 report_header_prefs（全局默认那一层）
// ---------------------------------------------------------------------------

export const REPORT_HEADER_PREFS_KEY = 'report_header_prefs';

export interface ReportHeaderPrefs {
  surveyUnit: string;
  compiler: string;
  reviewer: string;
}

export const DEFAULT_REPORT_HEADER_PREFS: ReportHeaderPrefs = { surveyUnit: '', compiler: '', reviewer: '' };

/**
 * 容错解析：坏 JSON、缺字段、字段被写成数字都回落到空串。
 * 抬头是"能空着"的字段，绝不该因为库里存了一句手滑的 JSON 就打不开报表。
 */
export function parseReportHeaderPrefs(raw: string | null | undefined): ReportHeaderPrefs {
  const fallback = { ...DEFAULT_REPORT_HEADER_PREFS };
  if (raw == null || raw.trim() === '') return fallback;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (obj == null || typeof obj !== 'object' || Array.isArray(obj)) return fallback;
  const o = obj as Record<string, unknown>;
  const text = (v: unknown): string =>
    typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
  return {
    surveyUnit: text(o.surveyUnit),
    compiler: text(o.compiler),
    reviewer: text(o.reviewer),
  };
}

export function formatReportHeaderPrefs(p: ReportHeaderPrefs): string {
  return JSON.stringify({ surveyUnit: p.surveyUnit.trim(), compiler: p.compiler.trim(), reviewer: p.reviewer.trim() });
}

// ---------------------------------------------------------------------------
// 抬头三层兜底：项目字段 > 全局默认 > 空串（空串 = 导出后手签）
// ---------------------------------------------------------------------------

export type ReportHeaderField = 'surveyUnit' | 'compiler' | 'reviewer';
export type ReportHeaderSource = 'project' | 'global' | 'blank';

export interface ReportHeader {
  surveyUnit: string;
  compiler: string;
  reviewer: string;
  /** 每个字段各来自哪一层：报表里要能看出"这个编写人名字是谁定的" */
  source: Record<ReportHeaderField, ReportHeaderSource>;
}

/** 项目行里可能带的抬头列（v7 新加，旧库或旧调用点可能没有 → 当没填） */
export interface ReportProjectHeaderSource {
  survey_unit?: string | null;
  compiler?: string | null;
  reviewer?: string | null;
}

const FIELD_TO_COLUMN: Record<ReportHeaderField, keyof ReportProjectHeaderSource> = {
  surveyUnit: 'survey_unit',
  compiler: 'compiler',
  reviewer: 'reviewer',
};

const blank = (): string => '';

/**
 * 三层兜底。判"有没有填"只看 trim 后是否为空串：库里这三列是 DEFAULT ''，
 * 所以"没填"和"填了空"本来就是同一件事，不做区分，也别拿 NULL 当第三种含义。
 */
export function resolveReportHeader(
  project: ReportProjectHeaderSource | null | undefined,
  globals: ReportHeaderPrefs,
): ReportHeader {
  const source = {} as Record<ReportHeaderField, ReportHeaderSource>;
  const value = {} as Omit<ReportHeader, 'source'>;
  for (const field of ['surveyUnit', 'compiler', 'reviewer'] as ReportHeaderField[]) {
    const column = project?.[FIELD_TO_COLUMN[field]];
    const fromProject = typeof column === 'string' ? column.trim() : '';
    const fromGlobal = (globals[field] ?? '').trim();
    if (fromProject !== '') {
      value[field] = fromProject;
      source[field] = 'project';
    } else if (fromGlobal !== '') {
      value[field] = fromGlobal;
      source[field] = 'global';
    } else {
      value[field] = blank();
      source[field] = 'blank';
    }
  }
  return { surveyUnit: value.surveyUnit, compiler: value.compiler, reviewer: value.reviewer, source };
}

/** 签字栏模式：印姓名，或全部留空格供手签 */
export type ReportSignMode = 'printed' | 'blank';

export const REPORT_SIGN_MODE_LABEL: Record<ReportSignMode, string> = {
  printed: '打印姓名',
  blank: '留空手签',
};

/**
 * 打印/预览时每页多少段（settings 键 report.rowsPerPage）。
 * 与全局规则一致：只有下限 1（0 行一页没意义），**不设上限**——
 * 超过纸张能印的行数由视图给出提示，而不是替用户把值夹掉。
 */
export const REPORT_ROWS_PER_PAGE_KEY = 'report.rowsPerPage';
export const DEFAULT_REPORT_ROWS_PER_PAGE = 22;

export function parseReportRowsPerPage(raw: string | null | undefined): number {
  if (raw == null || raw.trim() === '') return DEFAULT_REPORT_ROWS_PER_PAGE;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_REPORT_ROWS_PER_PAGE;
  const v = Math.floor(n);
  return v < 1 ? DEFAULT_REPORT_ROWS_PER_PAGE : v;
}

// ---------------------------------------------------------------------------
// 输入
// ---------------------------------------------------------------------------

export interface ReportSegmentInput {
  borehole_id: number;
  seq: number;
  depth_start: number;
  depth_end: number;
  thickness_m: number;
  rock_class: number | null;
  integrity_level: number;
  integrity_override: number | null;
  rqd: number;
  spacing_cm: number;
  total_pieces: number;
  run_count: number;
  /** 人工拆段/合并的溯源（v6 列），报表里作为备注带上 */
  adjust_note: string | null;
}

export interface ReportBoreholeInput {
  id: number;
  number: string;
  total_depth: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_elevation: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
}

export interface ReportProjectInput extends ReportProjectHeaderSource {
  project_number: string;
  name: string;
  phase: string;
}

export interface ReportSource {
  /** 范围：本孔 / 本项目 */
  scope: 'borehole' | 'project';
  project: ReportProjectInput | null;
  /** 全局抬头默认（settings 已解析好的那一层） */
  globals: ReportHeaderPrefs;
  boreholes: readonly ReportBoreholeInput[];
  /** 范围内的全部分段：项目范围必须一次查回，禁止在循环里逐孔查（N+1） */
  segments: readonly ReportSegmentInput[];
  generatedAt: string;
  signMode: ReportSignMode;
}

// ---------------------------------------------------------------------------
// 输出结构
// ---------------------------------------------------------------------------

export interface ReportRow {
  boreholeId: number;
  boreholeNumber: string;
  seq: number;
  depthStart: number;
  depthEnd: number;
  thicknessM: number;
  /** 未分类时是「未分类」，不是空串——表里要一眼看得出是没分类而不是漏印 */
  classLabel: string;
  classNumeral: string;
  classKey: number | null;
  integrityLabel: string;
  integrityLevel: number;
  /** 完整性来自人工覆盖：报表上必须标出来，否则看图的人以为软件判的 */
  overridden: boolean;
  rqd: number;
  spacingCm: number;
  totalPieces: number;
  runCount: number;
  note: string;
}

export interface ReportShare {
  /** 分组键：类别用枚举值字符串，未分类用 'unclassified' */
  key: string;
  label: string;
  thicknessM: number;
  sharePct: number;
}

export interface ReportBoreholeBlock {
  id: number;
  number: string;
  /** 孔深：优先库里的孔深，缺了用 Σ段厚顶上并在缺项里点名 */
  depthM: number;
  depthFromDb: boolean;
  segmentCount: number;
  thicknessM: number;
  lines: { label: string; value: string }[];
}

export interface ReportModel {
  scope: 'borehole' | 'project';
  title: string;
  generatedAt: string;
  signMode: ReportSignMode;
  header: ReportHeader;
  projectLines: { label: string; value: string }[];
  boreholes: ReportBoreholeBlock[];
  rows: ReportRow[];
  classShares: ReportShare[];
  integrityShares: ReportShare[];
  totals: { boreholeCount: number; segmentCount: number; thicknessM: number };
  unclassified: { count: number; thicknessM: number; sharePct: number };
  /** 交付前要人看一眼的问题（缺孔深、未分类段、没填抬头…） */
  missing: string[];
  /** 口径说明页的内容：第三个工作表原样印这些行 */
  notes: string[];
}

export const REPORT_TITLE = '钻孔围岩分类分段成果表';

// ---------------------------------------------------------------------------
// 装配
// ---------------------------------------------------------------------------

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 与 repos.finalIntegrityLevel 同一口径：人工覆盖优先于自动判级 */
function finalLevel(row: ReportSegmentInput): number {
  return row.integrity_override ?? row.integrity_level;
}

const num = (v: number | null, digits = 2): string => (v == null || !Number.isFinite(v) ? '' : v.toFixed(digits));

const fmt = (v: number | null, suffix = ''): string => {
  const t = num(v);
  return t === '' ? '未填' : `${t}${suffix}`;
};

function boreholeLines(b: ReportBoreholeInput, depthM: number): { label: string; value: string }[] {
  return [
    { label: '孔号', value: b.number },
    { label: '孔深 (m)', value: fmt(depthM) },
    { label: '孔口高程 (m)', value: fmt(b.orifice_elevation) },
    {
      label: '孔口坐标 X / Y (m)',
      value: b.orifice_x == null && b.orifice_y == null ? '未填' : `${num(b.orifice_x)}, ${num(b.orifice_y)}`,
    },
    { label: '地下水埋深 (m)', value: fmt(b.groundwater_depth) },
    {
      label: '方位角 / 倾角 (°)',
      value:
        b.azimuth == null && b.inclination_angle == null ? '未填' : `${num(b.azimuth)} / ${num(b.inclination_angle)}`,
    },
  ];
}

/** 按厚度加权的占比；总厚为 0（空项目、空孔）时一律 0，不除零 */
function sharesOf(
  rows: readonly ReportRow[],
  totalThickness: number,
  keyOf: (r: ReportRow) => { key: string; label: string },
): ReportShare[] {
  const acc = new Map<string, { label: string; thicknessM: number }>();
  for (const r of rows) {
    const k = keyOf(r);
    const cur = acc.get(k.key) ?? { label: k.label, thicknessM: 0 };
    cur.thicknessM += r.thicknessM;
    acc.set(k.key, cur);
  }
  const out: ReportShare[] = [];
  for (const [key, v] of acc) {
    out.push({
      key,
      label: v.label,
      thicknessM: round2(v.thicknessM),
      sharePct: totalThickness > 0 ? round2((v.thicknessM / totalThickness) * 100) : 0,
    });
  }
  // 未分类永远排在最后：它是"另有情况"，不是一类围岩
  return out.sort((a, b) =>
    a.key === 'unclassified' ? 1 : b.key === 'unclassified' ? -1 : a.label.localeCompare(b.label, 'zh-CN'),
  );
}

export function buildReportModel(src: ReportSource): ReportModel {
  const header = resolveReportHeader(src.project, src.globals);
  const missing: string[] = [];

  const byBorehole = new Map<number, ReportSegmentInput[]>();
  for (const s of src.segments) {
    const list = byBorehole.get(s.borehole_id);
    if (list == null) byBorehole.set(s.borehole_id, [s]);
    else list.push(s);
  }

  const rows: ReportRow[] = [];
  const blocks: ReportBoreholeBlock[] = [];

  for (const b of src.boreholes) {
    const segs = (byBorehole.get(b.id) ?? []).slice().sort((x, y) => x.depth_start - y.depth_start);
    const thicknessM = segs.reduce((a, s) => a + s.thickness_m, 0);
    const depthFromDb = b.total_depth != null && Number.isFinite(b.total_depth);
    const depthM = depthFromDb ? (b.total_depth as number) : thicknessM;
    if (!depthFromDb && segs.length > 0) {
      missing.push(`${b.number}：库里没有孔深，表头按 Σ段厚 ${thicknessM.toFixed(2)}m 代填，请核对`);
    }
    if (segs.length === 0) missing.push(`${b.number}：本范围内没有分段，表里不会出现该孔`);

    blocks.push({
      id: b.id,
      number: b.number,
      depthM: round2(depthM),
      depthFromDb,
      segmentCount: segs.length,
      thicknessM: round2(thicknessM),
      lines: boreholeLines(b, depthM),
    });

    for (const s of segs) {
      const lvl = finalLevel(s);
      rows.push({
        boreholeId: b.id,
        boreholeNumber: b.number,
        seq: s.seq,
        depthStart: round2(s.depth_start),
        depthEnd: round2(s.depth_end),
        thicknessM: round2(s.thickness_m),
        classLabel: s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass),
        classNumeral: s.rock_class == null ? '' : rockClassNumeral(s.rock_class as RockClass),
        classKey: s.rock_class,
        integrityLabel: integrityLevelLabel[lvl as IntegrityLevel] ?? `等级 ${lvl}`,
        integrityLevel: lvl,
        overridden: s.integrity_override != null,
        rqd: s.rqd,
        spacingCm: s.spacing_cm,
        totalPieces: s.total_pieces,
        runCount: s.run_count,
        note: s.adjust_note ?? '',
      });
    }
  }

  const totalThickness = rows.reduce((a, r) => a + r.thicknessM, 0);
  const classShares = sharesOf(rows, totalThickness, (r) =>
    r.classKey == null
      ? { key: 'unclassified', label: '未分类' }
      : {
          key: `class-${r.classKey}`,
          label: `${rockClassNumeral(r.classKey as RockClass)} ${rockClassText(r.classKey as RockClass)}`,
        },
  );
  const integrityShares = sharesOf(rows, totalThickness, (r) => {
    // 两边都收成裸 number 再比：r.integrityLevel 是数据层带出来的整数，直接和枚举比会被判成
    // "跨枚举比较"；这里要的正是"是不是未知档"，判据一字未动，键值也与原来完全相同
    const level: number = r.integrityLevel;
    const unknownLevel: number = IntegrityLevel.Unknown;
    return { key: level === unknownLevel ? 'unclassified' : `integrity-${level}`, label: r.integrityLabel };
  });

  const unclassifiedRows = rows.filter((r) => r.classKey == null);
  const unclassifiedThickness = unclassifiedRows.reduce((a, r) => a + r.thicknessM, 0);
  if (unclassifiedRows.length > 0) {
    const where = unclassifiedRows
      .slice(0, 3)
      .map((r) => `${r.boreholeNumber} 第 ${r.seq} 段`)
      .join('、');
    const more = unclassifiedRows.length > 3 ? ' 等' : '';
    missing.push(
      `未分类 ${unclassifiedRows.length} 段（共 ${unclassifiedThickness.toFixed(2)}m）：${where}${more}——分类前类别占比不含这些段，交付前请到分段页补齐`,
    );
  }
  if (header.source.surveyUnit === 'blank')
    missing.push('勘察单位：项目字段与全局默认都没填，表头该格留空，打印后手填');
  if (src.signMode === 'printed' && header.compiler === '' && header.reviewer === '') {
    missing.push('签字栏选了「打印姓名」，但编写与审核都取不到值：表尾会留空，或改用「留空手签」');
  }

  return {
    scope: src.scope,
    title: REPORT_TITLE,
    generatedAt: src.generatedAt,
    signMode: src.signMode,
    header,
    projectLines: [
      { label: '工程名称', value: src.project?.name ?? '' },
      { label: '工程编号', value: src.project?.project_number ?? '' },
      { label: '勘察阶段', value: src.project?.phase ?? '' },
      { label: '勘察单位', value: header.surveyUnit },
      {
        label: '范围',
        value: src.scope === 'project' ? `本项目（${blocks.length} 个钻孔）` : `单孔（${blocks[0]?.number ?? ''}）`,
      },
      { label: '成果日期', value: src.generatedAt },
    ],
    boreholes: blocks,
    rows,
    classShares,
    integrityShares,
    totals: { boreholeCount: blocks.length, segmentCount: rows.length, thicknessM: round2(totalThickness) },
    unclassified: {
      count: unclassifiedRows.length,
      thicknessM: round2(unclassifiedThickness),
      sharePct: totalThickness > 0 ? round2((unclassifiedThickness / totalThickness) * 100) : 0,
    },
    missing,
    notes: [
      `分类依据：DL/T 5894-2025 表 F.0.2「围岩初步分类」；完整程度依据同表 F.0.4，等级由软件按分段参数自动判定。`,
      '占比一律按**段厚度加权**，不是段数平均：一段 0.3m 的岩体不该和一段 8m 的岩体占同样的比例。',
      '未分类段单独统计，不计入围岩类别占比；本表的「未分类」是"还没判"，不是"某一类围岩"。',
      '完整性等级带「人工」标注的段，是分段页上人工覆盖过完整程度的段——那是人判的，软件不改写。',
      '本软件不录入岩性，故本表不设岩性列：成图与统计口径都是围岩类别 + 完整程度 + RQD + 分段。',
      '分段是解释层：原始回次记录永不修改。人工拆段/合并过的段带溯源备注，另存专用列，不会被保存分类覆盖。',
      '未记录区间（回次之间的间隙、孔底以深）不插值、不猜性质，因此不会在表中出现为某一段。',
      '抬头三格（勘察单位 / 编写 / 审核）按「项目字段 > 全局默认 > 留空」取值；留空即请打印后手签。',
    ],
  };
}
