/**
 * 问题清单导出（体检模式用）：界面层只负责"选路径 → 拿引擎字节 → 写盘"，
 * 清单的列与样式全部由引擎 buildIssueWorkbook 决定（引擎不碰文件系统）。
 */

import { buildIssueWorkbook, type IssueExportRow } from '../engine/excelImport';
import { saveFileAs } from './dialogs';
import { writeFileBytes } from './tauri';

/** 体检清单默认文件名：`RockCore体检清单_<YYYY-MM-DD>.xlsx` */
export function issueExportName(date = new Date()): string {
  return `RockCore体检清单_${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}.xlsx`;
}

/**
 * 另存问题清单。返回保存后的路径；用户在对话框里取消则返回 null（不产生任何文件）。
 */
export async function saveIssueWorkbook(rows: IssueExportRow[]): Promise<string | null> {
  const path = await saveFileAs(issueExportName(), ['xlsx']);
  if (path == null) return null;
  const bytes = await buildIssueWorkbook(rows);
  await writeFileBytes(path, bytes);
  return path;
}
