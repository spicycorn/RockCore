/**
 * 附件读取的共用规则（孔级对话框与项目级批量挂孔共用一份，避免两处上限不一致）。
 * 上限与分片粒度都是保守默认值；单文件上限可在设置里改（settings 键 attachment.maxMb），
 * 代码里只保留出厂默认与合法性校验，不设业务上限。
 */

import { readFileBytes } from './tauri';
import { getSetting } from '../db/repos';
import type { Sql } from '../db/repos';

/** 出厂默认：单文件 30MB（整库别失控） */
export const DEFAULT_MAX_ATTACHMENT_MB = 30;
/** 每批 ≤5 个文件提交一次事务，避免单个巨型事务 */
export const ATTACH_WRITE_BATCH = 5;
/** 附件类型白名单（现场就是这几类：照片与 PDF 扫描件） */
export const ATTACH_EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
};

/** settings 里可调的单文件上限（MB）；非法值回落默认 */
export const ATTACH_MAX_MB_KEY = 'attachment.maxMb';

/** 文件夹扫描的两个可调参数（同样是设置项，不硬编码；0 各有明确含义） */
export const ATTACH_SCAN_DEPTH_KEY = 'attachment.scanDepth';
export const ATTACH_SCAN_FILES_KEY = 'attachment.scanFiles';
/** 出厂默认：往里钻 3 层（现场常见 年份/孔号/日期 三级）；0 = 只列该文件夹本身 */
export const DEFAULT_SCAN_DEPTH = 3;
/** 出厂默认：一次最多列 5000 个文件；0 = 不限（用户自己清楚挑的是哪个文件夹时放开） */
export const DEFAULT_SCAN_FILES = 5000;

/**
 * 递归深度：非负整数；非法回落默认。上限只防误输入（如手滑 999），不是业务限制。
 * 空串必须当"没填"→默认：Number('') 是 0，会被误解成"只列这一层"。
 */
export function parseScanDepth(raw: string | null): number {
  const text = raw?.trim() ?? '';
  if (text === '') return DEFAULT_SCAN_DEPTH;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0 || n > 64) return DEFAULT_SCAN_DEPTH;
  return n;
}

/** 扫描条数：0=不限（要显式填 0）；空串与非负整数以外的输入回落默认 */
export function parseScanFiles(raw: string | null): number {
  const text = raw?.trim() ?? '';
  if (text === '') return DEFAULT_SCAN_FILES;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0) return DEFAULT_SCAN_FILES;
  return n;
}

export function scanLimitLabel(maxFiles: number): string {
  return maxFiles === 0 ? '不限条数' : `最多 ${maxFiles} 个文件`;
}

/** 读一次扫描设置（对话框与拖拽入口共用，避免两处默认不一致） */
export async function scanSettings(db: Sql | null): Promise<{ depth: number; maxFiles: number }> {
  if (db == null) return { depth: DEFAULT_SCAN_DEPTH, maxFiles: DEFAULT_SCAN_FILES };
  const [depthRaw, filesRaw] = await Promise.all([
    getSetting(db, ATTACH_SCAN_DEPTH_KEY),
    getSetting(db, ATTACH_SCAN_FILES_KEY),
  ]);
  return { depth: parseScanDepth(depthRaw), maxFiles: parseScanFiles(filesRaw) };
}

/** 把拖进来/选出来的路径按"文件夹 / 文件"分开（Windows 反斜杠与正斜杠都认） */
export function splitDropPaths(paths: string[]): { dirs: string[]; files: string[] } {
  const dirs: string[] = [];
  const files: string[] = [];
  for (const p of paths) {
    const clean = p.trim();
    if (!clean) continue;
    // 有扩展名的当文件；没有扩展名的当文件夹去扫（拖进来的目录一定没有点号后缀）
    const base = clean.replace(/^.*[\\/]/, '');
    if (base.includes('.')) files.push(clean);
    else dirs.push(clean);
  }
  return { dirs, files };
}

/** 只留附件白名单里的文件，其余带回跳过原因（不猜、不偷偷丢） */
export function filterAttachablePaths(paths: string[]): {
  keep: string[];
  skipped: { path: string; reason: string }[];
} {
  const keep: string[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const p of paths) {
    if (attachmentMime(p) == null) {
      skipped.push({ path: p, reason: `类型不收（只收 ${Object.keys(ATTACH_EXT_MIME).join('/')}）` });
    } else {
      keep.push(p);
    }
  }
  return { keep, skipped };
}

export async function maxAttachmentBytes(db: Sql | null): Promise<number> {
  const raw = db == null ? null : await getSetting(db, ATTACH_MAX_MB_KEY);
  const mb = raw == null ? NaN : Number(raw);
  const use = Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_ATTACHMENT_MB;
  return use * 1024 * 1024;
}

export function attachmentExt(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

export function attachmentMime(name: string): string | null {
  return ATTACH_EXT_MIME[attachmentExt(name)] ?? null;
}

/** 分块转 base64（attachments.data_b64 的编码口径，两个对话框共用这一份） */
export function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000; // 32KB 分块，避免 String.fromCharCode 实参超限
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export interface AttachmentItem {
  fileName: string;
  mime: string;
  sizeBytes: number;
  dataB64: string;
}

export type ReadOutcome = { ok: true; item: AttachmentItem } | { ok: false; reason: string };

/** 读一个附件文件：类型白名单与体积上限都在这里把关，不合格返回原因（不猜、不截断） */
export async function readAttachment(path: string, maxBytes: number): Promise<ReadOutcome> {
  const fileName = path.replace(/^.*[\\/]/, '');
  const mime = attachmentMime(fileName);
  if (mime == null) {
    return { ok: false, reason: `不支持的类型（只收 ${Object.keys(ATTACH_EXT_MIME).join('/')}）` };
  }
  let bytes: Uint8Array;
  try {
    const buffer = await readFileBytes(path);
    bytes = new Uint8Array(buffer);
  } catch (ex) {
    return { ok: false, reason: `读取失败：${ex instanceof Error ? ex.message : String(ex)}` };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, reason: `超过单文件上限 ${(maxBytes / 1048576).toFixed(0)}MB` };
  }
  if (bytes.byteLength === 0) return { ok: false, reason: '文件是空的' };
  return { ok: true, item: { fileName, mime, sizeBytes: bytes.byteLength, dataB64: bytesToB64(bytes) } };
}

export function fmtBytes(n: number): string {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}
