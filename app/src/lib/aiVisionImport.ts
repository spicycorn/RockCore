/**
 * 手写 / 照片 → 导入（阶段 3）。
 *
 * 流程：图片 → 视觉模型按 v14 模板结构输出 JSON → 校验/清洗 → 填进内置 v14 模板的内存副本
 *      → 得到 xlsx 字节 → 走现有 `previewWorkbook` 校验（阻断/警告/问题清单）→ 用户确认后提交。
 * 铁律：识别结果只是"草稿"，必须经过现有的导入校验；这里不绕过任何阻断判定。
 */

import ExcelJS from 'exceljs';
import type { ImportPreview } from '../engine/excelImport';
import type { Evolve } from '../../../evolve/src/index';

export const VISION_HISTORY_KEY = 'evolve.vision.history';

export const VISION_SYSTEM_PROMPT = `你是岩心钻探现场记录识别助手。用户会发来一张或多张现场记录照片（手写或表格截图）。
请把照片里的岩心回次记录识别成下面这个 JSON（只输出 JSON，不要解释，不要用 markdown 代码块）：
{
  "boreholeNo": "ZK01" 或 null,
  "params": { "collarX": 数字, "collarY": 数字, "collarElev": 数字, "waterDepth": 数字, "azimuth": 数字, "dip": 数字, "measuredDepth": 数字 },
  "runs": [
    { "runNo": 1, "runLength": 1.2, "rock": "硬质岩"或null, "structure": "块状结构"或null, "hardness": "坚硬岩"或null, "pieces": [0.5, 0.5] }
  ]
}
规则：
- 看不清 / 没有的项不要猜：params 里没看到的键就不要写，其它字段写 null 或省略；
- 长度单位都是米（1.2 是 1.2 米，0.08 是 8 厘米）；runLength 是回次进尺（米）；
- pieces 是岩心段长度列表（米）；压碎到无法逐块记录的破碎段写成字符串「长度，破碎」，例如 "1.8，破碎"；
- rock 只能是 "硬质岩" 或 "软质岩"；structure / hardness 用中文标签（与软件下拉一致），不确定就 null；
- runNo 从 1 开始、按由浅到深排列；runs 至少要有 1 条。`;

export const VISION_USER_PROMPT = '请识别图片里的岩心回次记录，按约定的 JSON 输出。';

/** 模板参数区字段 → 值单元格列号（与 app/scripts/template-fields.mjs 的排版一致） */
export const VISION_PARAM_KEYS = [
  'collarX',
  'collarY',
  'collarElev',
  'waterDepth',
  'azimuth',
  'dip',
  'measuredDepth',
] as const;
export type VisionParamKey = (typeof VISION_PARAM_KEYS)[number];
const PARAM_COL: Record<VisionParamKey, number> = {
  collarX: 5,
  collarY: 9,
  collarElev: 13,
  waterDepth: 17,
  azimuth: 21,
  dip: 25,
  measuredDepth: 29,
};

export interface VisionRun {
  runNo?: number;
  runLength: number;
  rock?: string | null;
  structure?: string | null;
  hardness?: string | null;
  pieces: Array<number | string>;
}

export interface VisionRecord {
  boreholeNo: string | null;
  params: Partial<Record<VisionParamKey, number>>;
  runs: VisionRun[];
}

/** 去掉 markdown 代码围栏与前后废话，尽量拿到 JSON 主体 */
export function stripVisionFence(text: string): string {
  let t = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fenced != null) t = fenced[1].trim();
  if (!(t.startsWith('{') && t.endsWith('}'))) {
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) t = t.slice(start, end + 1);
  }
  return t;
}

/** 校验并清洗视觉模型的 JSON 输出；失败给可读错误（让用户重试或改用 Excel 导入） */
export function parseVisionJson(text: string): { ok: true; record: VisionRecord } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripVisionFence(text));
  } catch {
    return { ok: false, error: '模型返回的不是合法 JSON：可以再发一次让模型重新识别，或改用「导入 Excel」。' };
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '模型返回的 JSON 不是对象' };
  }
  const obj = parsed as Record<string, unknown>;

  let boreholeNo: string | null = null;
  if (obj.boreholeNo != null) {
    if (typeof obj.boreholeNo !== 'string') return { ok: false, error: 'boreholeNo 必须是字符串或 null' };
    const t = obj.boreholeNo.trim();
    boreholeNo = t === '' ? null : t;
  }

  const params: VisionRecord['params'] = {};
  if (obj.params != null) {
    if (typeof obj.params !== 'object' || Array.isArray(obj.params)) {
      return { ok: false, error: 'params 必须是对象' };
    }
    const p = obj.params as Record<string, unknown>;
    for (const key of VISION_PARAM_KEYS) {
      const v = p[key];
      if (v == null || v === '') continue;
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        return { ok: false, error: `params.${key} 必须是数字（看不清就省略）` };
      }
      params[key] = v;
    }
  }

  const runsRaw: unknown[] = Array.isArray(obj.runs) ? (obj.runs as unknown[]) : [];
  if (runsRaw.length === 0) return { ok: false, error: '没有识别出任何回次（runs 为空）' };
  const runs: VisionRun[] = [];
  for (let i = 0; i < runsRaw.length; i++) {
    const label = `第 ${i + 1} 个回次`;
    const raw: unknown = runsRaw[i];
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `${label} 不是对象` };
    }
    const r = raw as Record<string, unknown>;
    const runLength = r.runLength;
    if (typeof runLength !== 'number' || !Number.isFinite(runLength) || runLength <= 0) {
      return { ok: false, error: `${label} 的 runLength 必须是正数（米）` };
    }
    const run: VisionRun = { runLength, pieces: [] };
    if (r.runNo != null) {
      if (typeof r.runNo !== 'number' || !Number.isFinite(r.runNo)) {
        return { ok: false, error: `${label} 的 runNo 必须是数字` };
      }
      run.runNo = r.runNo;
    }
    for (const key of ['rock', 'structure', 'hardness'] as const) {
      const v = r[key];
      if (v == null) continue;
      if (typeof v !== 'string') return { ok: false, error: `${label} 的 ${key} 必须是文字或 null` };
      run[key] = v.trim() === '' ? null : v.trim();
    }
    if (!Array.isArray(r.pieces)) {
      return { ok: false, error: `${label} 的 pieces 必须是数组（每段长度或「长度，破碎」）` };
    }
    for (const pv of r.pieces) {
      if (typeof pv === 'number' && Number.isFinite(pv) && pv > 0) run.pieces.push(pv);
      else if (typeof pv === 'string' && pv.trim() !== '') run.pieces.push(pv.trim());
      else return { ok: false, error: `${label} 的 pieces 里有无法识别的段（只能是正数或「长度，破碎」）` };
    }
    runs.push(run);
  }
  return { ok: true, record: { boreholeNo, params, runs } };
}

/** 把识别结果填进 v14 模板的内存副本，产出 xlsx 字节（模板来自随安装包发布的那份） */
export async function recordToWorkbookBytes(record: VisionRecord, template: ArrayBuffer): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template);
  const ws = wb.getWorksheet('岩心记录');
  if (ws == null) throw new Error('模板里找不到「岩心记录」工作表');
  if (record.boreholeNo != null) ws.getCell(1, 2).value = record.boreholeNo;
  for (const key of VISION_PARAM_KEYS) {
    const v = record.params[key];
    if (v != null) ws.getCell(1, PARAM_COL[key]).value = v;
  }
  let row = 4;
  for (const run of record.runs) {
    if (run.runNo != null) ws.getCell(row, 1).value = run.runNo;
    ws.getCell(row, 2).value = run.runLength;
    if (run.rock != null) ws.getCell(row, 4).value = run.rock;
    if (run.structure != null) ws.getCell(row, 5).value = run.structure;
    if (run.hardness != null) ws.getCell(row, 6).value = run.hardness;
    for (let i = 0; i < run.pieces.length; i++) ws.getCell(row, 7 + i).value = run.pieces[i];
    row += 1;
  }
  const buffer = await wb.xlsx.writeBuffer();
  const bytes = buffer as unknown as ArrayBuffer | Uint8Array;
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

export interface VisionPreviewSummary {
  boreholeNo: string | null;
  rowCount: number;
  blockedCount: number;
  warningCount: number;
  segmentCount: number;
  segmentNote: string;
  issues: Array<{ rowNumber: number; runNo: number | null; status: string; messages: string[] }>;
}

/** 预览摘要（给抽屉里的确认文案用） */
export function summarizeVisionPreview(preview: ImportPreview): VisionPreviewSummary {
  return {
    boreholeNo: preview.boreholeNo,
    rowCount: preview.rows.length,
    blockedCount: preview.rows.filter((r) => r.status === 'blocked').length,
    warningCount: preview.rows.filter((r) => r.status === 'warning').length,
    segmentCount: preview.segments.length,
    segmentNote: preview.segmentNote,
    issues: preview.rows
      .filter((r) => r.status !== 'ok')
      .slice(0, 10)
      .map((r) => ({ rowNumber: r.rowNumber, runNo: r.runNo, status: r.status, messages: r.messages })),
  };
}

/** 让视觉实例识别图片并解析成结构化记录（独立历史键，不污染主对话） */
export async function recognizeVisionRecord(
  evolve: Pick<Evolve, 'send' | 'reset'>,
  images: string[],
  opts: { signal?: AbortSignal; hint?: string; onDelta?: (delta: string) => void } = {},
): Promise<{ ok: true; record: VisionRecord } | { ok: false; error: string }> {
  await evolve.reset();
  const text = opts.hint != null && opts.hint.trim() !== '' ? opts.hint.trim() : VISION_USER_PROMPT;
  let result;
  try {
    result = await evolve.send(text, {
      images,
      ...(opts.signal != null ? { signal: opts.signal } : {}),
      ...(opts.onDelta != null ? { onDelta: opts.onDelta } : {}),
    });
  } catch (ex) {
    const aborted = typeof ex === 'object' && ex !== null && (ex as { name?: unknown }).name === 'AbortError';
    if (aborted) return { ok: false, error: '已取消识别。' };
    return { ok: false, error: `识别失败：${ex instanceof Error ? ex.message : String(ex)}` };
  }
  return parseVisionJson(result.text);
}
