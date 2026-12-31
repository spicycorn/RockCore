// 导入结果的契约类型：预览、回次记录行、岩体段、孔参、体检条目。界面与落库都按这些形状对接。

import { IntegrityLevel, RockHardnessLevel, RockStructureType, RockType } from '../enums';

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

/** 一行清单 = 一个文件的一条问题（文件名与孔号由调用方补，引擎的 IssueEntry 只管预览内部） */
export interface IssueExportRow {
  fileName: string;
  holeNo: string;
  issue: IssueEntry;
}
