// 钻孔表的读写与模板参数落库。

import type { TemplateHoleParams } from '../engine/excelImport';

import type { BoreholeInput, BoreholeRow } from './rows';
import type { Sql } from './sql';
import { lastId, runOps } from './sql';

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
