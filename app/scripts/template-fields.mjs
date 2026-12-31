// 模板规格的唯一真源（除版本号外）：生成器 make-template.mjs 与校验器 validate-template.mjs 共用。
// 为什么单独一个文件：这两个脚本以前各自写死一份列位与参数清单，改一处忘另一处就会"模板能生成、
// 校验却放行错表"。放一起后，任何一处改动都会被另一处立刻发现。
// 版本号不进这里——账实门禁（app/scripts/check-consistency.mjs）以 make-template.mjs 里的
// 「（vNN）」字面量为模板版本唯一真源，README 与使用说明必须跟它一致。

/** 第 1 行钻孔参数区：顺序即模板从左到右的排布顺序。 */
export const PARAM_FIELDS = [
  { key: 'holeNo', label: '钻孔编号', note: '必填：本文件对应的钻孔，建议与软件里的孔号一致' },
  { key: 'collarX', label: '孔口X(m)', note: '选填：平面坐标' },
  { key: 'collarY', label: '孔口Y(m)', note: '选填：平面坐标' },
  { key: 'collarElev', label: '孔口高程(m)', note: '选填' },
  { key: 'waterDepth', label: '水位埋深(m)', note: '选填：软件据此自动判定地下水' },
  { key: 'azimuth', label: '方位角(°)', note: '选填：0=正北，顺时针' },
  { key: 'dip', label: '倾角(°)', note: '选填：90=竖直孔；软件据此算天顶角' },
  { key: 'measuredDepth', label: '测量孔深(m)', note: '选填：软件用它核对回次进尺合计' },
];

/** 参数区每格跨列数：标签与数值都必须跨 ≥2 列，确保任何单个段列都不会被当成参数值格。 */
export const PARAM_LABEL_SPAN = 2;
export const PARAM_VALUE_SPAN = 2;

export const COL_HOLE_NO = 2; // B1 = 钻孔编号（与 engine/excelImport/layout.ts 的 COL_HOLE_NO 一致）
export const COL_RQD = 3; // C
export const COL_ROCK = 4; // D
export const COL_STRUCT = 5; // E
export const COL_HARD = 6; // F
export const FIXED_COLS = 6; // A..F：打印时每页重复的列
export const FIRST_PIECE_COL = 7; // G
export const PIECE_COLS = 60; // 岩心段1..60（G..BN）；引擎不限列数，预铺只是给个格子
export const LAST_COL = FIRST_PIECE_COL + PIECE_COLS - 1; // 66 = BN

export const FIRST_DATA_ROW = 4; // 第 1 行参数区、第 2 行表头、第 3 行提示
export const PREPARED_ROWS = 2000;
export const LAST_ROW = FIRST_DATA_ROW + PREPARED_ROWS - 1; // 2003

/** 手写版式下限：行高 ≥0.8cm（≈23pt）、段列宽 ≥8.5 字符（≈1.6cm）。 */
export const DATA_ROW_HEIGHT = 23;
export const PIECE_COL_WIDTH = 9;

/** 第 3 行 A 列提示，必须与 engine/excelImport/layout.ts 的 HINT_MAIN_A 逐字一致（引擎按原文整行跳过）。 */
export const HINT_MAIN_A = '整数，从1开始，一个回次填一行，按钻进顺序由浅到深';
