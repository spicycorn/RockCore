// 剖面线与分界折线/多边形：坐标点串与库里的文本格式互转也在这里。

import type { ProfileBoundaryKind, ProfileBoundaryRow, ProfileLineRow, ProfilePoint } from './rows';
import type { Sql } from './sql';
import { lastId, runOps } from './sql';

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
