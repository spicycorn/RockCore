/**
 * 数据访问层：全部 SQL 集中在这里，UI 不写 SQL。
 * 只依赖最小 Sql 接口（database.ts 把 Rust 命令 db_execute/db_select/db_transaction 适配到它），
 * 便于将来在测试里注入替身。
 */

import type { ImportRow, ImportSegment, TemplateHoleParams } from '../engine/excelImport';
import { autoGroundwater, boreholeCaveAngle } from '../engine/boreholeGeometry';
import { classifySegments, type ClassifiableSegment, type SegmentF02 } from '../engine/classify';
import type { RockSpecificationConfig } from '../engine/config';
import { judgeIntegrity } from '../engine/integrity';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../engine/enums';

export interface Sql {
  execute(sql: string, bind?: unknown[]): Promise<unknown>;
  select<T>(sql: string, bind?: unknown[]): Promise<T[]>;
  /**
   * 单事务执行一组语句（Rust 端单连接全程持锁，事务之间不可能交错）。
   * 返回最后一条 INSERT 的自增 id；无 INSERT 时为 0。
   */
  transaction(statements: { sql: string; params?: unknown[] }[]): Promise<number>;
}

/**
 * 事务执行一组语句：整组原子提交，任一失败整体回滚并抛出原始错误。
 * 事务控制（BEGIN/COMMIT）由 Rust 端 db_transaction 负责，JS 层永远发不出裸 BEGIN，
 * "cannot start a transaction within a transaction" 这类问题在结构上不可能再发生。
 */
export async function runOps(db: Sql, ops: { query: string; values?: unknown[] }[]): Promise<void> {
  if (ops.length === 0) return;
  await db.transaction(ops.map((op) => ({ sql: op.query, params: op.values ?? [] })));
}

/** 从 execute 返回值取自增主键（db_execute 返回 { lastInsertId, rowsAffected }） */
function lastId(res: unknown): number {
  if (typeof res === 'number') return res;
  const v = (res as { lastInsertId?: unknown } | null)?.lastInsertId;
  return Number(v ?? 0);
}

// ---------------------------------------------------------------------------
// 行类型（与 schema.ts 列一一对应）
// ---------------------------------------------------------------------------

export interface ProjectRow {
  id: number;
  project_number: string;
  name: string;
  phase: string;
  cave_axis_azimuth: number | null;
  /** 报表抬头三列（v7）：留空 = 走全局默认，不代表"这里就该空着" */
  survey_unit: string;
  compiler: string;
  reviewer: string;
  created_at: string;
}

export interface BoreholeRow {
  id: number;
  project_id: number;
  number: string;
  orifice_elevation: number | null;
  total_depth: number | null;
  /** 测量深度：仅作与 Σ回次进尺 核对的参考，不参与出图 */
  measured_depth: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_z: number | null;
}

export interface BatchRow {
  id: number;
  borehole_id: number;
  file_name: string;
  imported_at: string;
  start_depth: number;
  run_count: number;
}

export interface RunStatRow {
  id: number;
  batch_id: number;
  run_no: number;
  part_index: number;
  part_total: number;
  depth_start: number;
  depth_end: number;
  run_length_m: number;
  run_total_length_m: number;
  frag_count: number | null;
  frag_length_cm: number | null;
  pieces: string;
  total_pieces: number;
  joint_count: number;
  rqd: number;
  avg_spacing_cm: number;
  /** 取芯率（%）；v2 及更早的旧数据行为 null */
  recovery: number | null;
  /** 1 = 破碎段（v13 模板「长度，破碎」记录）；旧数据为 0 */
  broken: number;
}

export interface SegmentRow {
  id: number;
  borehole_id: number;
  batch_id: number;
  seq: number;
  depth_start: number;
  depth_end: number;
  thickness_m: number;
  run_count: number;
  total_pieces: number;
  spacing_cm: number;
  rqd: number;
  integrity_level: number;
  integrity_override: number | null;
  rock_type: number;
  structure_type: number;
  hardness: number;
  homogeneity: number;
  groundwater: number;
  cave_angle_lt30: number | null;
  rock_class: number | null;
  basis: string | null;
  /** 判定时的表 F.0.2 方案名（v9 专用列）；NULL = 改造前判的或还没判过 */
  f02_profile: string | null;
  /** 人工拆分/合并的溯源说明（v6 专用列）；分类保存不会覆盖它 */
  adjust_note: string | null;
  updated_at: string;
}

/** 段的最终完整性等级：用户覆盖优先于自动判级 */
export function finalIntegrityLevel(row: SegmentRow): IntegrityLevel {
  return (row.integrity_override ?? row.integrity_level) as IntegrityLevel;
}

/** 段的 F.0.2 参数（编辑器/分类共用） */
export function segmentF02(row: SegmentRow) {
  return {
    rockType: row.rock_type as RockType,
    structureType: row.structure_type as RockStructureType,
    hardnessLevel: row.hardness as RockHardnessLevel,
    homogeneity: row.homogeneity as RockHomogeneity,
    groundwater: row.groundwater as GroundwaterCondition,
    caveAxisAngleLessThan30: row.cave_angle_lt30 == null ? null : row.cave_angle_lt30 === 1,
  };
}

/**
 * 生效 F.0.2 参数：库存覆盖值优先；
 * 地下水（0=自动）按 水位埋深+倾角+段底深度 判定，洞轴夹角（null=自动）按
 * 孔方位角+倾角+项目洞轴线方位角 计算。数据不足时保持未定，绝不伪造。
 */
export function effectiveF02(
  row: SegmentRow,
  borehole: BoreholeRow | null,
  project: ProjectRow | null,
  caveAngleThreshold = 30,
) {
  const base = segmentF02(row);
  let groundwater = base.groundwater;
  if (groundwater === GroundwaterCondition.NotSet) {
    const auto = autoGroundwater(
      row.depth_end,
      borehole?.inclination_angle ?? null,
      borehole?.groundwater_depth ?? null,
    );
    groundwater =
      auto == null ? GroundwaterCondition.NotSet : auto ? GroundwaterCondition.Wet : GroundwaterCondition.Dry;
  }
  const caveAxisAngleLessThan30 =
    base.caveAxisAngleLessThan30 ??
    (() => {
      const angle = boreholeCaveAngle(
        borehole?.azimuth ?? null,
        borehole?.inclination_angle ?? null,
        project?.cave_axis_azimuth ?? null,
      );
      return angle == null ? null : angle < caveAngleThreshold;
    })();
  return { ...base, groundwater, caveAxisAngleLessThan30 };
}

// ---------------------------------------------------------------------------
// 项目 / 钻孔
// ---------------------------------------------------------------------------

export interface ProjectInput {
  project_number: string;
  name: string;
  phase: string;
  cave_axis_azimuth: number | null;
  /** 报表抬头三列：可省略（旧调用点不必一起改），落库时空串 */
  survey_unit?: string;
  compiler?: string;
  reviewer?: string;
}

export async function listProjects(db: Sql): Promise<ProjectRow[]> {
  return db.select<ProjectRow>('SELECT * FROM projects ORDER BY id DESC');
}

export async function createProject(db: Sql, p: ProjectInput): Promise<number> {
  const res = await db.execute(
    'INSERT INTO projects (project_number, name, phase, cave_axis_azimuth, survey_unit, compiler, reviewer, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
    [
      p.project_number,
      p.name,
      p.phase,
      p.cave_axis_azimuth,
      p.survey_unit ?? '',
      p.compiler ?? '',
      p.reviewer ?? '',
      new Date().toISOString(),
    ],
  );
  return lastId(res);
}

export async function updateProject(db: Sql, id: number, p: ProjectInput): Promise<void> {
  await db.execute(
    'UPDATE projects SET project_number = ?1, name = ?2, phase = ?3, cave_axis_azimuth = ?4, survey_unit = ?5, compiler = ?6, reviewer = ?7 WHERE id = ?8',
    [
      p.project_number,
      p.name,
      p.phase,
      p.cave_axis_azimuth,
      p.survey_unit ?? '',
      p.compiler ?? '',
      p.reviewer ?? '',
      id,
    ],
  );
}

export async function deleteProject(db: Sql, id: number): Promise<void> {
  // 显式级联（不依赖 PRAGMA foreign_keys 在连接池下的表现）
  await runOps(db, [
    {
      query: 'DELETE FROM attachments WHERE borehole_id IN (SELECT id FROM boreholes WHERE project_id = ?1)',
      values: [id],
    },
    {
      query: 'DELETE FROM segments WHERE borehole_id IN (SELECT id FROM boreholes WHERE project_id = ?1)',
      values: [id],
    },
    {
      query:
        'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id IN (SELECT id FROM boreholes WHERE project_id = ?1))',
      values: [id],
    },
    {
      query: 'DELETE FROM import_batches WHERE borehole_id IN (SELECT id FROM boreholes WHERE project_id = ?1)',
      values: [id],
    },
    {
      query: 'DELETE FROM profile_boundaries WHERE line_id IN (SELECT id FROM profile_lines WHERE project_id = ?1)',
      values: [id],
    },
    { query: 'DELETE FROM profile_lines WHERE project_id = ?1', values: [id] },
    { query: 'DELETE FROM boreholes WHERE project_id = ?1', values: [id] },
    { query: 'DELETE FROM projects WHERE id = ?1', values: [id] },
  ]);
}

// ---------------------------------------------------------------------------
// 剖面线与人工圈定的地层界线（计划 7）
//
// 这两张表只存"人画出来的几何"。软件不做地层推断，所以每条线都带 created_at /
// updated_at：图上任何一条界线都能说清是谁在哪一次画的，改过也留得下时间。
// ---------------------------------------------------------------------------

/**
 * 点。同一个形状用在两处，**坐标空间不同，别再混**：
 * · profile_lines.polyline_json：平面坐标（米），与 boreholes.orifice_x / orifice_y 同一系，
 *   它决定哪些孔进剖面、每孔里程多少；
 * · profile_boundaries.points_json：**剖面图坐标**——x = 沿剖面线的里程（米），
 *   y = 高程（米）。地层界线必须画在剖面上才有地质含义（横里程纵高程），
 *   在平面上圈一条线铺到剖面里只剩"某个里程有界"，深度信息是空的。
 */
export interface ProfilePoint {
  x: number;
  y: number;
}

/** polyline = 一条分界折线（地层、风化界、断层面）；polygon = 圈定一块范围（风化囊、破碎带） */
export type ProfileBoundaryKind = 'polyline' | 'polygon';

export interface ProfileLineRow {
  id: number;
  project_id: number;
  name: string;
  polyline_json: string;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface ProfileBoundaryRow {
  id: number;
  line_id: number;
  kind: string;
  points_json: string;
  note: string;
  created_at: string;
  updated_at: string;
}

/**
 * 解析库里存的点列。坏 JSON、少点数一律抛错：
 * 剖面线和界线是人工成果，画不出来就要明说，绝不画半条线让人以为地层到这儿断了。
 */
export function parseProfilePoints(raw: string, min = 2): ProfilePoint[] {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error('几何数据不是合法 JSON（这条线读不出来，请重新画或删掉）');
  }
  if (!Array.isArray(obj)) throw new Error('几何数据不是点列');
  const pts = obj.filter(
    (p): p is ProfilePoint =>
      p != null &&
      typeof p === 'object' &&
      Number.isFinite((p as ProfilePoint).x) &&
      Number.isFinite((p as ProfilePoint).y),
  );
  if (pts.length < min) throw new Error(`这条线至少要 ${min} 个点，实际只有 ${pts.length} 个`);
  return pts.map((p) => ({ x: p.x, y: p.y }));
}

export function formatProfilePoints(points: readonly ProfilePoint[]): string {
  return JSON.stringify(points.map((p) => ({ x: p.x, y: p.y })));
}

export async function listProfileLines(db: Sql, projectId: number): Promise<ProfileLineRow[]> {
  return db.select<ProfileLineRow>('SELECT * FROM profile_lines WHERE project_id = ?1 ORDER BY name', [projectId]);
}

export async function createProfileLine(
  db: Sql,
  projectId: number,
  name: string,
  points: readonly ProfilePoint[],
  note = '',
): Promise<number> {
  const now = new Date().toISOString();
  const res = await db.execute(
    'INSERT INTO profile_lines (project_id, name, polyline_json, note, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    [projectId, name, formatProfilePoints(points), note, now, now],
  );
  return lastId(res);
}

/** 想改什么传什么；updated_at 一定跟着动，界面上要能看出这条线今天被谁改过 */
export async function updateProfileLine(
  db: Sql,
  id: number,
  patch: { name?: string; points?: readonly ProfilePoint[]; note?: string },
): Promise<void> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.name != null) {
    sets.push(`name = ?${vals.length + 1}`);
    vals.push(patch.name);
  }
  if (patch.points != null) {
    sets.push(`polyline_json = ?${vals.length + 1}`);
    vals.push(formatProfilePoints(patch.points));
  }
  if (patch.note != null) {
    sets.push(`note = ?${vals.length + 1}`);
    vals.push(patch.note);
  }
  sets.push(`updated_at = ?${vals.length + 1}`);
  vals.push(new Date().toISOString());
  vals.push(id);
  await db.execute(`UPDATE profile_lines SET ${sets.join(', ')} WHERE id = ?${vals.length}`, vals);
}

export async function deleteProfileLine(db: Sql, id: number): Promise<void> {
  // 与其它删除一样显式级联：不赌 PRAGMA foreign_keys 在哪条连接上生效
  await runOps(db, [
    { query: 'DELETE FROM profile_boundaries WHERE line_id = ?1', values: [id] },
    { query: 'DELETE FROM profile_lines WHERE id = ?1', values: [id] },
  ]);
}

export async function listProfileBoundaries(db: Sql, lineId: number): Promise<ProfileBoundaryRow[]> {
  return db.select<ProfileBoundaryRow>('SELECT * FROM profile_boundaries WHERE line_id = ?1 ORDER BY id', [lineId]);
}

export async function createProfileBoundary(
  db: Sql,
  lineId: number,
  kind: ProfileBoundaryKind,
  points: readonly ProfilePoint[],
  note = '',
): Promise<number> {
  const now = new Date().toISOString();
  const res = await db.execute(
    'INSERT INTO profile_boundaries (line_id, kind, points_json, note, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    [lineId, kind, formatProfilePoints(points), note, now, now],
  );
  return lastId(res);
}

export async function updateProfileBoundary(
  db: Sql,
  id: number,
  patch: { kind?: ProfileBoundaryKind; points?: readonly ProfilePoint[]; note?: string },
): Promise<void> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.kind != null) {
    sets.push(`kind = ?${vals.length + 1}`);
    vals.push(patch.kind);
  }
  if (patch.points != null) {
    sets.push(`points_json = ?${vals.length + 1}`);
    vals.push(formatProfilePoints(patch.points));
  }
  if (patch.note != null) {
    sets.push(`note = ?${vals.length + 1}`);
    vals.push(patch.note);
  }
  sets.push(`updated_at = ?${vals.length + 1}`);
  vals.push(new Date().toISOString());
  vals.push(id);
  await db.execute(`UPDATE profile_boundaries SET ${sets.join(', ')} WHERE id = ?${vals.length}`, vals);
}

export async function deleteProfileBoundary(db: Sql, id: number): Promise<void> {
  await db.execute('DELETE FROM profile_boundaries WHERE id = ?1', [id]);
}

export interface BoreholeInput {
  number: string;
  orifice_elevation: number | null;
  total_depth: number | null;
  measured_depth: number | null;
  groundwater_depth: number | null;
  azimuth: number | null;
  inclination_angle: number | null;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_z: number | null;
}

export async function listBoreholes(db: Sql, projectId: number): Promise<BoreholeRow[]> {
  return db.select<BoreholeRow>('SELECT * FROM boreholes WHERE project_id = ?1 ORDER BY number', [projectId]);
}

export async function createBorehole(db: Sql, projectId: number, b: BoreholeInput): Promise<number> {
  const res = await db.execute(
    `INSERT INTO boreholes (project_id, number, orifice_elevation, total_depth, measured_depth, groundwater_depth,
       azimuth, inclination_angle, orifice_x, orifice_y, orifice_z)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    [
      projectId,
      b.number,
      b.orifice_elevation,
      b.total_depth,
      b.measured_depth,
      b.groundwater_depth,
      b.azimuth,
      b.inclination_angle,
      b.orifice_x,
      b.orifice_y,
      b.orifice_z,
    ],
  );
  return lastId(res);
}

export async function updateBorehole(db: Sql, id: number, b: BoreholeInput): Promise<void> {
  await db.execute(
    `UPDATE boreholes SET number = ?1, orifice_elevation = ?2, total_depth = ?3, measured_depth = ?4, groundwater_depth = ?5,
       azimuth = ?6, inclination_angle = ?7, orifice_x = ?8, orifice_y = ?9, orifice_z = ?10
     WHERE id = ?11`,
    [
      b.number,
      b.orifice_elevation,
      b.total_depth,
      b.measured_depth,
      b.groundwater_depth,
      b.azimuth,
      b.inclination_angle,
      b.orifice_x,
      b.orifice_y,
      b.orifice_z,
      id,
    ],
  );
}

/** 模板参数区允许写入的孔参数列（白名单：拼 SQL 时只认这些列名） */
/**
 * 模板参数区字段 → 数据库列（v14 参数区落库的唯一映射处，单孔与批量共用）。
 * 库里存倾角、界面按天顶角显示，所以 dip → inclination_angle 不做换算。
 * 没填的字段映射成 null，交给 updateBoreholeParams 跳过（空值不覆盖库里已有值）。
 */
export function templateParamsToPatch(p: TemplateHoleParams): BoreholeParamPatch {
  return {
    orifice_x: p.collarX ?? null,
    orifice_y: p.collarY ?? null,
    orifice_elevation: p.collarElev ?? null,
    groundwater_depth: p.waterDepth ?? null,
    azimuth: p.azimuth ?? null,
    inclination_angle: p.dip ?? null,
    measured_depth: p.measuredDepth ?? null,
  };
}

const BOREHOLE_PARAM_COLUMNS = [
  'orifice_x',
  'orifice_y',
  'orifice_elevation',
  'groundwater_depth',
  'azimuth',
  'inclination_angle',
  'measured_depth',
] as const;

export type BoreholeParamColumn = (typeof BOREHOLE_PARAM_COLUMNS)[number];
/** 只包含模板里真正填了数值的字段；没填的字段不出现在这里 */
export type BoreholeParamPatch = Partial<Record<BoreholeParamColumn, number | null>>;

/**
 * 按字段补丁更新孔参数（v14 参数区落库用）。
 *
 * 与 updateBorehole 的区别是**这里只做「有值才写」**：模板第 1 行空着的字段不会进 patch，
 * 因此不会把库里已有的坐标/水位清空——现场只填了水位和倾角时，办公室补过的孔口X/Y 必须原样留着。
 * 返回实际写入的字段数（0 = 什么都没写，调用方可据此提示）。
 */
export async function updateBoreholeParams(db: Sql, id: number, patch: BoreholeParamPatch): Promise<number> {
  const sets: string[] = [];
  const vals: Array<number | string> = [];
  for (const col of BOREHOLE_PARAM_COLUMNS) {
    const v = patch[col];
    if (v == null) continue;
    sets.push(`${col} = ?${vals.length + 1}`);
    vals.push(v);
  }
  if (sets.length === 0) return 0;
  vals.push(id);
  await db.execute(`UPDATE boreholes SET ${sets.join(', ')} WHERE id = ?${vals.length}`, vals);
  return sets.length;
}

export async function deleteBorehole(db: Sql, id: number): Promise<void> {
  await runOps(db, [
    { query: 'DELETE FROM attachments WHERE borehole_id = ?1', values: [id] },
    { query: 'DELETE FROM segments WHERE borehole_id = ?1', values: [id] },
    {
      query: 'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id = ?1)',
      values: [id],
    },
    { query: 'DELETE FROM import_batches WHERE borehole_id = ?1', values: [id] },
    { query: 'DELETE FROM boreholes WHERE id = ?1', values: [id] },
  ]);
}

// ---------------------------------------------------------------------------
// 导入落库（同钻孔旧批次整体替换，对齐 1.x 语义）
// ---------------------------------------------------------------------------

export interface ImportBatchInput {
  fileName: string;
  startDepth: number;
  runCount: number;
}

/**
 * 导入落库：同钻孔旧批次整体替换（对齐 1.x 语义）。
 * 事务一：删旧数据 + 插新批次（原子替换，取回 batchId）；
 * 事务二：批次明细（回次统计 + 完整性分段）。
 */
export async function saveImport(
  db: Sql,
  boreholeId: number,
  batch: ImportBatchInput,
  rows: readonly ImportRow[],
  segments: readonly ImportSegment[],
): Promise<number> {
  // 孔深 = 起始深度 + Σ回次进尺（出图深度一律以进尺为准，测量深度仅核对）
  const autoTotalDepth =
    batch.startDepth +
    rows.reduce((a, r) => (r.runNo != null && (r.runLengthM ?? 0) > 0 ? a + (r.runLengthM ?? 0) : a), 0);
  const batchId = await db.transaction([
    { sql: 'DELETE FROM segments WHERE borehole_id = ?1', params: [boreholeId] },
    {
      sql: 'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id = ?1)',
      params: [boreholeId],
    },
    { sql: 'DELETE FROM import_batches WHERE borehole_id = ?1', params: [boreholeId] },
    {
      sql: `INSERT INTO import_batches (borehole_id, file_name, imported_at, start_depth, run_count)
            VALUES (?1, ?2, ?3, ?4, ?5)`,
      params: [boreholeId, batch.fileName, new Date().toISOString(), batch.startDepth, batch.runCount],
    },
    { sql: 'UPDATE boreholes SET total_depth = ?1 WHERE id = ?2', params: [autoTotalDepth, boreholeId] },
  ]);

  const ops: { query: string; values?: unknown[] }[] = [];
  for (const r of rows) {
    if (r.runNo == null || (r.runLengthM ?? 0) <= 0) continue; // 阻断/空行不入库
    ops.push({
      query: `INSERT INTO run_stats (batch_id, run_no, part_index, part_total, depth_start, depth_end,
          run_length_m, run_total_length_m, frag_count, frag_length_cm, pieces,
          total_pieces, joint_count, rqd, avg_spacing_cm, recovery, broken)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
      values: [
        batchId,
        r.runNo,
        r.runPartIndex,
        r.runRowCount,
        r.depthStart,
        r.depthEnd,
        r.runLengthM,
        r.runTotalLengthM,
        r.fragCount,
        r.fragLengthCm,
        JSON.stringify(r.pieces),
        r.totalPieces,
        r.jointCount,
        r.rqd,
        r.avgSpacingCm,
        r.recoveryPct,
        r.broken ? 1 : 0,
      ],
    });
  }
  for (const s of segments) {
    ops.push({
      query: `INSERT INTO segments (borehole_id, batch_id, seq, depth_start, depth_end, thickness_m,
          run_count, total_pieces, spacing_cm, rqd, integrity_level,
          rock_type, structure_type, hardness, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
      values: [
        boreholeId,
        batchId,
        s.no,
        s.depthStart,
        s.depthEnd,
        s.thicknessM,
        s.runCount,
        s.totalPieces,
        s.spacingCm,
        s.rqd,
        s.level,
        s.rockType,
        s.structureType,
        s.hardness,
        new Date().toISOString(),
      ],
    });
  }
  if (ops.length > 0) await runOps(db, ops);
  return batchId;
}

// ---------------------------------------------------------------------------
// 查询 / 编辑
// ---------------------------------------------------------------------------

export async function listBatches(db: Sql, boreholeId: number): Promise<BatchRow[]> {
  return db.select<BatchRow>('SELECT * FROM import_batches WHERE borehole_id = ?1 ORDER BY id DESC', [boreholeId]);
}

export async function listRunStats(db: Sql, boreholeId: number): Promise<RunStatRow[]> {
  return db.select<RunStatRow>(
    `SELECT ${RUN_STAT_COLUMNS} FROM run_stats rs
     JOIN import_batches b ON b.id = rs.batch_id
     WHERE b.borehole_id = ?1
     ORDER BY rs.depth_start, rs.part_index`,
    [boreholeId],
  );
}

/**
 * 回次明细页用到的列（计划 11·S4）。
 * 不写 SELECT rs.* 的原因：标尺是单孔上千行，表以后加列就会把用不上的数据整列拖进前端
 * （序列化 + 反序列化都按行数收费），显式列清单让"取多少"与"用多少"始终一致。
 */
const RUN_STAT_COLUMNS = [
  'rs.id',
  'rs.batch_id',
  'rs.run_no',
  'rs.part_index',
  'rs.part_total',
  'rs.depth_start',
  'rs.depth_end',
  'rs.run_length_m',
  'rs.run_total_length_m',
  'rs.frag_count',
  'rs.frag_length_cm',
  'rs.pieces',
  'rs.total_pieces',
  'rs.joint_count',
  'rs.rqd',
  'rs.avg_spacing_cm',
  'rs.recovery',
  'rs.broken',
].join(', ');

/**
 * 记录段条数（计划 11·S4）：导入流程只显示一个数字，
 * 不该为它把上千行（含 pieces JSON）拉进内存，所以单独一条 COUNT。
 */
export async function countRunStats(db: Sql, boreholeId: number): Promise<number> {
  const rows = await db.select<{ n: number }>(
    `SELECT COUNT(*) AS n FROM run_stats rs
     JOIN import_batches b ON b.id = rs.batch_id
     WHERE b.borehole_id = ?1`,
    [boreholeId],
  );
  return rows[0]?.n ?? 0;
}

export async function listSegments(db: Sql, boreholeId: number): Promise<SegmentRow[]> {
  return db.select<SegmentRow>('SELECT * FROM segments WHERE borehole_id = ?1 ORDER BY depth_start', [boreholeId]);
}

/**
 * 项目范围内一次取回全部分段（成果报表用）。
 *
 * 必须是**一条 join 查询**：项目里几十上百个孔，逐孔 listSegments 就是几十上百次往返，
 * 报表这种"一次要全量"的场景最不该自己造 N+1。
 */
export async function listProjectSegments(db: Sql, projectId: number): Promise<SegmentRow[]> {
  return db.select<SegmentRow>(
    `SELECT s.* FROM segments s
       JOIN boreholes b ON b.id = s.borehole_id
      WHERE b.project_id = ?1
      ORDER BY s.borehole_id, s.depth_start`,
    [projectId],
  );
}

/** 段 F.0.2 参数 + 覆盖等级 + 分类结果的整体回写（分类在内存重算后落库） */
export interface SegmentClassificationWrite {
  id: number;
  integrityOverride: IntegrityLevel | null;
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
  homogeneity: RockHomogeneity;
  groundwater: GroundwaterCondition;
  caveAngleLt30: boolean | null;
  rockClass: RockClass | null;
  basis: string | null;
  /** 本次分类所用的方案名（写进 v9 溯源列；绝不借用 basis） */
  f02Profile: string | null;
}

export async function saveSegmentClassifications(
  db: Sql,
  writes: readonly SegmentClassificationWrite[],
): Promise<void> {
  if (writes.length === 0) return;
  const now = new Date().toISOString();
  await runOps(
    db,
    writes.map((w) => ({
      query: `UPDATE segments SET integrity_override = ?1, rock_type = ?2, structure_type = ?3,
        hardness = ?4, homogeneity = ?5, groundwater = ?6, cave_angle_lt30 = ?7,
        rock_class = ?8, basis = ?9, updated_at = ?10, f02_profile = ?11
      WHERE id = ?12`,
      values: [
        w.integrityOverride,
        w.rockType,
        w.structureType,
        w.hardness,
        w.homogeneity,
        w.groundwater,
        w.caveAngleLt30 == null ? null : w.caveAngleLt30 ? 1 : 0,
        w.rockClass,
        w.basis,
        now,
        w.f02Profile,
        w.id,
      ],
    })),
  );
}

// ---------------------------------------------------------------------------
// 分段的人工拆合与一键重算（计划 4）
//
// 三条规矩写死在这里，不靠调用方自觉：
// ① 只动 segments，绝不写 run_stats / import_batches —— 回次是原始钻探记录，
//    人工能调整的只有"岩体段怎么划"这一层解释；
// ② 段的全部聚合量（厚 / n / S / RQD / 碎屑）一律从 run_stats 只读还原；
//    拆分点落在某个回次内部时按比例摊派，并把这件事写进 adjust_note 讲给用户，
//    绝不静默编数；
// ③ 溯源只进专用列 adjust_note，绝不进 basis ——
//    分段页 Ctrl+S 会把分类依据整段写进 basis，混进去第二天就被冲掉了。
// ---------------------------------------------------------------------------

/** 深度连续性容差（m），与归并器 engine/segments.ts 的 DEPTH_EPSILON 同值同语义 */
const DEPTH_EPS = 0.0015;

/** 从 run_stats 读来的段聚合输入（刻意不带 pieces JSON：单孔上千行时它最占传输体积） */
interface RunAggRow {
  batch_id: number;
  run_no: number;
  part_index: number;
  part_total: number;
  depth_start: number;
  depth_end: number;
  total_pieces: number;
  rqd: number;
  broken: number;
  frag_count: number | null;
  frag_length_cm: number | null;
}

/** 某个深度区间的段聚合量 */
interface SegmentAgg {
  thicknessM: number;
  totalPieces: number;
  runCount: number;
  /** ≥10cm 岩心累计长度（cm）：RQD 的分子 */
  totalLengthCm: number;
  fragCount: number;
  fragLengthCm: number;
  hasBroken: boolean;
  /** 被按比例摊派（而非整段归属）的回次名，界面必须原样复述给用户 */
  prorated: string[];
}

/** 四舍五入到 n 位（与归并器、导入期同一套精度） */
function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * 把 [start,end] 区间内的回次聚合成段指标，口径与导入期归并器 RockMassSegment 一致：
 * 厚 = Σ进尺；n = Σ段数；S = round(厚×100÷n, 2)；RQD 分子 = Σ(回次 RQD × 回次进尺)；
 * 碎屑 = Σ碎屑长 ÷ Σ碎屑块数，**破碎段一律按 0 计**（与 rebuildSegments 同式）。
 * 回次被区间切断时按比例摊派并记名，这样两段加起来仍是原来的总量。
 */
function aggregateRange(runs: readonly RunAggRow[], start: number, end: number): SegmentAgg {
  let thickness = 0;
  let pieces = 0;
  let lengthCm = 0;
  let fragCount = 0;
  let fragLength = 0;
  let runCount = 0;
  let hasBroken = false;
  const prorated: string[] = [];

  for (const r of runs) {
    const overlap = Math.min(r.depth_end, end) - Math.max(r.depth_start, start);
    if (overlap <= DEPTH_EPS) continue;
    const runLen = r.depth_end - r.depth_start;
    const full = runLen > 0 && Math.abs(overlap - runLen) <= DEPTH_EPS;
    const f = runLen > 0 ? overlap / runLen : 0;
    const broken = r.broken === 1;

    thickness += overlap;
    pieces += full ? r.total_pieces : Math.round(r.total_pieces * f);
    // RQD 分子由回次 RQD 反推（库里没有裸的 ≥10cm 累计长度列）；破碎段贡献 0
    const runLengthCm = (r.rqd / 100) * runLen * 100;
    lengthCm += broken ? 0 : full ? runLengthCm : runLengthCm * f;
    if (!broken) {
      fragCount += full ? (r.frag_count ?? 0) : Math.round((r.frag_count ?? 0) * f);
      fragLength += full ? (r.frag_length_cm ?? 0) : (r.frag_length_cm ?? 0) * f;
    }
    if (broken) hasBroken = true;
    runCount += 1;
    if (!full) prorated.push(`${r.run_no}${r.part_total > 1 ? `#${r.part_index}` : ''}`);
  }

  return {
    thicknessM: round(thickness, 4),
    totalPieces: pieces,
    runCount,
    totalLengthCm: round(lengthCm, 2),
    fragCount,
    fragLengthCm: round(fragLength, 2),
    hasBroken,
    prorated,
  };
}

/** 平均间距（cm），口径同 RockMassSegment.spacingCm */
function spacingOf(thicknessM: number, totalPieces: number): number {
  return totalPieces > 0 ? round((thicknessM * 100) / totalPieces, 2) : 0;
}

/** 段 RQD（%），口径同 RockMassSegment.rqd */
function rqdOf(thicknessM: number, totalLengthCm: number): number {
  return thicknessM > 0 ? round((totalLengthCm / (thicknessM * 100)) * 100, 2) : 0;
}

/** 碎屑平均块径（cm）；无碎屑 → NaN（≤10cm 档按 2~3 组，与导入期一致） */
function fragMeanOf(fragCount: number, fragLengthCm: number): number {
  return fragCount > 0 ? round(fragLengthCm / fragCount, 2) : Number.NaN;
}

/** 读某孔全部回次的聚合输入（不含 pieces JSON） */
async function listRunAggs(db: Sql, boreholeId: number): Promise<RunAggRow[]> {
  return db.select<RunAggRow>(
    `SELECT rs.batch_id, rs.run_no, rs.part_index, rs.part_total, rs.depth_start, rs.depth_end,
            rs.total_pieces, rs.rqd, rs.broken, rs.frag_count, rs.frag_length_cm
       FROM run_stats rs JOIN import_batches b ON b.id = rs.batch_id
      WHERE b.borehole_id = ?1
      ORDER BY rs.depth_start, rs.part_index`,
    [boreholeId],
  );
}

/** 溯源文本追加（保留既有链，最多留 3 段历史，避免反复拆合把字段撑爆） */
function appendNote(base: string | null, extra: string): string {
  const parts = (base ?? '').split(' | ').filter((p) => p.trim() !== '');
  parts.push(extra);
  return parts.slice(-3).join(' | ');
}

function stampText(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}

export interface SegmentSplitResult {
  /** 拆分点之前那半（沿用原 id） */
  first: SegmentRow;
  /** 拆分点之后那半（新行） */
  second: SegmentRow;
  /** 跨拆分点被按比例摊派的回次 */
  prorated: string[];
}

/**
 * 人工拆段：在 splitDepth 处把一段切成两段。
 * 只重写 segments；两段的厚/n/S/RQD 全部从 run_stats 现算，总量守恒
 * （n 按"前半 + 后半 = 原段"强制闭合，避免比例取整把 1 个段数弄丢）。
 * 两半都沿用原段的人工覆盖等级与 F.0.2 参数——这是"沿用现状"，不是替用户改判。
 * 失败一律抛错且不落库（所有写语句在同一事务里）。
 */
async function loadSegment(db: Sql, id: number): Promise<SegmentRow> {
  const rows = await db.select<SegmentRow>('SELECT * FROM segments WHERE id = ?1', [id]);
  const seg = rows[0];
  if (seg == null) throw new Error('这段已经不存在了（可能刚被删除），请刷新后重试');
  return seg;
}

/** 拆分深度合法性：不合法就给出能直接显示给用户的话，合法返回 null */
function splitDepthError(seg: SegmentRow, d: number): string | null {
  if (!Number.isFinite(d) || d <= seg.depth_start + DEPTH_EPS || d >= seg.depth_end - DEPTH_EPS) {
    return `拆分深度必须在 ${seg.depth_start}–${seg.depth_end} m 之间，并且两端各留出厚度`;
  }
  if (seg.depth_end - seg.depth_start < 0.02) {
    return '这段总厚不足 2cm，拆开后任一段都会薄到没有意义';
  }
  return null;
}

/**
 * 拆分/预览共用的聚合计算。总量守恒：后半的 n 由差值闭合
 * （比例取整最坏差 1，宁可守恒，也不要凭空多出一个段数）。
 */
function computeSplitAgg(seg: SegmentRow, runs: readonly RunAggRow[], d: number): { a: SegmentAgg; b: SegmentAgg } {
  const mine = runs.filter((r) => r.batch_id === seg.batch_id);
  const a = aggregateRange(mine, seg.depth_start, d);
  const b = aggregateRange(mine, d, seg.depth_end);
  b.totalPieces = Math.max(0, seg.total_pieces - a.totalPieces);
  return { a, b };
}

/** 拆分后一段的指标（界面预览与回执都读它） */
export interface SplitSide {
  depthStart: number;
  depthEnd: number;
  thicknessM: number;
  runCount: number;
  totalPieces: number;
  spacingCm: number;
  rqd: number;
}

export interface SplitPreview {
  /** 不合法原因；null = 可以拆 */
  error: string | null;
  first: SplitSide | null;
  second: SplitSide | null;
  /** 跨拆分点被按比例摊派的回次 */
  prorated: string[];
}

function sideOf(depthStart: number, depthEnd: number, agg: SegmentAgg): SplitSide {
  return {
    depthStart: round(depthStart, 3),
    depthEnd: round(depthEnd, 3),
    thicknessM: agg.thicknessM,
    runCount: agg.runCount,
    totalPieces: agg.totalPieces,
    spacingCm: spacingOf(agg.thicknessM, agg.totalPieces),
    rqd: rqdOf(agg.thicknessM, agg.totalLengthCm),
  };
}

/** 只读预览：界面据此显示"拆完这两段各自多厚、n 多少、间距与 RQD 是多少"，不落库 */
export async function previewSplit(db: Sql, id: number, splitDepth: number): Promise<SplitPreview> {
  const seg = await loadSegment(db, id);
  const d = Math.round(splitDepth * 1000) / 1000;
  const error = splitDepthError(seg, d);
  if (error != null) return { error, first: null, second: null, prorated: [] };
  const runs = await listRunAggs(db, seg.borehole_id);
  const { a, b } = computeSplitAgg(seg, runs, d);
  return {
    error: null,
    first: sideOf(seg.depth_start, d, a),
    second: sideOf(d, seg.depth_end, b),
    prorated: [...new Set([...a.prorated, ...b.prorated])],
  };
}

export async function splitSegment(db: Sql, id: number, splitDepth: number): Promise<SegmentSplitResult> {
  const seg = await loadSegment(db, id);
  const d = Math.round(splitDepth * 1000) / 1000;
  const error = splitDepthError(seg, d);
  if (error != null) throw new Error(error);

  const runs = await listRunAggs(db, seg.borehole_id);
  const { a, b } = computeSplitAgg(seg, runs, d);

  const prorated = [...new Set([...a.prorated, ...b.prorated])];
  const spread = prorated.length > 0 ? `；回次 ${prorated.join('、')} 跨拆分点，按比例摊到两段` : '';
  const now = new Date().toISOString();
  const noteFirst = appendNote(seg.adjust_note, `${stampText()} 人工拆分（原段 #${seg.id} @${d}m）${spread}`);
  const noteSecond = `${stampText()} 由段 #${seg.id} 拆分而来 @${d}m${spread}`;

  await runOps(db, [
    // ① 先给新行腾 seq（更深的段整体后移一位）
    {
      query: 'UPDATE segments SET seq = seq + 1, updated_at = ?2 WHERE borehole_id = ?1 AND depth_start > ?3',
      values: [seg.borehole_id, now, d],
    },
    // ② 新行：除深度与聚合量外，其余列（含人工覆盖、F.0.2、类别与依据）整段照抄原段
    {
      query: `INSERT INTO segments (borehole_id, batch_id, seq, depth_start, depth_end, thickness_m, run_count,
          total_pieces, spacing_cm, rqd, integrity_level, integrity_override, rock_type, structure_type,
          hardness, homogeneity, groundwater, cave_angle_lt30, rock_class, basis, f02_profile, adjust_note, updated_at)
        SELECT borehole_id, batch_id, ?2, ?3, depth_end, ?4, ?5, ?6, ?7, ?8, integrity_level, integrity_override,
          rock_type, structure_type, hardness, homogeneity, groundwater, cave_angle_lt30, rock_class, basis,
          f02_profile, ?9, ?10
          FROM segments WHERE id = ?1`,
      values: [
        id,
        seg.seq + 1,
        d,
        b.thicknessM,
        b.runCount,
        b.totalPieces,
        spacingOf(b.thicknessM, b.totalPieces),
        rqdOf(b.thicknessM, b.totalLengthCm),
        noteSecond,
        now,
      ],
    },
    // ③ 前半段收回深度并更新聚合量
    {
      query: `UPDATE segments SET depth_end = ?2, thickness_m = ?3, run_count = ?4, total_pieces = ?5,
          spacing_cm = ?6, rqd = ?7, adjust_note = ?8, updated_at = ?9 WHERE id = ?1`,
      values: [
        id,
        d,
        a.thicknessM,
        a.runCount,
        a.totalPieces,
        spacingOf(a.thicknessM, a.totalPieces),
        rqdOf(a.thicknessM, a.totalLengthCm),
        noteFirst,
        now,
      ],
    },
  ]);

  const after = await listSegments(db, seg.borehole_id);
  const first = after.find((s) => s.id === id);
  const second = after.find((s) => s.id !== id && Math.abs(s.depth_start - d) <= DEPTH_EPS);
  if (first == null || second == null) throw new Error('拆分后没能在库里找回这两段，已停止后续操作');
  return { first, second, prorated };
}

/**
 * 人工合并：把若干段并成一段（保留最小 id 那行，其余删除）。
 * 只允许深度首尾相接的段——中间有空洞就拒绝，因为空洞代表"这段没钻到/没记录"，
 * 把它两边硬拼起来会得到一段根本不存在的连续岩体。
 * 两段的完整性人工覆盖不一致时也拒绝：合并不能替用户决定沿用哪个人工判定。
 */
export async function mergeSegments(db: Sql, ids: readonly number[]): Promise<SegmentRow> {
  const unique = [...new Set(ids)];
  if (unique.length < 2) throw new Error('合并至少要选两段');
  const marks = unique.map((_, i) => `?${i + 1}`).join(', ');
  const rows = await db.select<SegmentRow>(
    `SELECT * FROM segments WHERE id IN (${marks}) ORDER BY depth_start, seq`,
    unique,
  );
  if (rows.length !== unique.length) throw new Error('有段落已经不存在（可能刚被删除），请刷新后重试');
  if (new Set(rows.map((r) => r.batch_id)).size > 1) {
    throw new Error('不同导入批次的段不能合并：两段的原始数据来源不同，硬并会把两批口径混在一段里');
  }
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i].depth_start - rows[i - 1].depth_end) > DEPTH_EPS) {
      throw new Error(`${rows[i - 1].depth_end} m 与 ${rows[i].depth_start} m 之间有空洞，这两段不相邻，不能合并`);
    }
  }
  if (new Set(rows.map((r) => r.integrity_override ?? 'auto')).size > 1) {
    throw new Error('这些段的人工覆盖等级不一致：先把它们改成一致、或都恢复自动判级，再合并');
  }

  const kept = rows[0];
  const drop = rows.slice(1);
  const end = rows[rows.length - 1].depth_end;
  const thickness = round(
    rows.reduce((s, r) => s + r.thickness_m, 0),
    4,
  );
  // 聚合值从回次原始现算（与拆分共用 aggregateRange），不对旧段字段求和——
  // 拆过的两段共享跨拆分点的回次，直接求和会把同一个回次数两遍，所以按回次去重
  const runs = await listRunAggs(db, kept.borehole_id);
  const agg = aggregateRange(
    runs.filter((r) => r.batch_id === kept.batch_id),
    kept.depth_start,
    end,
  );
  const pieces = agg.totalPieces;
  const runCount = agg.runCount;
  const lengthCm = agg.totalLengthCm;
  const note = appendNote(kept.adjust_note, `${stampText()} 人工合并段 ${rows.map((r) => `#${r.id}`).join('、')}`);
  const now = new Date().toISOString();

  await runOps(db, [
    {
      query: `UPDATE segments SET depth_end = ?2, thickness_m = ?3, run_count = ?4, total_pieces = ?5,
          spacing_cm = ?6, rqd = ?7, adjust_note = ?8, updated_at = ?9 WHERE id = ?1`,
      values: [
        kept.id,
        end,
        thickness,
        runCount,
        pieces,
        spacingOf(thickness, pieces),
        rqdOf(thickness, lengthCm),
        note,
        now,
      ],
    },
    ...drop.map((r) => ({ query: 'DELETE FROM segments WHERE id = ?1', values: [r.id] })),
    // 合并腾出的序号补回来，保持同孔内 seq 连续
    {
      query: 'UPDATE segments SET seq = seq - ?2, updated_at = ?3 WHERE borehole_id = ?1 AND depth_start > ?4',
      values: [kept.borehole_id, drop.length, now, end],
    },
  ]);

  const after = await db.select<SegmentRow>('SELECT * FROM segments WHERE id = ?1', [kept.id]);
  const merged = after[0];
  if (merged == null) throw new Error('合并后没能在库里找回这段，已停止后续操作');
  return merged;
}

export interface RegradeResult {
  /** 扫过的段数 */
  scanned: number;
  /** 实际写回的段数 */
  updated: number;
  /** 因人工覆盖而整段跳过的段数 */
  keptOverride: number;
  /** 完整性等级发生变化的段数 */
  levelChanged: number;
  /** 围岩类别发生变化的段数 */
  classChanged: number;
}

/**
 * 重算前的影响面统计：让用户先看清"会动多少段、多少段因人工覆盖不动"，
 * 而不是点下去之后才知道范围。
 */
export async function countRegradeTargets(
  db: Sql,
  boreholeIds: readonly number[],
): Promise<{ total: number; auto: number; override: number }> {
  if (boreholeIds.length === 0) return { total: 0, auto: 0, override: 0 };
  const marks = boreholeIds.map((_, i) => `?${i + 1}`).join(', ');
  const rows = await db.select<{ total: number; auto: number; override: number }>(
    `SELECT count(*) AS total,
            COALESCE(sum(CASE WHEN integrity_override IS NULL THEN 1 ELSE 0 END), 0) AS auto,
            COALESCE(sum(CASE WHEN integrity_override IS NOT NULL THEN 1 ELSE 0 END), 0) AS override
       FROM segments WHERE borehole_id IN (${marks})`,
    [...boreholeIds],
  );
  const r = rows[0];
  return { total: r?.total ?? 0, auto: r?.auto ?? 0, override: r?.override ?? 0 };
}

/**
 * 一键重算既有分段的自动判级（改了判定表 / 完整性阈值后用，不必重新导入）。
 *
 * 关键：绝不只是改 integrity_level。围岩类别 rock_class 与判定依据 basis 是分段页保存时
 * 按"当时"的完整性算出来的，完整性一变类别必须同步重算，否则分段、三维、DXF、报表
 * 四处数字互相矛盾。分类要用 effectiveF02(段, 钻孔, 项目, 洞轴夹角阈值) 取生效参数
 * （含自动地下水与自动洞轴夹角），所以这里必须同时拿到钻孔行与项目行，不能只传 config。
 *
 * 不参与重算的两类：
 * ① integrity_override 非空的段——那是人判的，一键重算没资格覆盖；
 * ② 段边界、F.0.2 参数、原始回次记录，一个都不动（边界由归并阈值决定，改了仍要重新导入）。
 *
 * 逐孔处理并回报进度：单孔上百段、项目上百孔时，界面必须看得见在算哪个孔。
 */
export async function regradeAutoIntegrity(
  db: Sql,
  boreholeIds: readonly number[],
  config: RockSpecificationConfig,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<RegradeResult> {
  const result: RegradeResult = { scanned: 0, updated: 0, keptOverride: 0, levelChanged: 0, classChanged: 0 };
  if (boreholeIds.length === 0) return result;

  // 钻孔与项目行先批量备好：分类的自动地下水/自动洞轴夹角都要靠它们，缺一个就只能"未定"
  const holes = new Map<number, BoreholeRow>();
  const projects = new Map<number, ProjectRow>();
  for (const id of new Set(boreholeIds)) {
    const hs = await db.select<BoreholeRow>('SELECT * FROM boreholes WHERE id = ?1', [id]);
    const hole = hs[0];
    if (hole == null) continue;
    holes.set(id, hole);
    if (!projects.has(hole.project_id)) {
      const ps = await db.select<ProjectRow>('SELECT * FROM projects WHERE id = ?1', [hole.project_id]);
      if (ps[0] != null) projects.set(hole.project_id, ps[0]);
    }
  }

  const caveThreshold = config.thresholds.caveAxisAngleThreshold;
  const fineFragMeanCm = config.thresholds.fragMeanSizeThresholdCm;
  let done = 0;

  for (const holeId of boreholeIds) {
    const hole = holes.get(holeId) ?? null;
    const project = hole == null ? null : (projects.get(hole.project_id) ?? null);
    const segs = await listSegments(db, holeId);
    const runs = await listRunAggs(db, holeId);

    const classifiable: ClassifiableSegment[] = [];
    const levels = new Map<number, IntegrityLevel>();
    const f02s = new Map<number, SegmentF02>();
    const pending = new Map<number, { row: SegmentRow; level: IntegrityLevel }>();

    for (const row of segs) {
      result.scanned++;
      if (row.integrity_override != null) {
        // 人判过的段：等级、类别、依据一律原样保留
        result.keptOverride++;
        continue;
      }
      const agg = aggregateRange(
        runs.filter((r) => r.batch_id === row.batch_id),
        row.depth_start,
        row.depth_end,
      );
      const spacing = spacingOf(row.thickness_m, row.total_pieces);
      const level = agg.hasBroken
        ? IntegrityLevel.Broken
        : judgeIntegrity(
            spacing,
            config.integrityLevelCriteria,
            fragMeanOf(agg.fragCount, agg.fragLengthCm),
            fineFragMeanCm,
          );
      classifiable.push({ depthStart: row.depth_start, depthEnd: row.depth_end, runs: [{ key: row.id }] });
      levels.set(row.id, level);
      f02s.set(row.id, effectiveF02(row, hole, project, caveThreshold));
      pending.set(row.id, { row, level });
    }

    // 规则表与分段页同源：都取当前生效方案那一套。一键重算若用了另一套规则，
    // 分段、三维、DXF、报表四处的围岩类别就会互相矛盾（计划 4 定下的红线）
    const summary = classifySegments(classifiable, levels, (s) => f02s.get(s.runs[0].key)!, config.f02Rules);
    const now = new Date().toISOString();
    const ops = summary.classifications.flatMap((c) => {
      const e = pending.get(c.segmentKey);
      if (e == null) return [];
      const rockClass = c.result.success ? c.result.rockClass : null;
      // 两边都收成裸 number 再比：库里存的是整数、e.level 是 IntegrityLevel 枚举，
      // 直接比会被 lint 判成"跨枚举比较"，而这里要的正是同一个完整程度等级的数值比较，语义一字未动
      const dbLevel: number = e.row.integrity_level;
      const newLevel: number = e.level;
      if (dbLevel !== newLevel) result.levelChanged++;
      if ((e.row.rock_class ?? null) !== rockClass) result.classChanged++;
      // WHERE 再挡一次 integrity_override：即使上层判断被改错，也不会把人判的结果写掉
      return [
        {
          query: `UPDATE segments SET integrity_level = ?2, rock_class = ?3, basis = ?4, updated_at = ?5,
          f02_profile = ?6
          WHERE id = ?1 AND integrity_override IS NULL`,
          // 溯源记的是"这次重算用的哪套规则"，与分段页保存同源（都取 config.f02Rules.name）
          values: [e.row.id, e.level, rockClass, c.result.basis, now, config.f02Rules.name],
        },
      ];
    });
    await runOps(db, ops);
    result.updated += ops.length;

    done++;
    onProgress?.(done, boreholeIds.length, hole?.number ?? `#${holeId}`);
  }

  return result;
}

// ---------------------------------------------------------------------------
// 钻孔附件（岩心照片等）：base64 内嵌存储，只做预览查看，不与数据行绑定
// ---------------------------------------------------------------------------

/** 附件列表行（不含 data_b64，避免整表加载大字段） */
export interface AttachmentRow {
  id: number;
  borehole_id: number;
  file_name: string;
  mime: string;
  size_bytes: number;
  created_at: string;
}

export interface AttachmentFullRow extends AttachmentRow {
  data_b64: string;
}

export async function listAttachments(db: Sql, boreholeId: number): Promise<AttachmentRow[]> {
  return db.select<AttachmentRow>(
    `SELECT id, borehole_id, file_name, mime, size_bytes, created_at
       FROM attachments WHERE borehole_id = ?1 ORDER BY id`,
    [boreholeId],
  );
}

export async function getAttachment(db: Sql, id: number): Promise<AttachmentFullRow | null> {
  const rows = await db.select<AttachmentFullRow>('SELECT * FROM attachments WHERE id = ?1', [id]);
  return rows.length > 0 ? rows[0] : null;
}

/** 批量添加附件（多选导入）：整组一个事务，要么全部入库要么全部不入库 */
export async function addAttachments(
  db: Sql,
  boreholeId: number,
  items: readonly { fileName: string; mime: string; sizeBytes: number; dataB64: string }[],
): Promise<void> {
  await runOps(
    db,
    items.map((a) => ({
      query: `INSERT INTO attachments (borehole_id, file_name, mime, size_bytes, data_b64, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, datetime('now','localtime'))`,
      values: [boreholeId, a.fileName, a.mime, a.sizeBytes, a.dataB64],
    })),
  );
}

export async function deleteAttachment(db: Sql, id: number): Promise<void> {
  await db.execute('DELETE FROM attachments WHERE id = ?1', [id]);
}

// ---------------------------------------------------------------------------
// 设置（JSON 值，键固定）
// ---------------------------------------------------------------------------

export async function getSetting(db: Sql, key: string): Promise<string | null> {
  const rows = await db.select<{ value: string }>('SELECT value FROM settings WHERE key = ?1', [key]);
  return rows.length > 0 ? rows[0].value : null;
}

export async function setSetting(db: Sql, key: string, value: string): Promise<void> {
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}
