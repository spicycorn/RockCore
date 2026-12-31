// 格内取数与解析：原文取值、数值解析、深度闭合容差、破碎段文本、孔参区、RQD 分子。

import type ExcelJS from 'exceljs';

import { BROKEN_TAG, FIRST_PIECE_COL, FRAG_SPLIT, RQD_MIN_PIECE_CM, TEMPLATE_PARAM_FIELDS } from './layout';
import type { ImportPreview, TemplateHoleParams } from './types';
import { tryParseDouble } from '../parse';

/**
 * 孔号归一化：全角→半角（NFKC）、去掉所有空白、统一小写。
 * 只用于「表内孔号对上库内孔号」这类匹配，不参与任何计算与展示（展示一律用原文）。
 * 同一个孔现场常被写成 ZK3 / ｚｋ３ / ZK 3，不归一化就会被当成两个孔，
 * 批量导入时既对不上已有孔、又会在批次内撞车。
 */
export function normalizeHoleNo(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * 批量导入的孔号冲突检测：返回批次内出现两次以上的归一化孔号。
 * 导入是「整体替换该孔全部数据」的语义，同一次批量里两个文件写同一个孔必然互相覆盖，
 * 先写的那次工作白做且不报错，所以冲突必须在提交前拦下来。
 */
export function duplicateHoleKeys(keys: Array<string | null | undefined>): Set<string> {
  const count = new Map<string, number>();
  for (const k of keys) {
    if (k == null || k === '') continue; // 表内没填孔号不参与撞车判定
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k));
}

// ---------------------------------------------------------------------------
// 数字格式化（对齐 C# 复合格式 {x:0.##} 一类输出）
// ---------------------------------------------------------------------------

/** 最多 maxDigits 位小数，去尾零（C# "0.##"） */
export function fmtMax(value: number, maxDigits: number): string {
  return String(Number(value.toFixed(maxDigits)));
}

/** 固定 digits 位小数（C# "0.00"） */
export function fmtFix(value: number, digits: number): string {
  return value.toFixed(digits);
}

// ---------------------------------------------------------------------------
// 单元格读取
// ---------------------------------------------------------------------------

export function cellRawText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  // 数字与布尔必须还原成文本：B1 孔号经常被写成纯数字（如 12），返回空串会让孔号核对与
  // 「按孔号自动匹配」整体失效（计划 2 的前置修复，计划 3 的批量匹配依赖它）。
  // 日期仍按空处理，避免把序列值当成有效文本塞进判断。
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return '';
  if (value instanceof Error) return '';
  if ('result' in value) return cellRawText(value.result as ExcelJS.CellValue);
  if ('richText' in value)
    return value.richText
      .map((p) => p.text)
      .join('')
      .trim();
  if ('text' in value) return String(value.text).trim();
  if ('error' in value) return '';
  return '';
}
function cellNum(cell: ExcelJS.Cell): number | null {
  const v = cell.value;
  if (v == null) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return tryParseDouble(v);
  if (typeof v === 'object' && !(v instanceof Date) && !(v instanceof Error) && 'result' in v) {
    const r = v.result;
    if (typeof r === 'number') return r;
    if (typeof r === 'string') return tryParseDouble(r);
  }
  return null;
}

/** 数值格：优先按数字读；读不到数字时返回原文本。两者皆空 = 未填。 */
export function readNumCell(cell: ExcelJS.Cell): { num: number | null; text: string } {
  const num = cellNum(cell);
  if (num != null) return { num, text: '' };
  return { num: null, text: cellRawText(cell.value) };
}
export function readIntCell(cell: ExcelJS.Cell): number | null {
  const v = cellNum(cell);
  return v != null ? Math.round(v) : null;
}

/**
 * 读第 1 行钻孔参数区（v14 新增；v13 老表读不到标签 → holeParams 为空，行为与改造前一致）。
 *
 * 模板里每个参数是「标签块 + 数值块」的合并区，但这里**不依赖合并跨度，也不依赖固定列号**：
 * 从左到右扫第 1 行，遇到已知标签，就把它右侧、到下一个标签之前的第一个非空格当值。
 * 这样用户在参数区里多加空格、或把合并拆掉，都不会读错位（错读坐标比读丢更危险）。
 * 填了却读不出数值的格不猜、不当 0，原样进 holeParamIssues 交给对话框报出来。
 */
export function readHoleParams(wsMain: ExcelJS.Worksheet, preview: ImportPreview): void {
  const lastCol = Math.max(wsMain.columnCount, FIRST_PIECE_COL);
  const row: Array<{ col: number; text: string; empty: boolean }> = [];
  for (let c = 1; c <= lastCol; c++) {
    const cell = wsMain.getCell(1, c);
    const text = cellRawText(cell.value);
    row.push({ col: c, text, empty: cell.value == null && text.length === 0 });
  }
  const isLabel = (t: string) => TEMPLATE_PARAM_FIELDS.some((f) => f.label === t);
  const labelCols = row.filter((x) => isLabel(x.text)).map((x) => ({ col: x.col, label: x.text }));
  for (let i = 0; i < labelCols.length; i++) {
    const from = labelCols[i].col;
    const to = i + 1 < labelCols.length ? labelCols[i + 1].col : lastCol + 1;
    const label = labelCols[i].label;
    const key = (TEMPLATE_PARAM_FIELDS.find((f) => f.label === label) as { key: keyof TemplateHoleParams }).key;
    for (let c = from + 1; c < to; c++) {
      const cell = row.find((x) => x.col === c);
      if (!cell || cell.empty || isLabel(cell.text)) continue; // 跳过空格与标签自身
      const num = cellNum(wsMain.getCell(1, c));
      if (num == null) {
        preview.holeParamIssues.push(`第 1 行「${label}」填的是「${cell.text}」，不是数值，未写入孔参数`);
      } else {
        preview.holeParams[key] = num;
      }
      break; // 标签右侧第一个非空格就是值格；再往右属于下一个字段
    }
  }
}

/**
 * 解析破碎段文本「长度，破碎」：
 *   长度可带单位 m/M（如 1.8m，破碎），逗号半角/全角都认；
 *   「长度,数字」= v12 及更早的碎屑「长度,块数」写法 → oldFrag（单独报错指引）。
 */
type BrokenParse = { kind: 'broken'; lengthCm: number } | { kind: 'oldFrag' } | { kind: 'bad' };
export function parseBrokenText(text: string): BrokenParse {
  const parts = text.split(FRAG_SPLIT);
  if (parts.length !== 2) return { kind: 'bad' };
  const lenNum = tryParseDouble(parts[0].trim().replace(/[mM]$/, ''));
  if (lenNum == null) return { kind: 'bad' };
  const tag = parts[1].trim();
  if (tag === BROKEN_TAG) {
    const lenCm = Math.round(lenNum * 100 * 100) / 100;
    return lenCm > 0 ? { kind: 'broken', lengthCm: lenCm } : { kind: 'bad' };
  }
  if (tryParseDouble(tag) != null) return { kind: 'oldFrag' };
  return { kind: 'bad' };
}

/** RQD 分子：≥10cm 段长合计（cm） */
export function rqdNumeratorCm(pieces: readonly number[]): number {
  return Math.round(pieces.reduce((s, p) => s + (p >= RQD_MIN_PIECE_CM ? p : 0), 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// 预览：解析 + 重算 + 校验 + 判级（不落库）
// ---------------------------------------------------------------------------

export type XlsWorkbook = InstanceType<typeof import('exceljs').Workbook>;
export type XlsWorksheet = XlsWorkbook['worksheets'][number];
