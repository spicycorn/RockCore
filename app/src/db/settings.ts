// 键值设置：界面偏好与首启标记都走这张表。

import type { Sql } from './sql';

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
