// 旧代次（v9/v10/v11 三表结构）整表翻译成 v14 再走同一条链；识别不出就拒收，不做逐格猜测。

import type { XlsWorkbook, XlsWorksheet } from './cells';
import { cellRawText } from './cells';
import {
  BROKEN_TAG,
  COL_HOLE_NO,
  COL_RUN_LEN,
  COL_RUN_NO,
  FIRST_DATA_ROW,
  FIRST_PIECE_COL,
  FRAG_SPLIT,
  HEADER_ROW,
  HINT_MAIN_A,
  SHEET_LEGACY,
  SHEET_MAIN,
} from './layout';

/**
 * v9 宽表（「数据录入」）→ v14 形内存工作簿。按「一回次三行」契约读：
 * 第 1 行 A=回次号、B=回次进尺(m)；第 2 行 B 列起 L1..L30 岩心段长度一段一格
 * （破碎段「长度，破碎」原样搬运）；第 3 行碎屑/标记行不参与计算。
 * 与契约不符的单元格报「工作表+行+列」原文，绝不静默丢段。
 * 产出直接进 v14 既有解析链：判定、归并、短段/破碎质检零复制。
 */
export function convertV9ToV14(
  WorkbookCtor: new () => XlsWorkbook,
  legacy: XlsWorksheet,
): { wb?: XlsWorkbook; error?: string } {
  const wb = new WorkbookCtor();
  const ws = wb.addWorksheet(SHEET_MAIN);
  // 孔号：表头区（前 3 行）找 DXK01 式代号；找不到留空——后续按文件名匹配孔（既有能力）
  let holeNo = '';
  for (let r = 1; r <= 3 && holeNo === ''; r++) {
    for (let c = 1; c <= 10; c++) {
      const m = /[A-Za-z]{1,4}\d{1,5}/.exec(cellRawText(legacy.getCell(r, c).value));
      if (m != null) {
        holeNo = m[0].toUpperCase();
        break;
      }
    }
  }
  ws.getCell(1, COL_HOLE_NO).value = holeNo;
  ws.getCell(HEADER_ROW, COL_RUN_NO).value = '回次号';
  ws.getCell(HEADER_ROW, COL_RUN_LEN).value = '回次进尺(m)';
  ws.getCell(HEADER_ROW, 3).value = 'RQD(%)';
  ws.getCell(HEADER_ROW, FIRST_PIECE_COL).value = '岩心段1';
  ws.getCell(FIRST_DATA_ROW - 1, 1).value = HINT_MAIN_A;

  const pieceLastCol = Math.min(legacy.columnCount, 31); // L1..L30 落在第 2..31 列
  let outRow = FIRST_DATA_ROW;
  let runs = 0;
  for (let r = 1; r <= legacy.actualRowCount; r++) {
    const noText = cellRawText(legacy.getCell(r, COL_RUN_NO).value);
    if (noText === '') continue;
    const runNo = Number(noText);
    if (!Number.isInteger(runNo) || runNo < 1) continue; // 标题/合计行：A 列不是回次号
    const lenText = cellRawText(legacy.getCell(r, COL_RUN_LEN).value).replace(/[mM]/g, '');
    const len = Number(lenText);
    if (lenText === '' || !Number.isFinite(len)) {
      return { error: `「${SHEET_LEGACY}」第 ${r} 行：回次 ${runNo} 的「回次进尺」读不到数值，已中止转换` };
    }
    ws.getCell(outRow, COL_RUN_NO).value = runNo;
    ws.getCell(outRow, COL_RUN_LEN).value = len;
    let col = FIRST_PIECE_COL;
    for (let c = 2; c <= pieceLastCol; c++) {
      const text = cellRawText(legacy.getCell(r + 1, c).value).trim();
      if (text === '') continue;
      const parts = text.split(FRAG_SPLIT).map((p) => p.trim());
      const num = Number(parts[0].replace(/[mM]/g, ''));
      const tagged = parts.slice(1).some((p) => p.includes(BROKEN_TAG));
      const ok = parts.length === 1 ? Number.isFinite(num) : tagged && Number.isFinite(num);
      if (!ok) {
        return {
          error: `「${SHEET_LEGACY}」第 ${r + 1} 行第 ${c} 列：岩心段「${text}」无法识别，已中止转换（不静默丢段）`,
        };
      }
      ws.getCell(outRow, col++).value = tagged ? text : num;
    }
    outRow++;
    runs++;
    r += 2; // 三行一组
  }
  if (runs === 0) {
    return { error: `「${SHEET_LEGACY}」里没认出任何回次（契约：一回次三行，第 1 行 A=回次号 B=进尺），已中止转换` };
  }
  return { wb };
}
