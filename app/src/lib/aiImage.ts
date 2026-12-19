/**
 * AI 图片输入的小工具：大小上限、校验、字节 → data URL。
 * 纯函数（不碰 Tauri / DOM），图片读取由界面层（AiDrawer）负责。
 */

import { attachmentMime, bytesToB64 } from './attachments';

export const AI_IMAGE_MAX_MB_KEY = 'ai.imageMaxMb';
export const DEFAULT_AI_IMAGE_MAX_MB = 5;
export const AI_IMAGE_MAX_MB_MIN = 1;
export const AI_IMAGE_MAX_MB_MAX = 50;

export function parseAiImageMaxMb(raw: string | null | undefined): number {
  const t = (raw ?? '').trim();
  if (t === '') return DEFAULT_AI_IMAGE_MAX_MB;
  const n = Number(t);
  if (!Number.isFinite(n)) return DEFAULT_AI_IMAGE_MAX_MB;
  return Math.min(AI_IMAGE_MAX_MB_MAX, Math.max(AI_IMAGE_MAX_MB_MIN, Math.floor(n)));
}

export function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 图片字节 → data URL；不认识的扩展名 / 非图片 / 空字节返回 null */
export function imageBytesToDataUrl(name: string, bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return null;
  const mime = attachmentMime(name);
  if (mime == null || !mime.startsWith('image/')) return null;
  return `data:${mime};base64,${bytesToB64(bytes)}`;
}

/** 单张图片的大小校验：通过返回 null，否则返回给用户看的错误 */
export function checkAiImageSize(name: string, sizeBytes: number, maxMb: number): string | null {
  if (sizeBytes <= 0) return `「${name}」是空文件`;
  if (sizeBytes > maxMb * 1024 * 1024) {
    return `「${name}」${formatKb(sizeBytes)} 超过单张上限 ${maxMb} MB（设置 → AI 助手 → 图片大小上限可调）`;
  }
  return null;
}
