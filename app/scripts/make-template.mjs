// 生成 RockCore 导入模板（v14：一行一回次 + 第 1 行钻孔参数区 + A4 打印版式）→ app/src-tauri/resources/岩心回次统计导入模板.xlsx
//
// 列位、参数清单、提示行文本等规格全部来自 ./template-fields.mjs（与 validate-template.mjs 同一份真源）。
// 模板版本号是**唯一例外**：账实门禁以本文件里的「（v14）」字面量为模板版本真源，README 与使用说明必须跟它一致，
// 所以这个标记必须写成本文件的字面量，不许抽成变量（抽走门禁就读不到，文档会再次跑偏）。
//
// 设计约束（历史教训，勿改）：
//  · 无示例数据行——示例数据会被静默继承进真实项目（v4.1 教训）；
//  · 数值格一律纯数字、单位统一米，表头带单位；
//  · 版本拒收由导入引擎负责（表头 + 「数据录入」「回次表」「岩心表」「基本信息」旧表探测），模板不放版本格；
//  · RQD 列是现场参考公式（SUMIF 数字判据天然排除「长度，破碎」文本格），软件导入一律重算；
//  · 全簿不用黄色填充（v13 起录入格不再黄底，白底细边框即可）。
// v13 要点：一行一回次；岩心段从 G 列起一段一格、列数不限（预铺 60 列 G..BN）——纯数字 = 正常段，
//  「长度，破碎」= 破碎段；旧「长度,块数」写法取消；第 2 行表头、第 3 行白底灰斜体提示、第 4 行起数据。
// v14 新增（与用户逐条敲定）：
//  · 一张表录完一孔：第 1 行并入钻孔参数区（孔号 + 孔口X/Y/高程、水位埋深、方位角、倾角、测量孔深）。
//    每个字段一律「标签跨列 + 数值跨列」的合并块，标签自带文字、不靠列位对齐——防止现场工人把
//    「孔口X」当成某一岩心段填进段格里（参数区横跨段列上方时，这种误填最容易发生）。
//    孔号仍在 B1（引擎 COL_HOLE_NO=2 不变）；参数全部选填，空着不报错，回办公室在软件里补也行。
//  · 打印版式（A4 横向）：ExcelJS 4.4 写不出硬列分页断点（pageSetup.colBreaks 只有默认字段、不渲染），
//    所以「每页 N 个段列」改用 Excel 原生缩放分页：页宽数由 --cols-per-page 换算而来；第 1..3 行
//    （参数区 + 表头 + 提示）与前 6 列每页重复；页脚带「第 X 页 / 共 Y 页」。段列数越多、Excel 缩得
//    越小，因此每页段列数是用户可传的生成参数、不设上限，只在填写说明里把"越大字越小"写明白。
//    **禁止**退回"缩放为一页宽"（fitToWidth=1）：一孔几十列压一页，字糊到不可读。
//  · 行高/列宽按手写需要定：数据行高 ≥0.8cm（23pt）、段列宽 9 字符（约 1.7cm）。
//
// 生成参数：
//   node scripts/make-template.mjs [--cols-per-page=N]   默认 10（每页约 N 个岩心段列）
import ExcelJS from 'exceljs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PARAM_FIELDS,
  PARAM_LABEL_SPAN,
  PARAM_VALUE_SPAN,
  COL_HOLE_NO,
  COL_RQD,
  COL_ROCK,
  COL_STRUCT,
  COL_HARD,
  FIXED_COLS,
  FIRST_PIECE_COL,
  PIECE_COLS,
  LAST_COL,
  FIRST_DATA_ROW,
  LAST_ROW,
  DATA_ROW_HEIGHT,
  PIECE_COL_WIDTH,
  HINT_MAIN_A,
} from './template-fields.mjs';

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const outPath = join(appDir, 'src-tauri', 'resources', '岩心回次统计导入模板.xlsx');
mkdirSync(dirname(outPath), { recursive: true });

// ── 生成参数（用户可传，只做非法输入校验，不设业务上限）──────────────────
const COLS_PER_PAGE_DEFAULT = 10;
function readColsPerPage(argv) {
  const arg = argv.find((a) => a.startsWith('--cols-per-page='));
  if (!arg) return COLS_PER_PAGE_DEFAULT;
  const raw = arg.slice('--cols-per-page='.length);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 2) {
    console.error(`--cols-per-page 必须是 ≥2 的整数，收到「${raw}」`);
    process.exit(1);
  }
  return n;
}
const colsPerPage = readColsPerPage(process.argv.slice(2));
const pagesWide = Math.ceil(LAST_COL / (FIXED_COLS + colsPerPage));

const colLetter = (n) => {
  // 1→A … 26→Z
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};
const ROCK_COL = colLetter(COL_ROCK); // D
const STRUCT_COL = colLetter(COL_STRUCT); // E
const HARD_COL = colLetter(COL_HARD); // F
const FIRST_PIECE = colLetter(FIRST_PIECE_COL); // G
const LAST_COL_LETTER = colLetter(LAST_COL); // BN

// —— 与 enums.ts 中文标签逐字一致的下拉选项 ——
const HARD_STRUCTS = [
  '整体状或巨厚层状结构',
  '块状结构',
  '次块状结构',
  '厚层状或中厚层状结构',
  '互层状结构',
  '薄层状结构',
  '镶嵌结构',
  '块裂结构',
  '碎裂结构',
  '碎块状或碎屑状结构',
];
const SOFT_STRUCTS = [
  '整体状或巨厚层状结构',
  '块状或次块状结构',
  '厚层、中厚层或互层状结构',
  '薄层状或块裂结构',
  '碎裂结构',
  '碎块状或碎屑状散体结构',
];
const ALL_STRUCTS = [...new Set([...HARD_STRUCTS, ...SOFT_STRUCTS])]; // 14 项

// 坚硬程度的档位：与 engine/fieldRules.ts 的允许集合逐字一致（模板与引擎同源由用例锁死，
// 改一处忘另一处就红）。硬质岩只出坚硬岩/中硬岩，软质岩只出较软岩/软岩。
const HARD_HARDNESS = ['坚硬岩', '中硬岩'];
const SOFT_HARDNESS = ['较软岩', '软岩'];
const ALL_HARDNESS = [...HARD_HARDNESS, ...SOFT_HARDNESS];

const wb = new ExcelJS.Workbook();
wb.creator = 'RockCore';
wb.lastModifiedBy = 'RockCore';

const thinBorder = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
};

// 第 2 行表头：加粗 + 浅灰底
const headerStyle = {
  font: { bold: true },
  fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } },
  alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
  border: thinBorder,
};

// 第 1 行参数区：标签浅灰底加粗右对齐，数值格白底加粗——与段列格明显不同，避免误填
const paramLabelStyle = {
  font: { bold: true, size: 10, color: { argb: 'FF404040' } },
  fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } },
  alignment: { horizontal: 'right', vertical: 'middle' },
  border: thinBorder,
};
const paramValueStyle = {
  font: { bold: true },
  alignment: { horizontal: 'left', vertical: 'middle' },
  border: thinBorder,
};

// 第 3 行提示：白底（不设 fill）灰字斜体
const hintFont = { color: { argb: 'FF808080' }, italic: true, size: 10 };

// ---------------------------------------------------------------------------
// 填写说明
// ---------------------------------------------------------------------------
const guide = wb.addWorksheet('填写说明');
guide.getColumn(1).width = 110;
const guideLines = [
  ['RockCore 岩心回次统计导入模板（v14）'],
  [''],
  ['一、填之前先看'],
  ['  · 第 1 行是「钻孔参数区」：钻孔编号必填，其余（孔口X/Y、孔口高程、水位埋深、方位角、倾角、测量孔深）'],
  ['    选填，测到多少填多少；空着的回办公室在软件里补也行。一个文件只记一个钻孔。'],
  ['  · 参数区每项都自带标签（标签在左、数值在右，各自跨列合并），不要按列位猜含义，也不要往标签格里写数。'],
  ['  · 口径对照：本模板的「倾角」是相对水平面的角度（90＝竖直孔）；软件界面里填的是「天顶角」'],
  ['    （相对竖直方向，0＝竖直孔），两者＝90°互算，软件自动换算，不必自己折算。'],
  ['  · 第 2 行是表头，不要改；第 3 行灰字是填写提示，不要删，也不要往里写数据。'],
  ['  · 第 4 行起一个回次填一行，按钻进顺序由浅到深排列。'],
  ['  · 所有长度都用米（m）：1.5 就是1米5，0.08 就是8厘米；角度用度（°）。'],
  [''],
  ['二、「岩心记录」怎么填（一个回次一行）'],
  ['  · 回次号按钻进顺序由浅到深编 1、2、3…连续编号；回次进尺 = 这一回次钻进的米数。'],
  [`  · 岩心段从 ${FIRST_PIECE} 列起一段一格，按由浅到深依次填，不限列数；中间空格直接跳过（顺序不断）。`],
  ['  · 正常段：直接填长度（米），短于10厘米的段也直接填数字（如 0.08）。'],
  ['  · 破碎段（压碎到无法逐块记录）：填「长度，破碎」。例：1.8，破碎'],
  ['    逗号用英文或中文都行；长度可带单位 m（如 1.8m，破碎）。'],
  [
    `  · 旧版那种在段格里同时填块数的写法已取消：所有岩心段逐段只填长度。模板预铺到 ${LAST_COL_LETTER} 列（${PIECE_COLS} 格），`,
  ],
  ['    不够就在右边继续加列，软件按实际用到的列读，不限制段数。'],
  ['  · RQD(%) 列自动计算（只统计≥10厘米的段），仅供现场参考、不要改公式；软件导入一律重算，以软件为准。'],
  ['  · D/E/F 三列（岩质/岩体结构类型/坚硬程度）选填，只认下拉值；先选「岩质」，结构类型与坚硬程度'],
  ['    的下拉只出该岩质对应的选项（矛盾组合选不出来）；'],
  ['    不填也能正常导入，回头在软件里补。'],
  [''],
  ['三、闭合校核（软件逐回次自动检查）'],
  ['  · 同一回次所有岩心段长度加起来（含破碎段），不应超过回次进尺（允许差1厘米）。'],
  ['  · 多记 → 导入被拦下；少记属正常取芯损耗，按取芯率记录，不用改。'],
  [''],
  ['四、常见错误'],
  ['  · 把厘米当米填（120 应为 1.2）——软件发现平均间距异常会提醒。'],
  ['  · 还在写「0.08,3」这类旧版碎屑格式——现在直接填 0.08。'],
  ['  · 破碎段只写「破碎」没写长度——要写成 1.8，破碎。'],
  ['  · 回次号重复或跳号——软件会逐行报错，按提示改。'],
  ['  · 把第 1 行的参数当成岩心段填，或往参数标签格里写数据——参数区在表头上方，与岩心段无关。'],
  [''],
  ['五、打印（本模板已内置版式）'],
  [
    `  · A4 横向，按每页约 ${colsPerPage} 个岩心段列分页：页宽数 ${pagesWide}（${FIXED_COLS} 固定列 + 每页 ${colsPerPage} 段列，`,
  ],
  [`    主表共 ${LAST_COL} 列）。`],
  ['  · 每页自动重复：第 1~3 行（参数区、表头、填写提示）与 A~F 列（回次号、回次进尺、RQD、岩质、结构类型、'],
  ['    坚硬程度），所以翻页后仍能对上回次；页脚有「第 X 页 / 共 Y 页」。'],
  ['  · 注意：每页段列数越多，Excel 缩得越小、字越细。想要更大的字就重新生成模板，把每页段列数调小，'],
  ['    例如 node scripts/make-template.mjs --cols-per-page=6。'],
  ['  · 同一回次的段被分到两页时，后一页沿右侧列继续；读数按从左到右、从上到下。'],
];
guideLines.forEach((l, i) => {
  const cell = guide.getCell(i + 1, 1);
  cell.value = l[0];
  cell.font = i === 0 ? { bold: true, size: 14 } : {};
  cell.alignment = { wrapText: true };
});

// ---------------------------------------------------------------------------
// 岩心记录（主表：第 1 行参数区、第 2 行表头、第 3 行提示、第 4 行起数据）
// ---------------------------------------------------------------------------
const ws = wb.addWorksheet('岩心记录');
ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 3 }]; // 冻结至 A4

// 第 1 行参数区：孔号沿用 A1 标签 + B1 值（引擎读 B1）；其余字段从 C 列起「标签 2 列 + 数值 2 列」
ws.getCell(1, 1).value = PARAM_FIELDS[0].label;
ws.getCell(1, 1).style = paramLabelStyle;
ws.getCell(1, COL_HOLE_NO).style = paramValueStyle;
ws.getCell(1, COL_HOLE_NO).note = PARAM_FIELDS[0].note;

const paramLayout = []; // 记下来，供"数值格必须跨列"的自检口径复查
let col = COL_HOLE_NO + 1; // 从 C 列开始排后续字段
for (const field of PARAM_FIELDS.slice(1)) {
  const labelStart = col;
  const labelEnd = col + PARAM_LABEL_SPAN - 1;
  const valueStart = labelEnd + 1;
  const valueEnd = valueStart + PARAM_VALUE_SPAN - 1;
  ws.mergeCells(1, labelStart, 1, labelEnd);
  ws.mergeCells(1, valueStart, 1, valueEnd);
  const labelCell = ws.getCell(1, labelStart);
  labelCell.value = field.label;
  labelCell.style = paramLabelStyle;
  const valueCell = ws.getCell(1, valueStart);
  valueCell.style = paramValueStyle;
  valueCell.note = field.note;
  paramLayout.push({ key: field.key, label: field.label, labelStart, labelEnd, valueStart, valueEnd });
  col = valueEnd + 1;
}
const PARAM_LAST_COL = col - 1;
ws.getRow(1).height = 26;

// 列宽 + 列级数值格式（必须在创建数据格之前设置：exceljs 建格时合并列样式，
// 之后逐格只加 border 不会丢掉继承来的 numFmt，文件里样式表也保持小巧）
ws.getColumn(1).width = 8;
ws.getColumn(1).numFmt = '0';
ws.getColumn(2).width = 12;
ws.getColumn(2).numFmt = '0.00';
ws.getColumn(3).width = 10;
ws.getColumn(3).numFmt = '0.00';
ws.getColumn(4).width = 10;
ws.getColumn(5).width = 14;
ws.getColumn(6).width = 10;
for (let c = FIRST_PIECE_COL; c <= LAST_COL; c++) {
  ws.getColumn(c).width = PIECE_COL_WIDTH;
  ws.getColumn(c).numFmt = '0.00';
}

// 第 2 行表头
const headers = [
  '回次号',
  '回次进尺(m)',
  'RQD(%)',
  '岩质',
  '岩体结构类型',
  '坚硬程度',
  ...Array.from({ length: PIECE_COLS }, (_, i) => `岩心段${i + 1}`),
];
headers.forEach((h, ci) => {
  const cell = ws.getCell(2, ci + 1);
  cell.value = h;
  cell.style = headerStyle;
});
ws.getRow(2).height = 28;

// 第 3 行提示（白底灰斜体；A 列文本与引擎 HINT_MAIN_A 逐字一致）
const hints = new Array(headers.length).fill('');
hints[0] = HINT_MAIN_A;
hints[1] = 'm，保留两位小数';
hints[2] = '自动计算：只统计≥10cm的段；导入后以软件重算为准';
hints[3] = '选填，下拉选';
hints[4] = '选填，先选岩质';
hints[5] = '选填，下拉选';
hints[6] = '每段一格，单位m，保留两位小数；压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎）';
hints.forEach((t, ci) => {
  const cell = ws.getCell(3, ci + 1);
  if (t) cell.value = t;
  cell.font = hintFont;
});
ws.getRow(3).height = 30;

// 预格式化数据区：A..BN 细边框（numFmt 走列级）+ C 列 RQD 公式。
// SUMIF 数字判据 ">=0.1" 只累加数字格，「1.8，破碎」一类文本格天然不进分子。
for (let r = FIRST_DATA_ROW; r <= LAST_ROW; r++) {
  for (let c = 1; c <= LAST_COL; c++) {
    ws.getCell(r, c).border = thinBorder;
  }
  ws.getRow(r).height = DATA_ROW_HEIGHT;
  ws.getCell(r, COL_RQD).value = {
    formula: `IF(OR($B${r}="",$B${r}=0),"",ROUND(SUMIF($G${r}:$XFD${r},">=0.1")/$B${r}*100,2))`,
  };
}

// 数据验证下拉（选填三列 D/E/F）。注意：exceljs 字段名是 formulae（不是 formulas，写错会静默丢下拉）
const dv = (ref, formulae, error) => {
  ws.dataValidations.add(ref, {
    type: 'list',
    allowBlank: true,
    formulae,
    errorStyle: 'stop',
    errorTitle: '填写有误',
    error,
    showErrorMessage: true,
  });
};
dv(`${ROCK_COL}${FIRST_DATA_ROW}:${ROCK_COL}${LAST_ROW}`, ['"硬质岩,软质岩"'], '岩质只能选「硬质岩」或「软质岩」');
dv(
  `${STRUCT_COL}${FIRST_DATA_ROW}:${STRUCT_COL}${LAST_ROW}`,
  [
    `INDIRECT(IF($${ROCK_COL}${FIRST_DATA_ROW}="硬质岩","选项!$B$3:$B$12",IF($${ROCK_COL}${FIRST_DATA_ROW}="软质岩","选项!$C$3:$C$8","选项!$D$3:$D$16")))`,
  ],
  '请从下拉选择结构类型（先选岩质可只看对应选项）',
);
dv(
  `${HARD_COL}${FIRST_DATA_ROW}:${HARD_COL}${LAST_ROW}`,
  [
    `INDIRECT(IF($${ROCK_COL}${FIRST_DATA_ROW}="硬质岩","选项!$E$3:$E$4",IF($${ROCK_COL}${FIRST_DATA_ROW}="软质岩","选项!$F$3:$F$4","选项!$G$3:$G$6")))`,
  ],
  '坚硬程度只能选该岩质对应的档位：硬质岩=坚硬岩/中硬岩，软质岩=较软岩/软岩（先选岩质可只看对应选项）',
);

// —— 打印版式：A4 横向 + 每页重复参数区/表头/前 6 列 + 页码 ——
Object.assign(ws.pageSetup, {
  paperSize: 9, // A4
  orientation: 'landscape', // 横向
  fitToPage: true,
  fitToWidth: pagesWide, // 页宽数（≥2）；绝不用 1（那会把几十列压成一页，字糊不可读）
  fitToHeight: 0, // 0 = 页高不限，自动分页
  pageOrder: 'downThenOver',
  showGridLines: true, // 打印带网格线，便于逐格对准填写
  horizontalCentered: false,
  margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.25, footer: 0.25 },
});
ws.pageSetup.printTitlesRow = '1:3'; // 参数区 + 表头 + 填写提示：每页重复
ws.pageSetup.printTitlesColumn = `A:${colLetter(FIXED_COLS)}`; // 前 6 列：每页重复
// 页脚：exceljs 4.4 的 headerFooter 只认**字符串**（header-footer-xform 只在 typeof === 'string' 时渲染，
// 3.x 那种 {left,center,right} 子对象写法会被静默丢掉，页脚打不出来）。分区用 OOXML 的 &L / &C / &R。
ws.headerFooter.oddFooter = `&L钻孔编号与孔参数见每页顶部参数区&C第 &P 页 / 共 &N 页&R每页约 ${colsPerPage} 段列`;

// ---------------------------------------------------------------------------
// 选项（隐藏表：结构类型与坚硬程度两组 INDIRECT 联动下拉的数据源）
// ---------------------------------------------------------------------------
const wsOpt = wb.addWorksheet('选项', { state: 'hidden' });
wsOpt.getCell(2, 2).value = '硬岩结构类型';
wsOpt.getCell(2, 3).value = '软岩结构类型';
wsOpt.getCell(2, 4).value = '全部结构类型';
wsOpt.getCell(2, 5).value = '硬岩坚硬程度';
wsOpt.getCell(2, 6).value = '软岩坚硬程度';
wsOpt.getCell(2, 7).value = '全部坚硬程度';
HARD_STRUCTS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 2).value = v;
});
SOFT_STRUCTS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 3).value = v;
});
ALL_STRUCTS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 4).value = v;
});
HARD_HARDNESS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 5).value = v;
});
SOFT_HARDNESS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 6).value = v;
});
ALL_HARDNESS.forEach((v, i) => {
  wsOpt.getCell(3 + i, 7).value = v;
});

await wb.xlsx.writeFile(outPath);
console.log(
  `模板已生成：${outPath}\n` +
    `参数区 ${PARAM_FIELDS.length} 项（A1..${colLetter(PARAM_LAST_COL)}，孔号在 B1）；` +
    `打印 A4 横向、每页约 ${colsPerPage} 段列 → ${pagesWide} 页宽，第 1~3 行与 A~F 列每页重复。`,
);
