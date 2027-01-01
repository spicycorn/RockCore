// 附件（岩心照片、扫描件、PDF）的元数据与二进制读写。

import type { AttachmentFullRow, AttachmentRow } from './rows';
import type { Sql } from './sql';
import { runOps } from './sql';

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
