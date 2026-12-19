/**
 * 备份 / 恢复 / 库体积 / 附件压缩的口径（计划 8）。
 *
 * 分工刻意这么切：Rust 只做文件与 SQLite 的原语（VACUUM INTO、换身、体积），
 * 所有**判断**都留在这里——只有留在这里才能被 vitest 跑到，
 * 否则"多少天提醒""什么算坏备份""压不压"这些口径就永远只能靠人肉点一遍。
 *
 * 用户约束：阈值一律可设置、代码只留出厂默认与合法性校验、不设业务上限。
 */

import type { Sql } from '../db/repos';
import { getSetting, setSetting } from '../db/repos';

/** 距上次备份超过这么多天就提示；0 = 不提醒 */
export const BACKUP_REMINDER_DAYS_KEY = 'db.backupReminderDays';
export const DEFAULT_BACKUP_REMINDER_DAYS = 7;
/** 库体积超过这么多 MB 就提示；0 = 不提醒 */
export const SIZE_WARN_MB_KEY = 'db.sizeWarnMb';
export const DEFAULT_SIZE_WARN_MB = 200;
/** 上次成功备份的时间（ISO 字符串），由备份成功后写入 */
export const LAST_BACKUP_KEY = 'db.lastBackupAt';
/** 附件入库前压缩的最长边（像素）；0 = 原样存，不压缩 */
export const COMPRESS_MAX_EDGE_KEY = 'attachment.maxEdge';
export const DEFAULT_COMPRESS_MAX_EDGE = 1600;
/** JPEG 重编码质量 */
export const JPEG_QUALITY_KEY = 'attachment.jpegQuality';
export const DEFAULT_JPEG_QUALITY = 0.85;
/** 小于这个体积的附件不值得压（省不了多少还掉一次画质）；0 = 全部照压 */
export const COMPRESS_MIN_KB_KEY = 'attachment.compressMinKb';
export const DEFAULT_COMPRESS_MIN_KB = 64;

export const DAY_MS = 86_400_000;
const KB = 1024;
const MB = KB * 1024;

/**
 * 通用数值解析：空串/非数字/越界一律回落默认。
 * 注意 Number('')===0、Number(' ')===0，所以先判空串——否则"没填"会变成"填了 0"。
 */
function parseNum(
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
  allowZero: boolean,
): number {
  const text = (raw ?? '').toString().trim();
  if (text === '') return fallback;
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  if (n === 0 && !allowZero) return fallback;
  return n;
}

export function parseReminderDays(raw: string | null | undefined): number {
  return Math.round(parseNum(raw, DEFAULT_BACKUP_REMINDER_DAYS, 0, 3650, true));
}

export function parseSizeWarnMb(raw: string | null | undefined): number {
  return Math.round(parseNum(raw, DEFAULT_SIZE_WARN_MB, 0, 1_048_576, true));
}

export function parseCompressMaxEdge(raw: string | null | undefined): number {
  return Math.round(parseNum(raw, DEFAULT_COMPRESS_MAX_EDGE, 0, 20_000, true));
}

export function parseJpegQuality(raw: string | null | undefined): number {
  const n = parseNum(raw, DEFAULT_JPEG_QUALITY, 0.4, 1, false);
  return Math.round(n * 100) / 100;
}

export function parseCompressMinKb(raw: string | null | undefined): number {
  return Math.round(parseNum(raw, DEFAULT_COMPRESS_MIN_KB, 0, 1_048_576, true));
}

/** 体积显示：整数不带小数，其他保留一位，避免"1.9999999 MB" */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '未知';
  if (n < KB) return `${Math.round(n)} B`;
  if (n < MB) return `${(n / KB).toFixed(n / KB >= 10 ? 0 : 1)} KB`;
  if (n < MB * 1024) return `${(n / MB).toFixed(1)} MB`;
  return `${(n / (MB * 1024)).toFixed(2)} GB`;
}

/** 上次备份距今多少天；从没备份过返回 null */
export function backupAgeDays(lastIso: string | null | undefined, nowMs: number): number | null {
  const text = (lastIso ?? '').trim();
  if (text === '') return null;
  const t = Date.parse(text);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (nowMs - t) / DAY_MS);
}

/**
 * 要不要提示备份。三条都写死在测试里：
 * ① 天数填 0 = 用户明确不要提醒，绝不弹；
 * ② 从没备份过 = 最该提醒的情况；
 * ③ 时间戳坏掉（手改库、跨时区）按"从没备份"处理，宁多提醒一次也不要让人以为有备份。
 */
export function shouldRemindBackup(lastIso: string | null | undefined, days: number, nowMs: number): boolean {
  if (days <= 0) return false;
  const age = backupAgeDays(lastIso, nowMs);
  if (age == null) return true;
  return age >= days;
}

export function remindText(lastIso: string | null | undefined, days: number, nowMs: number): string {
  const age = backupAgeDays(lastIso, nowMs);
  if (age == null) return `这份工程数据还没有备份过。建议先备份一次（菜单 文件 → 备份数据库…）。`;
  return `距离上次备份已经 ${Math.floor(age)} 天（提醒阈值 ${days} 天）。建议备份一次再改数据。`;
}

export function sizeWarnText(totalBytes: number, warnMb: number): string | null {
  if (warnMb <= 0) return null;
  if (totalBytes < warnMb * MB) return null;
  return `数据库当前 ${formatBytes(totalBytes)}，超过提醒阈值 ${warnMb} MB。可考虑清理不再需要的附件，或按《使用说明》迁移后重建。`;
}

/** 备份文件名时间戳：本地时间，避免同一天的多个备份互相覆盖 */
export function backupStamp(nowMs: number): string {
  const d = new Date(nowMs);
  const p = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function suggestBackupName(nowMs: number): string {
  return `rockcore-备份-${backupStamp(nowMs)}.db`;
}

/** 备份文件的体检结果（与 Rust 的 DbInfo 对齐） */
export interface DbHealth {
  path: string;
  size_bytes: number;
  sqlite_version: string;
  schema_version: number;
  table_count: number;
  integrity: string;
}

/** 给人看的一行摘要（恢复前必须看到这些数字再决定） */
export function healthSummary(info: DbHealth): string {
  return `SQLite ${info.sqlite_version || '未知'} · ${info.table_count} 张表 · 模式版本 ${info.schema_version} · 完整性 ${info.integrity} · ${formatBytes(info.size_bytes)}`;
}

/**
 * 恢复的硬阻断条件。返回 null 才允许进入二次确认。
 * 只看文件本身，不看"像不像我们的库"以外的主观判断——宁可少放行也不猜。
 */
export function healthBlocker(info: DbHealth): string | null {
  if (info.integrity !== 'ok') return `完整性检查结果是「${info.integrity}」，不是 ok。`;
  if (info.table_count <= 0) return '这个文件里没有任何表，不像 RockCore 的库。';
  if (info.size_bytes <= 0) return '这个文件大小为 0 字节。';
  return null;
}

/** 换身后的提示文案（含自动留底位置，让人知道退路在哪） */
export function restoreDoneText(safetyPath: string): string {
  return `恢复已排队完成，现在需要退出并重新打开软件才会用上恢复后的库。恢复前的库已自动留底在：${safetyPath}`;
}

/** 要不要压缩这个附件；返回不压的原因，界面要照着说，不能静默 */
export function compressDecision(
  mime: string | null,
  sizeBytes: number,
  maxEdge: number,
  minKb: number,
): { doCompress: boolean; reason: string } {
  const m = (mime ?? '').toLowerCase();
  if (maxEdge <= 0) return { doCompress: false, reason: '压缩已关闭（最长边填 0）' };
  if (!m.startsWith('image/')) return { doCompress: false, reason: '不是图片，原样保存' };
  if (m === 'image/svg+xml') return { doCompress: false, reason: 'SVG 是矢量，重存会失真' };
  if (m === 'image/gif') return { doCompress: false, reason: 'GIF 可能是动图，重存会掉帧' };
  if (minKb > 0 && sizeBytes < minKb * KB)
    return { doCompress: false, reason: `小于 ${minKb} KB，压了省不了多少还掉画质` };
  return { doCompress: true, reason: `按最长边 ${maxEdge}px 重存为 JPEG` };
}

/** 设置页与挂附件共用的读法（读一次，避免各处各写一份默认值） */
export async function backupSettings(
  db: Sql | null,
): Promise<{ days: number; sizeWarnMb: number; lastBackupAt: string | null }> {
  if (db == null) return { days: DEFAULT_BACKUP_REMINDER_DAYS, sizeWarnMb: DEFAULT_SIZE_WARN_MB, lastBackupAt: null };
  const [days, sizeWarnMb, lastBackupAt] = await Promise.all([
    getSetting(db, BACKUP_REMINDER_DAYS_KEY),
    getSetting(db, SIZE_WARN_MB_KEY),
    getSetting(db, LAST_BACKUP_KEY),
  ]);
  return { days: parseReminderDays(days), sizeWarnMb: parseSizeWarnMb(sizeWarnMb), lastBackupAt };
}

export async function compressSettings(db: Sql | null): Promise<{ maxEdge: number; quality: number; minKb: number }> {
  if (db == null)
    return { maxEdge: DEFAULT_COMPRESS_MAX_EDGE, quality: DEFAULT_JPEG_QUALITY, minKb: DEFAULT_COMPRESS_MIN_KB };
  const [maxEdge, quality, minKb] = await Promise.all([
    getSetting(db, COMPRESS_MAX_EDGE_KEY),
    getSetting(db, JPEG_QUALITY_KEY),
    getSetting(db, COMPRESS_MIN_KB_KEY),
  ]);
  return {
    maxEdge: parseCompressMaxEdge(maxEdge),
    quality: parseJpegQuality(quality),
    minKb: parseCompressMinKb(minKb),
  };
}

/** 备份成功后记下时间；下次启动的提醒就按它算 */
export async function recordBackup(db: Sql | null, atMs: number): Promise<void> {
  if (db == null) return;
  await setSetting(db, LAST_BACKUP_KEY, new Date(atMs).toISOString());
}
