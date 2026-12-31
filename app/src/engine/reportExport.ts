/**
 * 成果报表的 Excel 生成（计划 6·S5）。
 *
 * 只吃 reportModel 装配好的结构，不在这里再算一遍占比或抬头；
 * 字节交给 UI 层的 saveFileAs + writeFileBytes 写盘（引擎不碰文件系统）。
 *
 * 打印设置说两句：
 * · 成果表按 **A4 横向**排（12 列固定），没有开"缩放为一页宽"——列宽是死的，
 *   缩到一页宽在打印时字会糊；真要缩放应该改纸张或改列宽，而不是让 Excel 猜。
 * · 表头行同时设了冻结与 printTitles：屏幕上滚动认得出列名，打印跨页时每页重复表头。
 *
 * 颜色口径复用 lib/colors（它只依赖 engine/enums，不构成环）：
 * 围岩五色带在统计页、三维、柱状图、这张表里必须是同一批颜色，抄一份 hex 迟早分家。
 */

import ExcelJS from 'exceljs';
import { integrityColor, rockClassColor } from '../lib/colors';
import { IntegrityLevel, RockClass } from './enums';
import { REPORT_TITLE, type ReportModel, type ReportRow } from './reportModel';

const A4_PORTRAIT = 9;

const FONT = '宋体';

const thin = {
  top: { style: 'thin' as const, color: { argb: 'FFB7BEC8' } },
  bottom: { style: 'thin' as const, color: { argb: 'FFB7BEC8' } },
  left: { style: 'thin' as const, color: { argb: 'FFB7BEC8' } },
  right: { style: 'thin' as const, color: { argb: 'FFB7BEC8' } },
};

const HEAD_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE8EBEF' } };

/** 1 → A、12 → L（只用到两位以内，不去依赖 exceljs 内部工具名） */
function colLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) {
    const rem = (x - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

/**
 * Excel 要 AARRGGBB。lib/colors 里两种写法都有：`rgb(r,g,b)`（五色带）与 `#rrggbb`（灰）。
 * 认不出来就直接抛错——刚才这里悄悄兜底成黑色，打印出来就是一张"全黑类别"的表，
 * 而导出流程一切正常、没人会当场发现。
 */
function argb(color: string): string {
  const hex = color.trim().replace('#', '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `FF${hex.toUpperCase()}`;
  const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(color.trim());
  if (m != null) {
    const to2 = (v: string): string =>
      Math.max(0, Math.min(255, Number(v)))
        .toString(16)
        .padStart(2, '0')
        .toUpperCase();
    return `FF${to2(m[1])}${to2(m[2])}${to2(m[3])}`;
  }
  throw new Error(`报表填色认不出的颜色写法：「${color}」`);
}

/** 签字栏：打印姓名，或全部留空格供手签（两种模式都必须真的能签） */
function signValue(name: string, mode: ReportModel['signMode']): string {
  if (mode === 'blank') return '';
  return name;
}

const SHEET_TABLE = '成果表';
const SHEET_SHARE = '占比统计';
const SHEET_NOTES = '口径说明';

/** 表头列（顺序即列顺序；测试按这份清单核对结构） */
export const REPORT_TABLE_COLUMNS = [
  '孔号',
  '段号',
  '起始深度(m)',
  '终止深度(m)',
  '段厚(m)',
  '围岩类别',
  '完整程度',
  '人工',
  'RQD(%)',
  '间距(cm)',
  '回次',
  '备注',
] as const;

const COLUMN_WIDTHS = [10, 6, 11, 11, 9, 12, 12, 6, 8, 9, 6, 30];

function reportName(model: ReportModel): string {
  return model.projectLines.find((l) => l.label === '工程名称')?.value ?? '';
}

/** 导出文件名：工程名 + 表名 + 范围 + 日期；非法文件名字符替换掉 */
export function reportFileName(model: ReportModel, date = new Date()): string {
  const safe = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '_').trim();
  const scope = model.scope === 'project' ? `全项目${model.totals.boreholeCount}孔` : '单孔';
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${safe(reportName(model)) || '工程'}_${REPORT_TITLE}_${scope}_${stamp}.xlsx`;
}

function titleRow(ws: ExcelJS.Worksheet, text: string, cols: number, size = 16): void {
  const row = ws.addRow([text]);
  row.font = { name: FONT, size, bold: true };
  row.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.mergeCells(row.number, 1, row.number, cols);
  row.height = size >= 14 ? 26 : 20;
}

/** 信息行：A 列是标签，B 列起合并到表尾，值可以长（工程名、范围说明都放得下） */
function infoRow(ws: ExcelJS.Worksheet, label: string, value: string, cols: number): void {
  const row = ws.addRow([label, value]);
  row.getCell(1).font = { name: FONT, size: 10, bold: true };
  row.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' };
  row.getCell(2).font = { name: FONT, size: 10 };
  row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
  ws.mergeCells(row.number, 2, row.number, cols);
}

function pageSetup(ws: ExcelJS.Worksheet, orientation: 'landscape' | 'portrait'): void {
  ws.pageSetup = {
    paperSize: A4_PORTRAIT,
    orientation,
    fitToPage: false, // 明确不开"缩放为一页宽"
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { top: 0.6, left: 0.4, bottom: 0.6, right: 0.4, header: 0.25, footer: 0.25 },
  };
}

function classFill(row: ReportRow): string {
  // 未分类的灰也取自 rockClassColor(null)：与统计页、柱状图同一个灰，不在这里另挑一个色号
  return argb(rockClassColor(row.classKey == null ? null : (row.classKey as RockClass)));
}

function integrityFill(row: ReportRow): string {
  return argb(integrityColor(row.integrityLevel as IntegrityLevel));
}

function buildTableSheet(wb: ExcelJS.Workbook, model: ReportModel): void {
  const ws = wb.addWorksheet(SHEET_TABLE);
  const cols = REPORT_TABLE_COLUMNS.length;

  titleRow(ws, REPORT_TITLE, cols);
  for (const line of model.projectLines) infoRow(ws, `${line.label}：`, line.value, cols);

  const headRow = ws.addRow([...REPORT_TABLE_COLUMNS]);
  headRow.font = { name: FONT, size: 10, bold: true };
  headRow.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  headRow.height = 24;
  headRow.eachCell({ includeEmpty: false }, (cell) => {
    cell.fill = HEAD_FILL;
    cell.border = thin;
  });
  const headIndex = headRow.number;

  for (const r of model.rows) {
    const row = ws.addRow([
      r.boreholeNumber,
      r.seq,
      r.depthStart,
      r.depthEnd,
      r.thicknessM,
      r.classLabel,
      r.integrityLabel,
      r.overridden ? '人工' : '',
      r.rqd,
      r.spacingCm,
      r.runCount,
      r.note,
    ]);
    row.font = { name: FONT, size: 10 };
    row.alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(12).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    for (const c of [3, 4, 5]) row.getCell(c).numFmt = '0.00';
    row.getCell(9).numFmt = '0.0';
    row.getCell(10).numFmt = '0.0';
    const cls = row.getCell(6);
    cls.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: classFill(r) } };
    const integ = row.getCell(7);
    integ.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: integrityFill(r) } };
    if (r.overridden) row.getCell(8).font = { name: FONT, size: 10, bold: true };
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = thin;
    });
  }

  const sumRow = ws.addRow([
    `合计 ${model.totals.segmentCount} 段`,
    '',
    '',
    '',
    model.totals.thicknessM,
    '',
    '',
    '',
    '',
    '',
    '',
    model.unclassified.count > 0
      ? `未分类 ${model.unclassified.count} 段（${model.unclassified.thicknessM.toFixed(2)}m）`
      : '',
  ]);
  sumRow.font = { name: FONT, size: 10, bold: true };
  sumRow.getCell(5).numFmt = '0.00';
  sumRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.border = thin;
  });

  const blank = ws.addRow([]);
  blank.height = 8;

  const sign = [
    ['编制：', signValue(model.header.compiler, model.signMode)],
    ['审核：', signValue(model.header.reviewer, model.signMode)],
    ['日期：', model.generatedAt],
  ];
  for (const [label, value] of sign) {
    const row = ws.addRow([label, value]);
    row.font = { name: FONT, size: 10 };
    row.getCell(1).alignment = { horizontal: 'right' };
    // 留空手签时画一条下划线，让人知道这里该签而不是"没有这一栏"
    row.getCell(2).value = model.signMode === 'blank' ? '' : value;
    row.getCell(2).font = { name: FONT, size: 10 };
    row.getCell(2).alignment = { horizontal: 'left' };
    if (model.signMode === 'blank') {
      // 留空手签：只画一条签字线（exceljs 的边框没有 'none' 这个值，别硬拼四边）
      row.getCell(2).border = { bottom: { style: 'thin', color: { argb: 'FF444444' } } };
    }
  }

  ws.columns.forEach((col, i) => {
    col.width = COLUMN_WIDTHS[i] ?? 12;
  });
  // 冻结 + 跨页重复表头：屏幕滚动与打印都要认得出列名
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: headIndex }];
  pageSetup(ws, 'landscape');
  ws.pageSetup.printTitlesRow = `${headIndex}:${headIndex}`;
  ws.pageSetup.printArea = `A1:${colLetter(REPORT_TABLE_COLUMNS.length)}${ws.rowCount}`;
  ws.headerFooter = {
    oddHeader: `&L&9${reportName(model)}&C&11${REPORT_TITLE}&R&9第 &P / &N 页`,
    oddFooter: `&L&9勘察单位：${model.header.surveyUnit || '（未填，打印后手填）'}&R&9${model.generatedAt}`,
  };
}

function buildShareSheet(wb: ExcelJS.Workbook, model: ReportModel): void {
  const ws = wb.addWorksheet(SHEET_SHARE);
  titleRow(ws, `${REPORT_TITLE} · 占比统计`, 4, 14);
  infoRow(ws, '范围：', model.projectLines.find((l) => l.label === '范围')?.value ?? '', 4);
  infoRow(
    ws,
    '合计：',
    `${model.totals.boreholeCount} 个钻孔 / ${model.totals.segmentCount} 段 / 总厚 ${model.totals.thicknessM.toFixed(2)} m`,
    4,
  );
  ws.addRow([]);

  const block = (label: string, rows: { label: string; thicknessM: number; sharePct: number }[]): void => {
    const head = ws.addRow([label, '厚度 (m)', '占比 (%)']);
    head.font = { name: FONT, size: 10, bold: true };
    head.eachCell({ includeEmpty: false }, (cell) => {
      cell.fill = HEAD_FILL;
      cell.border = thin;
    });
    for (const r of rows) {
      const row = ws.addRow([r.label, r.thicknessM, r.sharePct]);
      row.font = { name: FONT, size: 10 };
      row.getCell(2).numFmt = '0.00';
      row.getCell(3).numFmt = '0.00';
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = thin;
      });
    }
    ws.addRow([]);
  };

  block('围岩类别占比（按段厚度加权）', model.classShares);
  block('完整程度占比（按段厚度加权）', model.integrityShares);

  const un = ws.addRow(['未分类段', model.unclassified.thicknessM, model.unclassified.sharePct]);
  un.font = { name: FONT, size: 10, bold: true };
  un.getCell(2).numFmt = '0.00';
  un.getCell(3).numFmt = '0.00';
  ws.addRow([]);

  const miss = ws.addRow(['交付前要看的缺项']);
  miss.font = { name: FONT, size: 11, bold: true };
  const list = model.missing.length > 0 ? model.missing : ['（无）'];
  for (const text of list) {
    const row = ws.addRow([text]);
    row.font = { name: FONT, size: 10 };
    row.getCell(1).alignment = { wrapText: true, vertical: 'top' };
    ws.mergeCells(row.number, 1, row.number, 4);
    row.height = 18;
  }

  ws.columns.forEach((col, i) => {
    col.width = [40, 12, 12, 12][i] ?? 14;
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  pageSetup(ws, 'portrait');
  ws.headerFooter = { oddFooter: `&R&9第 &P / &N 页` };
}

function buildNotesSheet(wb: ExcelJS.Workbook, model: ReportModel): void {
  const ws = wb.addWorksheet(SHEET_NOTES);
  titleRow(ws, `${REPORT_TITLE} · 口径说明`, 2, 14);
  const pairs: [string, string][] = [
    ['工程名称', reportName(model)],
    ['工程编号', model.projectLines.find((l) => l.label === '工程编号')?.value ?? ''],
    ['勘察单位', model.header.surveyUnit || '（未填，打印后手填）'],
    ['勘察单位来源', model.header.source.surveyUnit],
    ['编制', model.header.compiler || '（留空手签）'],
    ['编制来源', model.header.source.compiler],
    ['审核', model.header.reviewer || '（留空手签）'],
    ['审核来源', model.header.source.reviewer],
    ['签字栏模式', model.signMode === 'blank' ? '留空手签' : '打印姓名'],
    ['成果日期', model.generatedAt],
  ];
  for (const [k, v] of pairs) infoRow(ws, `${k}：`, v, 2);
  ws.addRow([]);
  for (const note of model.notes) {
    const row = ws.addRow([note]);
    row.font = { name: FONT, size: 10 };
    row.getCell(1).alignment = { wrapText: true, vertical: 'top' };
    ws.mergeCells(row.number, 1, row.number, 2);
    row.height = 30;
  }
  ws.getColumn(1).width = 96;
  ws.getColumn(2).width = 24;
  pageSetup(ws, 'portrait');
  ws.headerFooter = { oddFooter: `&R&9第 &P / &N 页` };
}

/** 生成工作簿字节（三个工作表：成果表 / 占比统计 / 口径说明） */
export async function buildReportWorkbook(model: ReportModel): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'RockCore';
  wb.created = new Date();
  buildTableSheet(wb, model);
  buildShareSheet(wb, model);
  buildNotesSheet(wb, model);
  const buffer = await wb.xlsx.writeBuffer();
  // 浏览器打包下 exceljs 可能给 {type:'Buffer',data:[...]} 形态——对它做
  // new Uint8Array(obj) 会得到全零字节（Tauri 侧报 invalid type: map），必须取 data
  const poly = buffer as unknown as { type?: string; data?: number[] };
  if (poly != null && poly.type === 'Buffer' && Array.isArray(poly.data)) return new Uint8Array(poly.data);
  // Node Buffer 是 Uint8Array 子类但带对象池引用，原样进 Tauri IPC 会被序列化成 map——
  // 一律 new 一遍拷成独立纯视图：不让调用方拿到能回写的活对象
  if (buffer instanceof Uint8Array) return new Uint8Array(buffer);
  return new Uint8Array(buffer as ArrayBuffer);
}
