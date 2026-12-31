// 项目表的读写；删除项目要连带清空下属钻孔/回次/分段/附件，级联只在这里写一份。

import type { ProjectInput, ProjectRow } from './rows';
import type { Sql } from './sql';
import { lastId, runOps } from './sql';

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
