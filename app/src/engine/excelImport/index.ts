/**
 * 岩心回次统计 Excel 导入引擎（模板 v14：一行一回次，岩心段不限列数）。
 *
 * 版本兼容：v13 表（第 1 行只有钻孔编号）与 v14 表（第 1 行是钻孔参数区）都能导入，
 *   v12 及更早整表拒收。两版的派生指标与判级口径**完全一致**——参数区只多读出 holeParams，
 *   不参与任何计算，所以老表重导结果不变。
 *
 * 录入格式（全部长度单位为米，软件内部换算成 cm 判级）：
 *   「岩心记录」第 1 行是钻孔参数区：A1=「钻孔编号」标签、B1=孔号（选填，导入对话框展示并核对）；
 *   v14 起其后还有孔口X/Y、孔口高程、水位埋深、方位角、倾角、测量孔深，全部选填，按标签就近取值；
 *   第 2 行表头：回次号 | 回次进尺(m) | RQD(%) | 岩质 | 岩体结构类型 | 坚硬程度 | 岩心段1 | 岩心段2 | …
 *   第 3 行白底灰字填写提示（整行跳过），数据从第 4 行起。
 *     - 一个回次一行，行序 = 由浅到深的钻进顺序；
 *     - 岩心段从 G 列起一段一格、按由浅到深依次填，列数不限（空格跳过，保持顺序连贯）：
 *         纯数字（如 0.35）            = 一个岩心段的长度（不限大小，<10cm 的短段也逐段记录）；
 *         「长度，破碎」（如 1.8，破碎）  = 压碎到无法逐块记录的破碎段：直接判「破碎」，长度进深度链与出图；
 *     - RQD(%) 列为模板公式自动计算（只统计 ≥10cm 的段；仅现场参考），软件导入一律重算；
 *     - 岩质/结构/坚硬三列选填（现场顺手录），只认模板下拉的中文标签。
 * v13 起不再使用「长度,块数」碎屑写法：所有段逐段记长度，短段本身即完整性判断的输入。
 * 均一性仍是软件内判级参数；地下水、洞轴夹角由软件按孔参自动判定，均不在 Excel 中填。
 *
 * 数据链（三层，顺序不可颠倒）：
 *   回次记录段（每个破碎格独立成段并直接判破碎；连续正常格并成一段）
 *     → 岩体段（评价单元：相邻、平均间距相近的记录段归并，见 segments.ts）
 *       → 完整性分段（对归并段判级后入库）
 *
 * 铁律：
 *   · 全部派生指标由原始数据重算，不信任 Excel 公式列（RQD 列直接忽略）；
 *     n = 正常段格数（破碎段不计）；S = 记录段厚×100÷n (cm)（回次无破碎段时即 进尺×100÷n）；
 *     RQD = Σ(≥10cm 段长)÷段厚×100；取芯率 = Σ全部段长(含破碎)÷进尺×100；
 *   · 判级按「估算组数 + 平均间距 S」查表 F.0.4——组数由间距与 <10cm 短段平均块径估算
 *     （见 integrity.estimateJointSetCount）；破碎段不经判级，按 F.0.4 破碎行（无序结构）直接取「破碎」；
 *   · 先归并、后判级：归并只用原始量（进尺/段数/段长/岩质/破碎标记），不用判级结果；
 *   · 闭合校验按回次自动汇总：Σ全部段长 超过进尺×100（+1cm）阻断（多记不可能）；
 *     少于进尺属正常取芯损耗，不再警告，按 取芯率 = Σ全部段长÷进尺×100 记录；
 *   · 选填三列只认模板下拉的中文标签，认不出即阻断（宁停不错）；
 *   · 旧版模板（v9 宽表、v10/v11 长表、v12 碎屑「长度,块数」）整表拒收，指引重新下载。
 *
 * 本模块是纯函数（字节 → 预览），不触碰数据库；入库由 db 层完成。
 *
 * 目录分工：layout 模板列位与提示文本 · cells 格内取数与解析 · legacy 旧代次整表翻译 ·
 * rows 回次记录段与岩体段归并 · text 台账回显文本 · issues 数据体检与导出 · types 契约类型。
 * 界面只对接这里的 previewWorkbook 与出口符号，不伸进目录内部。
 */

// 类型用 `import type`：只存在于编译期，不进产物。
// ExcelJS 不在顶层引入：真正要用它的函数里 `await import('exceljs')` 用时再取——
// 这个模块被 store/app 与 ImportFlow 静态引用（属于首屏链路），顶层静态 import 会把
// 整个 exceljs 拖进首屏 chunk（拆包口径见 vite.config.ts 的 manualChunks）。

import type { RockSpecificationConfig } from '../config';

import { cellRawText, readHoleParams, readIntCell, readNumCell } from './cells';
import {
  COL_HARD,
  COL_HOLE_NO,
  COL_ROCK,
  COL_RUN_LEN,
  COL_RUN_NO,
  COL_STRUCT,
  FIRST_DATA_ROW,
  FIRST_PIECE_COL,
  HEADER_ROW,
  HINT_MAIN_A,
  LEGACY_MIX_REJECT,
  SHEET_INFO,
  SHEET_LEGACY,
  SHEET_MAIN,
  SHEET_V1011_CORE,
  SHEET_V1011_RUN,
  V1011_REJECT,
  V12_REJECT,
} from './layout';
import { convertV9ToV14 } from './legacy';
import type { RunEntry } from './rows';
import { emitRun, newImportRow, rebuildSegments } from './rows';
import type { ImportPreview } from './types';

export { normalizeHoleNo, duplicateHoleKeys } from './cells';
export { buildIssueList, ISSUE_COLUMNS, buildIssueWorkbook } from './issues';
export { TEMPLATE_PARAM_FIELDS, HINT_MAIN_A } from './layout';
export { rebuildSegments, applyDepthAnchor } from './rows';
export { runNoText, fragText, depthText, spacingText, statusText } from './text';
export type {
  ImportRowStatus,
  ImportRow,
  ImportSegment,
  ImportPreview,
  TemplateHoleParams,
  IssueLevel,
  IssueEntry,
  IssueExportRow,
} from './types';

/**
 * 解析模板工作簿（字节 → 预览）。config 提供判定表与归并阈值。
 * 返回 error ≠ null 表示整表拒收（版本不符/缺表/打不开）。
 */
export async function previewWorkbook(buffer: ArrayBuffer, config: RockSpecificationConfig): Promise<ImportPreview> {
  const preview: ImportPreview = {
    error: null,
    rows: [],
    segments: [],
    segmentNote: '',
    boreholeNo: null,
    holeParams: {},
    holeParamIssues: [],
    dataQualityNotes: [],
  };

  // 读表时才把 exceljs 拉下来（首次导入会多一个按需加载的网络请求，界面已有进度反馈）
  const ExcelJS = (await import('exceljs')).default;
  let workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (ex) {
    preview.error = `无法打开 Excel 文件：${ex instanceof Error ? ex.message : String(ex)}`;
    return preview;
  }

  // v9 宽表（「数据录入」，一回次三行 × L1..L30）先在内存重组为 v14 行形再走下面的既有解析——
  // 判定、归并、质检、短段/破碎处理与 v14 完全同一套，不复制第二份口径
  const legacySheet = workbook.worksheets.find((ws) => ws.name.trim() === SHEET_LEGACY);
  const mainSheet = workbook.worksheets.find((ws) => ws.name.trim() === SHEET_MAIN);
  if (legacySheet != null && mainSheet != null) {
    preview.error = LEGACY_MIX_REJECT;
    return preview;
  }
  if (legacySheet != null) {
    const conv = convertV9ToV14(ExcelJS.Workbook, legacySheet);
    if (conv.error != null) {
      preview.error = conv.error;
      return preview;
    }
    workbook = conv.wb!;
  }

  const findSheet = (name: string) => workbook.worksheets.find((ws) => ws.name.trim() === name);

  // 旧版模板整表拒收：旧格式读入 v13 会静默丢数据，必须挡在解析前
  if (findSheet(SHEET_V1011_RUN) != null || findSheet(SHEET_V1011_CORE) != null) {
    preview.error = V1011_REJECT;
    return preview;
  }
  if (findSheet(SHEET_INFO) != null) {
    preview.error = V12_REJECT;
    return preview;
  }
  const wsMain = findSheet(SHEET_MAIN);
  if (wsMain == null) {
    preview.error = `未找到「${SHEET_MAIN}」工作表，请使用模板文件填写（旧版模板请先在软件中重新下载）`;
    return preview;
  }

  // 表头识别（第 2 行）：缺关键表头 = 版本不符/表被改坏，拒收而不是逐行报错。
  const headerA = cellRawText(wsMain.getCell(HEADER_ROW, COL_RUN_NO).value);
  const headerB = cellRawText(wsMain.getCell(HEADER_ROW, COL_RUN_LEN).value);
  const headerC = cellRawText(wsMain.getCell(HEADER_ROW, 3).value);
  const headerG = cellRawText(wsMain.getCell(HEADER_ROW, FIRST_PIECE_COL).value);
  if (
    !headerA.includes('回次号') ||
    !headerB.includes('进尺') ||
    !headerC.includes('RQD') ||
    !headerG.includes('岩心段')
  ) {
    preview.error = `「${SHEET_MAIN}」第 2 行表头不符（应为：回次号 | 回次进尺(m) | RQD(%) | 岩质 | 岩体结构类型 | 坚硬程度 | 岩心段1 | 岩心段2 | …），请使用模板文件填写`;
    return preview;
  }

  // 选填三列（D/E/F）：整列留空 = 不填；出现任一列名则三列必须齐全且对位。
  const optHeader = [COL_ROCK, COL_STRUCT, COL_HARD].map((c) => cellRawText(wsMain.getCell(HEADER_ROW, c).value));
  if (optHeader.some((t) => t.length > 0)) {
    if (!optHeader[0].includes('岩质') || !optHeader[1].includes('结构') || !optHeader[2].includes('坚硬')) {
      preview.error = `「${SHEET_MAIN}」选填列表头不符（RQD 列后三列应为：岩质 | 岩体结构类型 | 坚硬程度；不用可整列留空，但不要改列名或调换顺序）`;
      return preview;
    }
  }

  // B1 = 钻孔编号（选填）：仅用于导入对话框核对，不参与计算。
  // 注意按原文读取：孔号写成纯数字（12）也要拿到 '12'，否则孔号核对与按孔号自动匹配全部失效。
  preview.boreholeNo = cellRawText(wsMain.getCell(1, COL_HOLE_NO).value) || null;
  // v14 参数区（选填）：只多读出 holeParams / holeParamIssues，不参与任何计算与判级
  readHoleParams(wsMain, preview);

  // ---- 读「岩心记录」：行序 = 深度序；岩心段读到实际用到的最后一列（不限 20 列）----
  const lastCol = Math.max(wsMain.columnCount, FIRST_PIECE_COL);
  const runs: RunEntry[] = [];
  const runByNo = new Map<number, RunEntry>();
  for (let r = FIRST_DATA_ROW; r <= wsMain.actualRowCount; r++) {
    if (cellRawText(wsMain.getCell(r, COL_RUN_NO).value) === HINT_MAIN_A) continue; // 提示行
    const runNo = readIntCell(wsMain.getCell(r, COL_RUN_NO));
    const len = readNumCell(wsMain.getCell(r, COL_RUN_LEN));
    const cells: RunEntry['cells'] = [];
    for (let c = FIRST_PIECE_COL; c <= lastCol; c++) {
      const cell = readNumCell(wsMain.getCell(r, c));
      if (cell.num == null && cell.text.length === 0) continue; // 空格跳过
      cells.push({ col: c, num: cell.num, text: cell.text });
    }
    const rockText = cellRawText(wsMain.getCell(r, COL_ROCK).value);
    const structText = cellRawText(wsMain.getCell(r, COL_STRUCT).value);
    const hardText = cellRawText(wsMain.getCell(r, COL_HARD).value);
    if (
      runNo == null &&
      len.num == null &&
      len.text.length === 0 &&
      cells.length === 0 &&
      rockText.length === 0 &&
      structText.length === 0 &&
      hardText.length === 0
    ) {
      continue; // 整行空白
    }
    const entry: RunEntry = { row: r, runNo, runLengthM: len.num, cells, rockText, structText, hardText };
    runs.push(entry);
    if (runNo != null) {
      if (runByNo.has(runNo)) {
        const bad = newImportRow(r);
        bad.runNo = runNo;
        bad.messages.push(`回次号 ${runNo} 在「${SHEET_MAIN}」中重复`);
        bad.status = 'blocked';
        preview.rows.push(bad);
        continue;
      }
      runByNo.set(runNo, entry);
    }
  }

  // ---- 逐回次校验 + 拆记录段 + 重算指标（行序 = 深度序）----
  let depthCursor = 0;
  for (const run of runs) {
    emitRun(preview, run, config, depthCursor);
    if (run.runLengthM != null && run.runLengthM > 0) depthCursor += run.runLengthM;
  }

  if (preview.rows.length === 0) {
    preview.error = `「${SHEET_MAIN}」中没有数据行`;
    return preview;
  }

  // 整表没有 <10cm 段是"从 RQD 表回填"的典型特征：间距偏大→完整性判级系统性偏乐观
  // （测评 P1-01）。只警告不拦截——真有短段的表不会触发，判级口径本身不动。
  const parsedRows = preview.rows.filter((r) => r.status !== 'blocked');
  if (parsedRows.length > 0 && parsedRows.every((r) => (r.fragCount ?? 0) === 0)) {
    preview.dataQualityNotes.push(
      '整表未见任何 <10cm 岩心短段记录：平均间距会偏大、完整性判级偏乐观（常见于用 RQD 表回填的旧数据）。如现场确有碎屑记录请补录后重新导入；确认本孔确无短段可忽略本提示',
    );
  }

  // 归并成完整性分段（预览默认锚点 0；导入时会按实际锚点重算）
  rebuildSegments(
    preview,
    preview.rows.filter((r) => r.status !== 'blocked'),
    config,
  );

  // 超长段（>20m）常把断层/软弱带平均掉（测评 P1-02）：给出段内最劣值让人看见，
  // 是否拆段由人判断——默认归并口径不动。
  for (const s of preview.segments) {
    if (s.thicknessM > 20) {
      preview.dataQualityNotes.push(
        `第 ${s.no} 段（${s.depthStart}~${s.depthEnd}m，厚 ${s.thicknessM}m）超过 20m：` +
          `段内最小回次 RQD ${s.minRqd}%、最小间距 ${s.minSpacingCm}cm——局部破碎带可能被段均值抹平，` +
          `可在分段视图核对后人工拆分`,
      );
    }
  }
  return preview;
}
