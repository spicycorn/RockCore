// 模板代次的表结构与列位（v14 现行、v13 兼容、v12 及更早拒收）。规格与 app/scripts/template-fields.mjs 同源。

import type { TemplateHoleParams } from './types';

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

export const SHEET_MAIN = '岩心记录';
export const SHEET_INFO = '基本信息';
// v12 及更早单独成表
export const SHEET_LEGACY = '数据录入';
// v9 及更早
export const SHEET_V1011_RUN = '回次表';
// v10/v11
export const SHEET_V1011_CORE = '岩心表';
// v10/v11

export const HEADER_ROW = 2;
export const FIRST_DATA_ROW = 4;
// 第 3 行是填写提示行

export const COL_HOLE_NO = 2;
// B1 = 钻孔编号
export const COL_RUN_NO = 1;
export const COL_RUN_LEN = 2;

// 第 3 列（C）= RQD(%)：模板公式列，引擎忽略（导入一律重算）
export const COL_ROCK = 4;
export const COL_STRUCT = 5;
export const COL_HARD = 6;

/** 岩心段格：G 列起一段一格，列数不限（读到实际用到的最后一列） */
export const FIRST_PIECE_COL = 7;

/** 第 3 行提示行 A 列原文：整行按提示跳过（防用户插行后误读） */
export const HINT_MAIN_A = '整数，从1开始，一个回次填一行，按钻进顺序由浅到深';

/** 完整段下限（cm）：10cm。RQD 只统计 ≥10cm 的段。 */
export const RQD_MIN_PIECE_CM = 10;

/** 深度闭合容差（cm）：1mm 级量测误差。 */
export const CLOSURE_TOL_CM = 1.0;

/** 格内文本分隔符：半角/全角逗号都认 */
export const FRAG_SPLIT = /[,，]/;

/** 破碎段标记：「长度，破碎」（长度可带单位 m/M） */
export const BROKEN_TAG = '破碎';

/** 「数据录入」与「岩心记录」同时存在（手工复制混表）时仍然拒收 */
export const LEGACY_MIX_REJECT =
  '文件里同时有「数据录入」（v9 宽表）和「岩心记录」（v14）两张表——无法确定哪张是准的，请删掉多余的表再导入';

/** v10/v11 长表拒收文案 */
export const V1011_REJECT =
  '这是旧版模板（v10/v11：「回次表」+「岩心表」长表，一段一行）。当前模板（v14）改为一行一回次：' +
  '「岩心记录」表每回次一行，岩心段从 G 列起一段一格、列数不限——每段只填长度（米），' +
  '压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎），RQD 列自动计算。' +
  '请用「下载模板…」（导入页）重新下载，把数据按新格式整理后再导入';

/** v12 拒收文案（基本信息单独成表 + 碎屑「长度,块数」+ 20 列上限） */
export const V12_REJECT =
  '这是上一版模板（v12：「基本信息」单独成表，碎屑记「长度,块数」，岩心段限 20 列）。当前模板（v14）：' +
  '第 1 行是钻孔参数区：钻孔编号填 B1（v14 起孔口坐标、水位、方位角、倾角等也在该行选填）；RQD 移到 C 列，岩质/结构/坚硬移到 D..F 列，' +
  '岩心段从 G 列起一段一格、列数不限；所有岩心段逐段只填长度（米，短于10厘米也直接填数字），' +
  '压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎）。' +
  '请用「下载模板…」（导入页）重新下载，把数据按新格式整理后再导入';
