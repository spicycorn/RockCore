/**
 * 导出功能的**共用写出层**。
 *
 * 为什么存在：成果表 / CSV 的写出只要长在视图组件里，外部（MCP）就没法复用，
 * 只能再写一份——那会出现"界面导出的表和 agent 导出的表不是同一个口径"的严重漂移。
 * 现在界面与 MCP 都调这里，**只有这里一份**实现。
 *
 * 注意：这里只负责"把已经算好的行写成文件"，口径计算仍留在 engine / 视图的 exportRows，
 * 不要把判定逻辑搬进来。
 */
import ExcelJS from 'exceljs';
import { writeFileBytes } from './tauri';

/** CSV 转义：含逗号、引号、换行的字段要包起来，内部引号翻倍 */
function csvEscape(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * 写出分段成果表。
 * - `xlsx`：加粗深蓝表头、列宽 12（最后一列 42）、首行冻结——与软件一直交付的样式一致
 * - `csv`：带 BOM（Excel 直接双击不乱码）、CRLF 行尾
 * 返回写入的字节数，便于调用方（含 MCP）报告结果。
 */
export async function writeSegmentExport(
  kind: 'xlsx' | 'csv',
  path: string,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): Promise<number> {
  if (kind === 'csv') {
    const text = '﻿' + [headers, ...rows].map((r) => r.map((v) => csvEscape(String(v))).join(',')).join('\r\n');
    const bytes = new TextEncoder().encode(text);
    await writeFileBytes(path, bytes);
    return bytes.byteLength;
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('分段成果');
  ws.addRow([...headers]);
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  for (const r of rows) ws.addRow([...r]);
  ws.columns.forEach((col) => {
    col.width = 12;
  });
  ws.getColumn(headers.length).width = 42;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const buf = await wb.xlsx.writeBuffer();
  const bytes = new Uint8Array(buf as ArrayBuffer);
  await writeFileBytes(path, bytes);
  return bytes.byteLength;
}

/** 统一的成果表文件名口径（界面另存为与 MCP 导出用同一个名字规则） */
export function segmentExportBaseName(
  range: 'hole' | 'project',
  boreholeNumber: string | null | undefined,
  projectLabel: string | number | null | undefined,
): string {
  return range === 'hole' ? `分段成果_${boreholeNumber ?? 'unknown'}` : `分段成果_项目_${projectLabel ?? 'unknown'}`;
}
/**
 * SVG 文本 → PNG 字节（最终像素尺寸）。data URL 喂 Image 是刻意的：
 * Tauri CSP `img-src 'self' data:` 不放行 blob:，用 createObjectURL 必被拒（测评 P2-09）。
 */
export async function svgToPngBytes(svgText: string, wPx: number, hPx: number): Promise<Uint8Array> {
  const enc = new TextEncoder().encode(svgText);
  let bin = '';
  for (const b of enc) bin += String.fromCharCode(b);
  const src = `data:image/svg+xml;base64,${btoa(bin)}`;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = (): void => resolve(el);
    el.onerror = (): void => reject(new Error(`图面转位图失败：SVG ${svgText.length} 字符解码被拒`));
    el.src = src;
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(wPx));
  canvas.height = Math.max(1, Math.round(hPx));
  const ctx = canvas.getContext('2d');
  if (ctx == null) throw new Error('浏览器没有提供 2D 画布');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve): void => canvas.toBlob(resolve, 'image/png'));
  if (blob == null) throw new Error('PNG 编码失败');
  return new Uint8Array(await blob.arrayBuffer());
}
