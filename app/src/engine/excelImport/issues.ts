// 数据体检：逐条问题出语义、级别、修法与建议，并可导出成带表头边线的 Excel 清单。

import { fmtMax } from './cells';
import { depthText, runNoText } from './text';
import type { ImportPreview, ImportRow, IssueEntry, IssueExportRow, IssueLevel } from './types';

/** 问题文案 → 建议修法。按顺序取第一条命中的规则，兜底给通用建议。 */
const ISSUE_FIX_RULES: Array<{ match: RegExp; fix: string }> = [
  { match: /缺少回次号/, fix: '在 A 列补回次号（由浅到深连续编号 1、2、3…）' },
  { match: /回次号.*重复/, fix: '把重复的回次号改成唯一编号；同一次回次拆多段记录时进尺只在首行填一次' },
  { match: /缺少进尺/, fix: '在 B 列补该回次的进尺(m)，不能留空' },
  { match: /进尺必须大于 0/, fix: '把进尺改成实际钻进深度（米，大于 0）' },
  { match: /岩质.*无法识别/, fix: 'D 列从下拉里选：硬质岩 / 软质岩（不要手打其它写法）' },
  { match: /岩体结构类型.*无法识别/, fix: '先选 D 列岩质，再在 E 列下拉里选对应的结构类型' },
  { match: /坚硬程度.*无法识别/, fix: 'F 列从下拉里选：坚硬岩 / 中硬岩 / 较软岩 / 软岩' },
  { match: /矛盾/, fix: '核对 D 列岩质与 E 列结构类型的搭配（软硬不能串选）' },
  { match: /为空但后面还有段/, fix: '把岩心段依次左移不留空格（中间空格会被跳过，但容易看错行）' },
  { match: /段长必须大于 0/, fix: '该格填实际段长（米），或者删掉这一格' },
  {
    match: /旧版碎屑写法/,
    fix: '改成逐段只填长度（米，短于 10 厘米也直接填 0.08）；压碎到无法逐块记录的填「长度，破碎」',
  },
  { match: /无法识别「/, fix: '正常段填长度（米，如 0.35）；破碎段填「长度，破碎」（如 1.8，破碎）' },
  { match: /没有任何岩心记录/, fix: '从 G 列起补记该回次的岩心段（一段一格，由浅到深）' },
  { match: /超过进尺|多记/, fix: '核对该回次：段长是不是重复录了一遍、或进尺(B 列)填小了——段长合计不能超过进尺' },
  { match: /平均间距 >500cm/, fix: '检查是否把厘米当米填了（模板一律用米：0.35 就是 35 厘米）' },
  { match: /不是数值，未写入孔参数/, fix: '参数区该项改成纯数值，或者留空回办公室补（非数值不会写库）' },
  { match: /模板|表头|表名|工作表/, fix: '用「文件 → 下载导入模板」重下模板，把数据整段搬过去；不要手改表名与表头' },
];
function fixFor(message: string): string {
  for (const rule of ISSUE_FIX_RULES) if (rule.match.test(message)) return rule.fix;
  return '按左侧描述修正该格后重新导入；拿不准就重下模板照着填';
}

/** 清单里给现场定位用的原文摘要：深度、进尺、段列表（一律按模板单位米显示） */
function issueSource(row: ImportRow): string {
  const pieces = row.pieces.length === 0 ? '无' : row.pieces.map((cm) => fmtMax(cm / 100, 2)).join(' / ');
  const advance = row.runTotalLengthM == null ? '—' : `${fmtMax(row.runTotalLengthM, 2)}m`;
  return `${depthText(row)}｜进尺 ${advance}｜段：${pieces}${row.broken ? '｜含破碎段' : ''}`;
}

/**
 * 把一次预览的红/黄问题整理成清单条目（体检模式与批量导入共用）。
 * 顺序固定：整表级 → 参数区 → 逐行（按 Excel 行序；每行每条问题各一条目），
 * 这样同一份数据导出的清单可逐行比对，不会因为对象遍历顺序变化而跳动。
 */
export function buildIssueList(preview: ImportPreview): IssueEntry[] {
  const list: IssueEntry[] = [];
  if (preview.error != null) {
    list.push({
      rowNumber: 0,
      runNo: null,
      runText: '整表',
      level: '阻断',
      message: preview.error,
      fix: fixFor(preview.error),
      source: '整张表',
    });
  }
  for (const issue of preview.holeParamIssues) {
    list.push({
      rowNumber: 1,
      runNo: null,
      runText: '参数区',
      level: '警告',
      message: issue,
      fix: fixFor(issue),
      source: '第 1 行钻孔参数区',
    });
  }
  for (const row of preview.rows) {
    if (row.status === 'ok' || row.messages.length === 0) continue;
    const level: IssueLevel = row.status === 'warning' ? '警告' : '阻断';
    for (const message of row.messages) {
      list.push({
        rowNumber: row.rowNumber,
        runNo: row.runNo,
        runText: runNoText(row),
        level,
        message,
        fix: fixFor(message),
        source: issueSource(row),
      });
    }
  }
  return list;
}

/** 问题清单导出的列顺序（现场按 钻孔编号/行号 排序分包补录） */
export const ISSUE_COLUMNS = [
  '文件名',
  '钻孔编号',
  '行号',
  '回次',
  '级别',
  '问题描述',
  '定位（深度｜进尺｜段列表）',
  '建议处理',
] as const;

/**
 * 把问题清单写成单表 xlsx（不拆多 sheet）：首行冻结 + 自动筛选，
 * 阻断红字、警告琥珀字，现场打开就能筛出自己那批孔。
 * 只产出字节，写盘由界面层做（引擎不碰文件系统）。
 */
export async function buildIssueWorkbook(rows: IssueExportRow[]): Promise<Uint8Array> {
  // 同上：只在真要写这份表时才加载 exceljs
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('问题清单');
  ws.addRow([...ISSUE_COLUMNS]);
  for (const r of rows) {
    ws.addRow([
      r.fileName,
      r.holeNo,
      r.issue.rowNumber === 0 ? '整表' : r.issue.rowNumber,
      r.issue.runText,
      r.issue.level,
      r.issue.message,
      r.issue.source,
      r.issue.fix,
    ]);
  }

  const header = ws.getRow(1);
  header.font = { bold: true };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 22;
  // 只冻结首行（不冻结列）：手机/小屏上看宽表也顺
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(rows.length + 1, 1), column: ISSUE_COLUMNS.length },
  };
  const widths = [26, 12, 8, 8, 8, 46, 34, 46];
  ws.columns.forEach((col, i) => {
    col.width = widths[i] ?? 16;
  });

  for (let r = 2; r <= rows.length + 1; r++) {
    const row = ws.getRow(r);
    row.alignment = { vertical: 'top', wrapText: true };
    // 级别列单独上色，扫一眼就知道哪些必须回现场补
    const levelCell = row.getCell(5);
    levelCell.font = { color: { argb: levelCell.value === '阻断' ? 'FFB00000' : 'FF8A5A00' }, bold: true };
    row.eachCell({ includeEmpty: true }, (cell) => {
      if (Number(cell.col) <= ISSUE_COLUMNS.length) cell.border = thinIssueBorder;
    });
  }
  // 整表加边框在循环里逐格做即可，这里只补表头边框
  header.eachCell({ includeEmpty: false }, (cell) => {
    cell.border = thinIssueBorder;
  });

  const buffer = await wb.xlsx.writeBuffer();
  const bytes = buffer as unknown as ArrayBuffer | Uint8Array;
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}
const thinIssueBorder = {
  top: { style: 'thin' as const, color: { argb: 'FFD5DBE3' } },
  bottom: { style: 'thin' as const, color: { argb: 'FFD5DBE3' } },
  left: { style: 'thin' as const, color: { argb: 'FFD5DBE3' } },
  right: { style: 'thin' as const, color: { argb: 'FFD5DBE3' } },
};
