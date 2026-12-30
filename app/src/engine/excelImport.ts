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
 */

// 类型用 `import type`：只存在于编译期，不进产物。
// 真正要用 ExcelJS 的两个异步函数里改成 `await import('exceljs')` 用时再取——
// 这个模块被 store/app 与 ImportFlow 静态引用（属于首屏链路），顶层静态 import 会把
// 整个 exceljs 拖进首屏 chunk（计划 14·S3 拆包，见 vite.config.ts 的 manualChunks）。
import type ExcelJS from 'exceljs';
import {
  hardRockOnlyStructures,
  IntegrityLevel,
  RockHardnessLevel,
  RockStructureType,
  RockType,
  softRockOnlyStructures,
  parseHardnessLabel,
  parseRockTypeLabel,
  parseStructureLabel,
  rockStructureLabel,
  rockTypeLabel,
} from './enums';
import { judgeIntegrity } from './integrity';
import { buildOnePerRun, buildRockSegments, type RockMassRunInput } from './segments';
import type { RockSpecificationConfig } from './config';

// ---------------------------------------------------------------------------
// 预览数据结构
// ---------------------------------------------------------------------------

export type ImportRowStatus = 'ok' | 'warning' | 'blocked';

/** 预览单行 = 一个记录段（每个破碎格独立成段；连续正常格并成一段） */
export interface ImportRow {
  /** 「岩心记录」中该回次的行号（被阻断的脏行 = 其自身行号） */
  rowNumber: number;
  runNo: number | null;
  /** 本记录段厚度（m） */
  runLengthM: number | null;
  /** 本行所属回次的总进尺（m） */
  runTotalLengthM: number | null;
  /** 本行 <10cm 短段格数（碎屑平均块径的输入）；无短段/破碎段 = null */
  fragCount: number | null;
  /** 本行 <10cm 短段累计长度（cm）；无短段/破碎段 = null */
  fragLengthCm: number | null;
  /** true = 破碎段（现场记「长度，破碎」）：直接判破碎，不参与 n/S/RQD */
  broken: boolean;
  /** 正常段长度列表（cm，按由浅到深，含 <10cm 短段） */
  pieces: number[];
  /** 本行所属回次拆出的记录段数（1 = 未拆段） */
  runRowCount: number;
  /** 本行是该回次内由浅到深的第几段（1 起） */
  runPartIndex: number;

  readonly pieceCount: number;
  /** 本行全部正常段累计长度（cm，含短段） */
  readonly totalLengthCm: number;

  rqd: number | null;
  /** 取芯率（%，回次级 = Σ全部段长(含破碎)÷进尺×100）；无进尺或无记录 → null */
  recoveryPct: number | null;
  depthStart: number;
  depthEnd: number;
  totalPieces: number;
  jointCount: number;
  avgSpacingCm: number;
  level: IntegrityLevel;

  status: ImportRowStatus;
  messages: string[];
  /** 归入的完整性分段编号（1 起；0 = 未归入，如被阻断行） */
  segmentNo: number;

  /** 选填列：岩质（回次级，作用于本回次全部记录段） */
  rockType: RockType;
  /** 选填列：岩体结构类型 */
  structureType: RockStructureType;
  /** 选填列：坚硬程度 */
  hardness: RockHardnessLevel;
}

/** 完整性分段（岩体段）：由相邻、平均间距相近的记录段归并而成，规范意义上的评价单元 */
export interface ImportSegment {
  no: number;
  depthStart: number;
  depthEnd: number;
  thicknessM: number;
  runCount: number;
  totalPieces: number;
  spacingCm: number;
  rqd: number;
  level: IntegrityLevel;
  /** 组内首个已填的岩质（都没填 = NotSet），入库后作为 F.0.2 初值 */
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
  /** 展示用：段内最小回次 RQD%（识别被段均值抹平的软弱带）；不进判定 */
  minRqd: number;
  /** 展示用：段内最小回次平均间距 cm（破碎段行不计入）；不进判定 */
  minSpacingCm: number;
}

export interface ImportPreview {
  error: string | null;
  rows: ImportRow[];
  /** 归并后的完整性分段（= 实际写入数据库的内容） */
  segments: ImportSegment[];
  /** 归并口径说明，直接展示在导入对话框底部 */
  segmentNote: string;
  /** 「岩心记录」B1 的钻孔编号（未填 = null），用于与当前选中钻孔核对 */
  boreholeNo: string | null;
  /** v14 参数区读到的孔参数（只含模板里非空且是数值的项；v13 老表 = 空对象） */
  holeParams: TemplateHoleParams;
  /** 参数区里填了但读不出数值的格：原样报给对话框，不猜、不当 0 用 */
  holeParamIssues: string[];
  /** 孔级数据质量提示（非阻断）：整表特征异常时在此说明，对话框与 MCP 预览共用 */
  dataQualityNotes: string[];
}

/** 模板第 1 行参数区可读到的孔参数（全部选填，单位：坐标/高程/长度=米，角度=度） */
export interface TemplateHoleParams {
  collarX?: number;
  collarY?: number;
  collarElev?: number;
  waterDepth?: number;
  azimuth?: number;
  dip?: number;
  measuredDepth?: number;
}

/**
 * 参数区标签 → 字段。标签文本必须与 app/scripts/template-fields.mjs 的 PARAM_FIELDS 逐字一致；
 * 两边不一致会被 app/scripts/validate-template.mjs 的「参数标签同源」校验判红（CI 覆盖）——
 * 防止模板改了标签、引擎还按旧标签读，参数区静默读不到值。
 */
export const TEMPLATE_PARAM_FIELDS: Array<{ key: keyof TemplateHoleParams; label: string }> = [
  { key: 'collarX', label: '孔口X(m)' },
  { key: 'collarY', label: '孔口Y(m)' },
  { key: 'collarElev', label: '孔口高程(m)' },
  { key: 'waterDepth', label: '水位埋深(m)' },
  { key: 'azimuth', label: '方位角(°)' },
  { key: 'dip', label: '倾角(°)' },
  { key: 'measuredDepth', label: '测量孔深(m)' },
];

// ---------------------------------------------------------------------------
// 常量（模板 v13 列序；提示行文本与 make-template.mjs 逐字一致）
// ---------------------------------------------------------------------------

const SHEET_MAIN = '岩心记录';
const SHEET_INFO = '基本信息'; // v12 及更早单独成表
const SHEET_LEGACY = '数据录入'; // v9 及更早
const SHEET_V1011_RUN = '回次表'; // v10/v11
const SHEET_V1011_CORE = '岩心表'; // v10/v11

const HEADER_ROW = 2;
const FIRST_DATA_ROW = 4; // 第 3 行是填写提示行

const COL_HOLE_NO = 2; // B1 = 钻孔编号
const COL_RUN_NO = 1;
const COL_RUN_LEN = 2;
// 第 3 列（C）= RQD(%)：模板公式列，引擎忽略（导入一律重算）
const COL_ROCK = 4;
const COL_STRUCT = 5;
const COL_HARD = 6;
/** 岩心段格：G 列起一段一格，列数不限（读到实际用到的最后一列） */
const FIRST_PIECE_COL = 7;

/** 第 3 行提示行 A 列原文：整行按提示跳过（防用户插行后误读） */
export const HINT_MAIN_A = '整数，从1开始，一个回次填一行，按钻进顺序由浅到深';

/** 完整段下限（cm）：10cm。RQD 只统计 ≥10cm 的段。 */
const RQD_MIN_PIECE_CM = 10;

/** 深度闭合容差（cm）：1mm 级量测误差。 */
const CLOSURE_TOL_CM = 1.0;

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

/** 格内文本分隔符：半角/全角逗号都认 */
const FRAG_SPLIT = /[,，]/;

/** 破碎段标记：「长度，破碎」（长度可带单位 m/M） */
const BROKEN_TAG = '破碎';

/** 「数据录入」与「岩心记录」同时存在（手工复制混表）时仍然拒收 */
const LEGACY_MIX_REJECT =
  '文件里同时有「数据录入」（v9 宽表）和「岩心记录」（v14）两张表——无法确定哪张是准的，请删掉多余的表再导入';

/** v10/v11 长表拒收文案 */
const V1011_REJECT =
  '这是旧版模板（v10/v11：「回次表」+「岩心表」长表，一段一行）。当前模板（v14）改为一行一回次：' +
  '「岩心记录」表每回次一行，岩心段从 G 列起一段一格、列数不限——每段只填长度（米），' +
  '压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎），RQD 列自动计算。' +
  '请用「下载导入模板」重新下载，把数据按新格式整理后再导入';

/** v12 拒收文案（基本信息单独成表 + 碎屑「长度,块数」+ 20 列上限） */
const V12_REJECT =
  '这是上一版模板（v12：「基本信息」单独成表，碎屑记「长度,块数」，岩心段限 20 列）。当前模板（v14）：' +
  '第 1 行是钻孔参数区：钻孔编号填 B1（v14 起孔口坐标、水位、方位角、倾角等也在该行选填）；RQD 移到 C 列，岩质/结构/坚硬移到 D..F 列，' +
  '岩心段从 G 列起一段一格、列数不限；所有岩心段逐段只填长度（米，短于10厘米也直接填数字），' +
  '压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎）。' +
  '请用「下载导入模板」重新下载，把数据按新格式整理后再导入';

// ---------------------------------------------------------------------------
// 数字格式化（对齐 C# 复合格式 {x:0.##} 一类输出）
// ---------------------------------------------------------------------------

/** 最多 maxDigits 位小数，去尾零（C# "0.##"） */
function fmtMax(value: number, maxDigits: number): string {
  return String(Number(value.toFixed(maxDigits)));
}

/** 固定 digits 位小数（C# "0.00"） */
function fmtFix(value: number, digits: number): string {
  return value.toFixed(digits);
}

// ---------------------------------------------------------------------------
// 单元格读取
// ---------------------------------------------------------------------------

/** 与 C# double.TryParse(NumberStyles.Float, InvariantCulture) 对齐的严格数字解析 */
function tryParseDouble(text: string): number | null {
  const s = text.trim();
  if (s.length === 0) return null;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function cellRawText(value: ExcelJS.CellValue): string {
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
function readNumCell(cell: ExcelJS.Cell): { num: number | null; text: string } {
  const num = cellNum(cell);
  if (num != null) return { num, text: '' };
  return { num: null, text: cellRawText(cell.value) };
}

function readIntCell(cell: ExcelJS.Cell): number | null {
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
function readHoleParams(wsMain: ExcelJS.Worksheet, preview: ImportPreview): void {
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

function parseBrokenText(text: string): BrokenParse {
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
function rqdNumeratorCm(pieces: readonly number[]): number {
  return Math.round(pieces.reduce((s, p) => s + (p >= RQD_MIN_PIECE_CM ? p : 0), 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// 内部结构
// ---------------------------------------------------------------------------

/** 「岩心记录」的一行（一个回次） */
interface RunEntry {
  row: number;
  runNo: number | null;
  runLengthM: number | null;
  /** 非空的岩心段格（按列序 = 由浅到深） */
  cells: Array<{ col: number; num: number | null; text: string }>;
  /** 选填三列的原始文本（解析与报错在 emitRun 逐回次做） */
  rockText: string;
  structText: string;
  hardText: string;
}

/** 回次自动拆出的一个记录段：正常段（pieces）或破碎段（broken）。 */
interface SubSeg {
  pieces: number[];
  /** true = 破碎段：直接判破碎，不参与 n/S/RQD */
  broken: boolean;
  /** 本段 <10cm 短段格数；无短段 = null */
  fragCount: number | null;
  /** 本段 <10cm 短段累计长度（cm）；无短段 = null */
  fragLengthCm: number | null;
  thicknessCm: number;
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
}

function newImportRow(rowNumber: number): ImportRow {
  const row: ImportRow = {
    rowNumber,
    runNo: null,
    runLengthM: null,
    runTotalLengthM: null,
    fragCount: null,
    fragLengthCm: null,
    broken: false,
    pieces: [],
    runRowCount: 1,
    runPartIndex: 1,
    pieceCount: 0,
    totalLengthCm: 0,
    rqd: null,
    recoveryPct: null,
    depthStart: 0,
    depthEnd: 0,
    totalPieces: 0,
    jointCount: 0,
    avgSpacingCm: 0,
    level: IntegrityLevel.Unknown,
    status: 'ok',
    messages: [],
    segmentNo: 0,
    rockType: RockType.NotSet,
    structureType: RockStructureType.NotSet,
    hardness: RockHardnessLevel.NotSet,
  };
  // pieceCount / totalLengthCm 由 pieces 派生（对齐 C# 只读属性）
  Object.defineProperty(row, 'pieceCount', { get: () => row.pieces.length, enumerable: true });
  Object.defineProperty(row, 'totalLengthCm', {
    get: () => Math.round(row.pieces.reduce((s, p) => s + p, 0) * 100) / 100,
    enumerable: true,
  });
  return row;
}

// ---------------------------------------------------------------------------
// 预览：解析 + 重算 + 校验 + 判级（不落库）
// ---------------------------------------------------------------------------

type XlsWorkbook = InstanceType<typeof import('exceljs').Workbook>;
type XlsWorksheet = XlsWorkbook['worksheets'][number];

/**
 * v9 宽表（「数据录入」）→ v14 形内存工作簿。按「一回次三行」契约读：
 * 第 1 行 A=回次号、B=回次进尺(m)；第 2 行 B 列起 L1..L30 岩心段长度一段一格
 * （破碎段「长度，破碎」原样搬运）；第 3 行碎屑/标记行不参与计算。
 * 与契约不符的单元格报「工作表+行+列」原文，不静默丢段（重测 R-05）。
 * 产出直接进 v14 既有解析链：判定、归并、短段/破碎质检零复制。
 */
function convertV9ToV14(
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
  // 判定、归并、质检、短段/破碎处理与 v14 完全同一套（重测 R-05），不复制第二份口径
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

// ---------------------------------------------------------------------------
// 回次解析：校验 → 拆记录段 → 重算指标
// ---------------------------------------------------------------------------

function emitRun(preview: ImportPreview, run: RunEntry, config: RockSpecificationConfig, depthCursor: number): void {
  const errors: string[] = [];
  const warns: string[] = [];
  const runLabel = `回次 ${run.runNo ?? `?(第${run.row}行)`}`;

  if (run.runNo == null) errors.push(`「${SHEET_MAIN}」第 ${run.row} 行缺少回次号`);
  if (run.runLengthM == null) errors.push(`${runLabel} 缺少进尺（B 列）`);
  else if (run.runLengthM <= 0) errors.push(`${runLabel} 进尺必须大于 0`);

  // ===== 选填三列（回次级）：只认模板下拉的中文标签，认不出即阻断（宁停不错）=====
  const rockType = parseRockTypeLabel(run.rockText);
  const structureType = parseStructureLabel(run.structText);
  const hardness = parseHardnessLabel(run.hardText);
  if (run.rockText.length > 0 && rockType == null) {
    errors.push(`${runLabel}：岩质「${run.rockText}」无法识别（下拉选：硬质岩/软质岩）`);
  }
  if (run.structText.length > 0 && structureType == null) {
    errors.push(`${runLabel}：岩体结构类型「${run.structText}」无法识别（选岩质后从下拉选择）`);
  }
  if (run.hardText.length > 0 && hardness == null) {
    errors.push(`${runLabel}：坚硬程度「${run.hardText}」无法识别（下拉选：坚硬岩/中硬岩/较软岩/软岩）`);
  }
  if (rockType === RockType.HardRock && structureType != null && softRockOnlyStructures.has(structureType)) {
    errors.push(
      `${runLabel}：结构「${rockStructureLabel[structureType]}」属软质岩，与岩质「${rockTypeLabel[RockType.HardRock]}」矛盾，请核对下拉选择`,
    );
  }
  if (rockType === RockType.SoftRock && structureType != null && hardRockOnlyStructures.has(structureType)) {
    errors.push(
      `${runLabel}：结构「${rockStructureLabel[structureType]}」属硬质岩，与岩质「${rockTypeLabel[RockType.SoftRock]}」矛盾，请核对下拉选择`,
    );
  }
  const params = {
    rockType: rockType ?? RockType.NotSet,
    structureType: structureType ?? RockStructureType.NotSet,
    hardness: hardness ?? RockHardnessLevel.NotSet,
  };

  // ===== 逐格解析岩心段：纯数字 = 正常段（不限长短）；「长度，破碎」= 破碎段 =====
  const intervals: Array<{
    isPiece: boolean;
    lengthCm: number;
    label: string;
    rockType: RockType;
    structureType: RockStructureType;
    hardness: RockHardnessLevel;
  }> = [];
  let sumAll = 0; // Σ全部段长（含破碎），闭合校验与取芯率的分子
  let pieceCount = 0; // 正常段格数 n（破碎段不计）
  let brokenCount = 0;
  let prevCol = FIRST_PIECE_COL - 1;
  for (const cell of run.cells) {
    const label = `${runLabel} 岩心段${cell.col - FIRST_PIECE_COL + 1}`;
    if (cell.col > prevCol + 1) {
      warns.push(`${runLabel}：岩心段${prevCol + 1 - FIRST_PIECE_COL + 1} 为空但后面还有段，其后各段按顺序连续处理`);
    }
    prevCol = cell.col;

    if (cell.num != null) {
      // 正常段（纯数字，v13 起 <10cm 的短段也直接填数字）
      if (cell.num <= 0) {
        errors.push(`${label}：段长必须大于 0`);
        continue;
      }
      const lenCm = Math.round(cell.num * 100 * 100) / 100;
      intervals.push({ isPiece: true, lengthCm: lenCm, label, ...params });
      sumAll += lenCm;
      pieceCount++;
      continue;
    }

    // 文本格：只认「长度，破碎」
    const parsed = parseBrokenText(cell.text);
    if (parsed.kind === 'broken') {
      intervals.push({ isPiece: false, lengthCm: parsed.lengthCm, label, ...params });
      sumAll += parsed.lengthCm;
      brokenCount++;
      continue;
    }
    if (parsed.kind === 'oldFrag') {
      errors.push(
        `${label}：「${cell.text}」是旧版碎屑写法——v13 起逐段记录长度（短于10厘米也直接填数字）；压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎）`,
      );
      continue;
    }
    errors.push(`${label}：无法识别「${cell.text}」——正常段填长度（米，如 0.35），破碎段填 长度，破碎（如 1.8，破碎）`);
  }

  const runLenPositive = run.runLengthM != null && run.runLengthM > 0;
  if (runLenPositive && pieceCount === 0 && brokenCount === 0 && errors.length === 0) {
    errors.push(`${runLabel} 没有任何岩心记录（G 列起全空），无法判级`);
  }

  // ===== 深度闭合校验：多记阻断；少记为正常取芯损耗（取芯率），不警告 =====
  const targetCm = runLenPositive ? (run.runLengthM as number) * 100 : 0;
  const diff = sumAll - targetCm;
  if (runLenPositive && errors.length === 0 && run.cells.length > 0 && diff > CLOSURE_TOL_CM) {
    errors.push(`段长合计 ${fmtMax(sumAll, 1)}cm 超过进尺 ${fmtMax(targetCm, 1)}cm（多记 ${fmtMax(diff, 1)}cm）`);
  }
  // 取芯率（%）：现场记录长度 < 进尺属正常（取芯损耗），只记录不警告
  const recoveryPct =
    runLenPositive && run.cells.length > 0 && sumAll > 0
      ? Math.min(100, Math.round((sumAll / targetCm) * 100 * 100) / 100)
      : null;

  // ===== 拆记录段：连续正常段并成一段；每个破碎段独立 =====
  // v13 选填参数是回次级，回次内不存在并段冲突；跨回次冲突由 rebuildSegments 取先填值。
  const subs: SubSeg[] = [];
  let cur: number[] = [];
  const flushPieces = (): void => {
    if (cur.length === 0) return;
    const frags = cur.filter((p) => p < RQD_MIN_PIECE_CM);
    subs.push({
      pieces: cur,
      broken: false,
      fragCount: frags.length > 0 ? frags.length : null,
      fragLengthCm: frags.length > 0 ? Math.round(frags.reduce((s, p) => s + p, 0) * 100) / 100 : null,
      thicknessCm: Math.round(cur.reduce((s, p) => s + p, 0) * 100) / 100,
      ...params,
    });
    cur = [];
  };
  for (const iv of intervals) {
    if (iv.isPiece) {
      cur.push(iv.lengthCm);
      continue;
    }
    flushPieces();
    subs.push({ pieces: [], broken: true, fragCount: null, fragLengthCm: null, thicknessCm: iv.lengthCm, ...params });
  }
  flushPieces();
  if (subs.length === 0) {
    subs.push({
      pieces: [],
      broken: false,
      fragCount: null,
      fragLengthCm: null,
      thicknessCm: targetCm,
      rockType: RockType.NotSet,
      structureType: RockStructureType.NotSet,
      hardness: RockHardnessLevel.NotSet,
    });
  }
  if (runLenPositive && subs.length > 0) {
    // 深度链严格等于进尺：差额计入回次底部
    subs[subs.length - 1].thicknessCm += targetCm - subs.reduce((s, x) => s + x.thicknessCm, 0);
  }

  let d = depthCursor;
  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    const row = newImportRow(run.row);
    row.runNo = run.runNo;
    row.runLengthM = Math.round((sub.thicknessCm / 100) * 10000) / 10000;
    row.runTotalLengthM = run.runLengthM;
    row.fragCount = sub.fragCount;
    row.fragLengthCm = sub.fragLengthCm;
    row.broken = sub.broken;
    row.runRowCount = subs.length;
    row.runPartIndex = i + 1;
    row.pieces.push(...sub.pieces);
    row.rockType = sub.rockType;
    row.structureType = sub.structureType;
    row.hardness = sub.hardness;

    const sn = row.pieces.length; // n = 正常段格数（破碎段不计）
    row.totalPieces = sn;
    row.jointCount = Math.max(0, sn - 1);
    const thkCm = sub.thicknessCm;
    // 小数位与判定口径一致：RQD、平均间距均保留 2 位
    row.rqd = thkCm > 0 ? Math.round((rqdNumeratorCm(row.pieces) / thkCm) * 100 * 100) / 100 : 0;
    row.recoveryPct = recoveryPct;
    row.avgSpacingCm = sn > 0 && thkCm > 0 ? Math.round((thkCm / sn) * 100) / 100 : 0;
    row.depthStart = Math.round(d * 1000) / 1000;
    row.depthEnd = Math.round((d + (row.runLengthM as number)) * 1000) / 1000;
    d += row.runLengthM as number;

    if (sub.broken) {
      // 破碎段：不经判级，按 F.0.4 破碎行（无序结构）直接取「破碎」
      row.level = IntegrityLevel.Broken;
    } else {
      // 碎屑平均块径（cm）：本段 <10cm 短段的平均值；无短段 → NaN
      const fragMean =
        (row.fragCount ?? 0) > 0 && row.fragLengthCm != null
          ? row.fragLengthCm / (row.fragCount as number)
          : Number.NaN;
      row.level = judgeIntegrity(
        row.avgSpacingCm,
        config.integrityLevelCriteria,
        fragMean,
        config.thresholds.fragMeanSizeThresholdCm,
      );
      if (row.avgSpacingCm > 500 && errors.length === 0) {
        row.messages.push('平均间距 >500cm，疑似长度按 cm 误填（模板单位米）');
      }
    }

    row.messages.push(...errors);
    row.messages.push(...warns);
    row.status = errors.length > 0 ? 'blocked' : warns.length > 0 || row.messages.length > 0 ? 'warning' : 'ok';

    preview.rows.push(row);
  }
}

// ---------------------------------------------------------------------------
// 归并：记录段 → 完整性分段
// ---------------------------------------------------------------------------

/**
 * 把参与入库的记录段归并成完整性分段，并回填每行的段号。
 * 归并只在"将入库的行"之间进行：被排除/阻断的行留下深度空洞，天然成为分界。
 * 预览与导入各调用一次（导入时深度锚点可能已改，需按新深度重算）。
 */
export function rebuildSegments(
  preview: ImportPreview,
  groupable: readonly ImportRow[],
  config: RockSpecificationConfig,
): void {
  preview.segments = [];
  for (const row of preview.rows) row.segmentNo = 0;

  const thresholds = config.thresholds;

  // 一个回次拆出的多个子段共用 rowNumber，归并回填改用列表序号做键
  const sources = groupable.filter((r) => (r.runLengthM ?? 0) > 0);
  const byKey = new Map<number, ImportRow>();
  const inputs: RockMassRunInput[] = [];
  for (let i = 0; i < sources.length; i++) {
    const r = sources[i];
    byKey.set(i, r);
    inputs.push({
      key: i,
      depthStart: r.depthStart,
      depthEnd: r.depthEnd,
      totalPieces: r.totalPieces,
      // RQD 分子只算 ≥10cm 段；破碎段贡献 0
      totalLengthCm: r.broken ? 0 : rqdNumeratorCm(r.pieces),
      // <10cm 短段参与碎屑平均块径；破碎段不参与（它自成一档）
      fragCount: r.broken ? 0 : (r.fragCount ?? 0),
      fragLengthCm: r.broken ? 0 : (r.fragLengthCm ?? 0),
      // 破碎段强制与正常段分界
      broken: r.broken,
      // Excel 选填列带来的岩质参与强制分界（未填=0 不设限）
      rockTypeKey: r.rockType,
    });
  }

  const built = thresholds.mergeRunsIntoRockSegments
    ? buildRockSegments(inputs, thresholds.rockSegmentMinThicknessM, thresholds.rockSegmentSpacingToleranceRatio)
    : buildOnePerRun(inputs);

  let no = 0;
  for (const seg of built) {
    no++;
    const srcRows = seg.runs.map((run) => byKey.get(run.key)).filter((r): r is ImportRow => r != null);
    const model: ImportSegment = {
      no,
      depthStart: seg.depthStart,
      depthEnd: seg.depthEnd,
      thicknessM: seg.thicknessM,
      runCount: seg.runCount,
      totalPieces: seg.totalPieces,
      spacingCm: seg.spacingCm,
      rqd: seg.rqd,
      // 破碎段不经判级（F.0.4 破碎行无间距判据），归并含破碎段即整段判破碎
      level: seg.hasBroken
        ? IntegrityLevel.Broken
        : judgeIntegrity(
            seg.spacingCm,
            config.integrityLevelCriteria,
            seg.fragMeanSizeCm,
            config.thresholds.fragMeanSizeThresholdCm,
          ),
      rockType: srcRows.find((r) => r.rockType !== RockType.NotSet)?.rockType ?? RockType.NotSet,
      structureType:
        srcRows.find((r) => r.structureType !== RockStructureType.NotSet)?.structureType ?? RockStructureType.NotSet,
      hardness: srcRows.find((r) => r.hardness !== RockHardnessLevel.NotSet)?.hardness ?? RockHardnessLevel.NotSet,
      minRqd: (() => {
        const rs = srcRows.map((r) => r.rqd).filter((v): v is number => v != null);
        return rs.length > 0 ? Math.min(...rs) : seg.rqd;
      })(),
      minSpacingCm: (() => {
        const normal = srcRows.filter((r) => !r.broken && r.avgSpacingCm != null).map((r) => r.avgSpacingCm as number);
        return normal.length > 0 ? Math.min(...normal) : seg.spacingCm;
      })(),
    };
    for (const run of seg.runs) {
      const src = byKey.get(run.key);
      if (src != null) src.segmentNo = no;
    }
    preview.segments.push(model);
  }

  // 回次数：未拆段的行各计 1，拆段的多行按其回次号只计 1
  const runCount =
    sources.filter((r) => r.runRowCount === 1).length +
    new Set(sources.filter((r) => r.runRowCount > 1).map((r) => r.runNo)).size;

  preview.segmentNote = !thresholds.mergeRunsIntoRockSegments
    ? '未启用归并（一个记录段 = 一个完整性分段）'
    : `${runCount} 个回次 / ${sources.length} 个记录段 → ${preview.segments.length} 个完整性分段` +
      `（最小段厚 ${fmtMax(thresholds.rockSegmentMinThicknessM, 2)}m，` +
      `间距容差 ${Math.round(thresholds.rockSegmentSpacingToleranceRatio * 100)}%）`;
}

/**
 * 深度锚点重排：导入对话框设定起始深度后，按最终深度重算各行深度
 * （预览锚点为 0）。调用后需再调 rebuildSegments 按新深度重算归并。
 */
export function applyDepthAnchor(preview: ImportPreview, startDepth: number): void {
  let cursor = startDepth;
  for (const row of preview.rows) {
    if ((row.runLengthM ?? 0) <= 0) continue;
    row.depthStart = Math.round(cursor * 1000) / 1000;
    row.depthEnd = Math.round((cursor + (row.runLengthM as number)) * 1000) / 1000;
    cursor += row.runLengthM as number;
  }
}

// ---------------------------------------------------------------------------
// 展示文本（预览表格 / 报告共用，对齐 1.x 显示格式）
// ---------------------------------------------------------------------------

export function runNoText(row: ImportRow): string {
  return row.runNo == null ? '—' : row.runRowCount > 1 ? `${row.runNo}-${row.runPartIndex}` : String(row.runNo);
}

export function fragText(row: ImportRow): string {
  if (row.broken) return '破碎';
  return row.fragCount == null
    ? '—'
    : row.fragLengthCm == null
      ? String(row.fragCount)
      : `${fmtMax(row.fragLengthCm, 2)}/${row.fragCount}`;
}

export function depthText(row: Pick<ImportRow, 'depthStart' | 'depthEnd'>): string {
  return `${fmtFix(row.depthStart, 2)} → ${fmtFix(row.depthEnd, 2)}`;
}

export function spacingText(spacingCm: number): string {
  return spacingCm > 0 ? fmtFix(spacingCm, 2) : '—';
}

export function statusText(status: ImportRowStatus): string {
  return status === 'ok' ? '正常' : status === 'warning' ? '警告' : '阻断';
}

// ---------------------------------------------------------------------------
// 问题清单（计划 3·体检模式）：把逐行红/黄整理成结构化条目，供导出给现场补录。
// 只读预览结果，不参与解析、闭合校验、n/S/RQD/取芯率与判级——一行计算口径都不碰。
// ---------------------------------------------------------------------------

/** 清单级别：阻断=必须修正才能入库；警告=可入库但请核对 */
export type IssueLevel = '阻断' | '警告';

export interface IssueEntry {
  /** Excel「岩心记录」里的行号；0 = 整表级问题（模板/表头），1 = 参数区 */
  rowNumber: number;
  runNo: number | null;
  /** 回次显示文本（拆段回次为 5-2 形式） */
  runText: string;
  level: IssueLevel;
  /** 问题描述：引擎原文，不另编一套说法 */
  message: string;
  /** 建议处理：现场照着改就能过 */
  fix: string;
  /** 定位用的原文摘要：深度区间 + 进尺 + 段列表 */
  source: string;
}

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

/** 一行清单 = 一个文件的一条问题（文件名与孔号由调用方补，引擎的 IssueEntry 只管预览内部） */
export interface IssueExportRow {
  fileName: string;
  holeNo: string;
  issue: IssueEntry;
}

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
