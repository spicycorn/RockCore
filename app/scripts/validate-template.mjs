// CI 校验：提交的模板 xlsx 必须与 v14 规格一致——旧表拒收、第 1 行参数区（合并块 + 自带标签）、
// 第 2 行表头、第 3 行提示、RQD 公式、下拉联动、无示例数据，以及 A4 横向打印版式（列组分页、
// 每页重复参数区与前 6 列、页码页脚）。任何一项不符 → exit 1，阻断发布。
// 规格常量与 make-template.mjs 同源（./template-fields.mjs），两个脚本不允许各写一份。
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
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
const tplPath = join(appDir, 'src-tauri', 'resources', '岩心回次统计导入模板.xlsx');

const errors = [];
const need = (cond, msg) => {
  if (!cond) errors.push(msg);
};
const colLetter = (n) => {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(tplPath);

// OOXML 原始字节校验（测评 P2-03）：dataValidation 的 errorStyle 只许 stop/warning/information，
// 非法值 Excel 容忍但 openpyxl 等自动化工具直接拒载整册——必须钉在 XML 层而不是解析后的对象层。
{
  const { readFile } = await import('node:fs/promises');
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await readFile(tplPath));
  let dvSeen = 0;
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))) {
    const xml = await zip.files[name].async('string');
    for (const m of xml.matchAll(/<dataValidation\b[^>]*?errorStyle="([^"]+)"/g)) {
      dvSeen += 1;
      need(
        ['stop', 'warning', 'information'].includes(m[1]),
        `${name} 的 dataValidation errorStyle="${m[1]}" 不是 OOXML 合法值（openpyxl 会整册拒载；合法：stop/warning/information）`,
      );
    }
  }
  need(dvSeen > 0, '模板里一个带 errorStyle 的数据验证都没有——下拉校验疑似丢失');
}

// 参数标签同源校验：引擎 TEMPLATE_PARAM_FIELDS 的标签必须与模板 PARAM_FIELDS 一模一样。
// 模板改了标签而引擎没跟上 → 参数区会**静默读不到**（比报错更糟：用户以为填了坐标，库里还是空）。
{
  const { readFileSync, readdirSync } = await import('node:fs');
  // 导入引擎是目录（分域文件会挪动），扫整个目录而不是钉死某个文件名
  const engineDir = join(appDir, 'src', 'engine', 'excelImport');
  const engineSrc = readdirSync(engineDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join(engineDir, f), 'utf-8'))
    .join('\n');
  // 只认声明处：出口文件里的 `export { TEMPLATE_PARAM_FIELDS } from './layout'` 不是声明，
  // 拿它去截后面的文本会截出一段没有标签的内容，把同源校验变成假绿
  const block = /const TEMPLATE_PARAM_FIELDS[\s\S]*?\];/.exec(engineSrc);
  need(block != null, `${engineDir} 里找不到 TEMPLATE_PARAM_FIELDS 声明（参数标签同源校验落空）`);
  if (block) {
    const engineLabels = [...block[0].matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]);
    const tplLabels = PARAM_FIELDS.filter((f) => f.key !== 'holeNo').map((f) => f.label);
    need(
      engineLabels.length === tplLabels.length && engineLabels.every((l, i) => l === tplLabels[i]),
      `参数标签不同源：模板=[${tplLabels.join('、')}]，引擎=[${engineLabels.join('、')}]——` +
        `改了模板标签必须同步改引擎，否则参数区读不到值`,
    );
  }
}

const names = wb.worksheets.map((ws) => ws.name.trim());
need(names.includes('填写说明'), '缺少「填写说明」表');
need(names.includes('岩心记录'), '缺少「岩心记录」主表');
need(names.includes('选项'), '缺少隐藏的「选项」表（结构类型联动下拉数据源）');
// 「基本信息」单独成表 = v12 及更早，引擎会整表拒收，模板绝不能带
need(!names.includes('基本信息'), '不应包含「基本信息」表（v12 及更早）——钻孔编号填「岩心记录」B1');
need(!names.includes('数据录入'), '不应包含旧版「数据录入」表（v9 及更早）');
need(!names.includes('回次表') && !names.includes('岩心表'), '不应包含旧版「回次表」「岩心表」（v10/v11 长表）');
const wsOpt = wb.getWorksheet('选项');
if (wsOpt) need(wsOpt.state === 'hidden', '「选项」表必须隐藏');

const text = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

// ── 引擎口径（唯一出处在 src/engine/）───────────────────────────────
// .mjs 没法 import TS，就按原文取；**读不到就抛错**，绝不因为"取不到"而放行错表。
const engineSrc = (f) => readFileSync(join(appDir, 'src/engine', f), 'utf8');
const fieldRulesSrc = engineSrc('fieldRules.ts');
const HARDNESS_LABEL = new Map(
  [...engineSrc('enums.ts').matchAll(/\[RockHardnessLevel\.(\w+)\]:\s*'([^']+)'/g)].map((m) => [m[1], m[2]]),
);
/** 表 F.0.2 某一侧岩质允许的坚硬程度档位（标签取自 enums，与界面/导入同一套词） */
const allowedHardnessLabels = (rock) => {
  const m = fieldRulesSrc.match(new RegExp(`\\[RockType\\.${rock}\\]:\\s*\\[([^\\]]+)\\]`));
  if (!m) throw new Error(`engine/fieldRules.ts 里读不到 RockType.${rock} 的坚硬程度允许集合（判据本身坏了）`);
  const names = [...m[1].matchAll(/RockHardnessLevel\.(\w+)/g)].map((x) => x[1]);
  if (names.length === 0) throw new Error(`RockType.${rock} 的坚硬程度允许集合是空的（一致性锁不许被删空）`);
  return names.map((n) => {
    const label = HARDNESS_LABEL.get(n);
    if (!label) throw new Error(`fieldRules.ts 引用的 RockHardnessLevel.${n} 在 enums.ts 里没有标签`);
    return label;
  });
};

// 「选项」表里坚硬程度的三块联动数据源：档位本身就是软件侧的一致性口径（engine/fieldRules.ts），
// 模板与引擎不同源就等于给人留了一条能填出矛盾组合的路。
if (wsOpt) {
  const optCol = (c) => [3, 4, 5, 6].map((r) => text(wsOpt.getCell(r, c).value)).filter((v) => v.length > 0);
  const hard = allowedHardnessLabels('HardRock');
  const soft = allowedHardnessLabels('SoftRock');
  const wantHardness = { 5: hard, 6: soft, 7: [...hard, ...soft] };
  for (const [c, list] of Object.entries(wantHardness)) {
    const got = optCol(Number(c));
    need(
      got.join('|') === list.join('|'),
      `「选项」表第 ${c} 列（坚硬程度档位）与 engine/fieldRules.ts 不同源：应为 ${list.join('/')}，实际「${got.join('/') || '空'}」`,
    );
  }
}

// 填写说明首行必须带「（vNN）」版本标记（账实门禁据此核对 README 与使用说明的口径）
const guide = wb.getWorksheet('填写说明');
if (guide) {
  const head = text(guide.getCell(1, 1).value);
  need(/（v\d+）/.test(head), `「填写说明」首行应带（vNN）版本标记，实际「${head}」`);
  const body = [];
  guide.eachRow((row) =>
    row.eachCell((cell) => {
      const t = text(cell.value);
      if (t) body.push(t);
    }),
  );
  const allText = body.join('\n');
  need(/打印/.test(allText) && /每页/.test(allText), '「填写说明」应说明打印版式与每页重复规则');
}

const ws = wb.getWorksheet('岩心记录');
if (ws) {
  // ── 第 1 行参数区 ────────────────────────────────────────────────
  need(text(ws.getCell(1, 1).value) === PARAM_FIELDS[0].label, `「岩心记录」A1 应为「${PARAM_FIELDS[0].label}」标签`);
  need(
    ws.getCell(1, COL_HOLE_NO).value == null,
    `「岩心记录」${colLetter(COL_HOLE_NO)}1 是钻孔编号填写格，模板不得预填`,
  );

  // 读取合并区：worksheet 的 model getter 把它导出成 model.merges（区间字符串数组，如 'C1:D1'），
  // 注意不是读入时用的 model.mergeCells——读错字段会得到空数组，把"其实合并了"误判成"没合并"。
  const merges = (ws.model.merges || []).map((m) => String(m));
  need(merges.length > 0, '「岩心记录」第 1 行参数区应含合并单元格，实际一个都没有');
  const spanAt = (row, c) => {
    const hit = merges.find((m) => {
      const mm = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(m);
      if (!mm) return false;
      const from = colLetterToNum(mm[1]);
      const to = colLetterToNum(mm[3]);
      const r1 = Number(mm[2]);
      const r2 = Number(mm[4]);
      return r1 <= row && row <= r2 && from <= c && c <= to;
    });
    if (!hit) return { start: c, span: 1 };
    const mm = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(hit);
    return { start: colLetterToNum(mm[1]), span: colLetterToNum(mm[3]) - colLetterToNum(mm[1]) + 1 };
  };
  function colLetterToNum(s) {
    let n = 0;
    for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n;
  }

  let expectCol = COL_HOLE_NO + 1;
  for (const field of PARAM_FIELDS.slice(1)) {
    const labelCell = ws.getCell(1, expectCol);
    const got = text(labelCell.value);
    need(
      got === field.label,
      `参数区第 1 行第 ${expectCol}（${colLetter(expectCol)}）列应为标签「${field.label}」，实际「${got}」`,
    );
    const labelSpan = spanAt(1, expectCol);
    need(
      labelSpan.start === expectCol && labelSpan.span === PARAM_LABEL_SPAN,
      `参数标签「${field.label}」必须是从 ${colLetter(expectCol)} 起跨 ${PARAM_LABEL_SPAN} 列的合并块（实际跨 ${labelSpan.span} 列）`,
    );
    const valueStart = expectCol + PARAM_LABEL_SPAN;
    const valueSpan = spanAt(1, valueStart);
    need(
      valueSpan.start === valueStart && valueSpan.span >= PARAM_VALUE_SPAN,
      `参数「${field.label}」的数值格必须从 ${colLetter(valueStart)} 起跨 ≥${PARAM_VALUE_SPAN} 列合并——` +
        `否则单个岩心段列会被当成参数值格，现场极易误填（实际跨 ${valueSpan.span} 列）`,
    );
    need(
      ws.getCell(1, valueStart).value == null,
      `参数「${field.label}」的数值格 ${colLetter(valueStart)}1 模板不得预填`,
    );
    expectCol = valueStart + PARAM_VALUE_SPAN;
  }

  // 参数标签不得与第 2 行表头重名（串列误标的兜底防线）
  const row2 = [];
  for (let c = 1; c <= LAST_COL; c++) row2.push(text(ws.getCell(2, c).value));
  for (const field of PARAM_FIELDS) {
    need(!row2.includes(field.label), `参数标签「${field.label}」与第 2 行某个表头同名，会让工人分不清参数区与数据列`);
  }

  // ── 第 2 行表头（列序 = 引擎常量）────────────────────────────────
  const h2 = (c) => text(ws.getCell(2, c).value);
  need(h2(1) === '回次号', `「岩心记录」A2 表头应为「回次号」，实际「${h2(1)}」`);
  need(h2(2).includes('进尺'), '「岩心记录」B2 表头应含「进尺」');
  need(h2(COL_RQD).includes('RQD'), '「岩心记录」C2 表头应含「RQD」');
  need(h2(COL_ROCK).includes('岩质'), '「岩心记录」D2 表头应含「岩质」');
  need(h2(COL_STRUCT).includes('结构'), '「岩心记录」E2 表头应含「岩体结构类型」');
  need(h2(COL_HARD).includes('坚硬'), '「岩心记录」F2 表头应含「坚硬程度」');
  need(h2(FIRST_PIECE_COL) === '岩心段1', `「岩心记录」G2 表头应为「岩心段1」，实际「${h2(FIRST_PIECE_COL)}」`);
  for (let i = 0; i < PIECE_COLS; i++) {
    need(
      h2(FIRST_PIECE_COL + i) === `岩心段${i + 1}`,
      `「岩心记录」第 ${FIRST_PIECE_COL + i} 列表头应为「岩心段${i + 1}」`,
    );
  }

  // ── 第 3 行提示：A 列与引擎 HINT_MAIN_A 逐字一致 ──────────────────
  need(text(ws.getCell(3, 1).value) === HINT_MAIN_A, '「岩心记录」A3 提示行文本与引擎 HINT_MAIN_A 不一致');

  // ── 打印版式：A4 横向 + 列组分页（禁止"缩放为一页宽"）+ 每页重复 ──
  const ps = ws.pageSetup || {};
  need(ps.paperSize === 9, `打印纸张应为 A4（paperSize=9），实际 ${ps.paperSize}`);
  need(ps.orientation === 'landscape', `打印方向应为横向，实际 ${ps.orientation}`);
  need(ps.fitToPage === true, '打印必须启用"调整为页宽"分页（fitToPage）');
  // 关键判据：fitToWidth=1 就是被禁的"缩放为一页宽"，几十列压一页字糊不可读
  need(
    Number(ps.fitToWidth) >= 2,
    `禁止"缩放为一页宽"：fitToWidth 必须 ≥2（每页固定若干段列、分多页），实际 ${ps.fitToWidth}`,
  );
  need(Number(ps.fitToHeight) === 0, `页高应不限（fitToHeight=0 自动分页），实际 ${ps.fitToHeight}`);
  need(
    ps.printTitlesRow === '1:3',
    `打印必须每页重复第 1~3 行（参数区+表头+提示），printTitlesRow 应为 '1:3'，实际 ${ps.printTitlesRow}`,
  );
  need(
    ps.printTitlesColumn === `A:${colLetter(FIXED_COLS)}`,
    `打印必须每页重复前 ${FIXED_COLS} 列（A~${colLetter(FIXED_COLS)}），实际 ${ps.printTitlesColumn}`,
  );
  // 页脚：exceljs 4.4 读回的 oddFooter 是**一个 OOXML 格式串**（'&L…&C…&R…'），
  // 不是 {left,center,right} 子对象——按子对象取会永远得到 undefined，把"其实写了"误判成"没写"。
  const footer = text(ws.headerFooter?.oddFooter);
  need(footer.includes('&P') && footer.includes('&N'), `页脚应带「第 &P 页 / 共 &N 页」，实际「${footer}」`);

  // ── 手写版式下限：行高与段列宽 ───────────────────────────────────
  const rowH = ws.getRow(FIRST_DATA_ROW).height;
  need(Number(rowH) >= DATA_ROW_HEIGHT, `数据行高应 ≥${DATA_ROW_HEIGHT}pt（约 0.8cm 便于手写），实际 ${rowH}`);
  const pieceW = ws.getColumn(FIRST_PIECE_COL).width;
  need(Number(pieceW) >= PIECE_COL_WIDTH - 0.5, `岩心段列宽应 ≥${PIECE_COL_WIDTH} 字符，实际 ${pieceW}`);

  // ── RQD 公式（首尾行抽查）───────────────────────────────────────
  for (const r of [FIRST_DATA_ROW, LAST_ROW]) {
    const f = ws.getCell(r, COL_RQD).value?.formula;
    need(
      typeof f === 'string' &&
        f.includes('SUMIF') &&
        f.includes('">=0.1"') &&
        f.includes(`$G${r}`) &&
        f.includes(`$B${r}`),
      `「岩心记录」第 ${r} 行 RQD 列应为 SUMIF($G${r}:$XFD${r},">=0.1")/进尺 公式`,
    );
  }

  // ── 数值格式 ────────────────────────────────────────────────────
  need(ws.getCell(FIRST_DATA_ROW, 1).numFmt === '0', '「岩心记录」回次号列数值格式应为 0');
  need(ws.getCell(FIRST_DATA_ROW, 2).numFmt === '0.00', '「岩心记录」进尺列数值格式应为 0.00');
  need(ws.getCell(FIRST_DATA_ROW, FIRST_PIECE_COL).numFmt === '0.00', '「岩心记录」岩心段列数值格式应为 0.00');

  // ── 下拉验证（exceljs 读回时把区间验证展开为逐格 model）──────────
  const dvAt = (ref) => ws.dataValidations.model[ref];
  const dvRock = dvAt(`D${FIRST_DATA_ROW}`);
  need(
    dvRock != null &&
      dvRock.type === 'list' &&
      String(dvRock.formulae?.[0] ?? '').includes('硬质岩') &&
      String(dvRock.formulae?.[0] ?? '').includes('软质岩'),
    '「岩心记录」岩质列缺少 硬质岩|软质岩 下拉验证',
  );
  const dvStruct = dvAt(`E${FIRST_DATA_ROW}`);
  const structFormula = String(dvStruct?.formulae?.[0] ?? '');
  need(
    dvStruct != null && structFormula.includes('INDIRECT') && structFormula.includes('$D4'),
    '「岩心记录」结构类型列缺少 INDIRECT 联动下拉（驱动格应为 $D4）',
  );
  const dvHard = dvAt(`F${FIRST_DATA_ROW}`);
  const hardFormula = String(dvHard?.formulae?.[0] ?? '');
  need(
    dvHard != null && hardFormula.includes('INDIRECT') && hardFormula.includes('$D4'),
    '「岩心记录」坚硬程度列缺少 INDIRECT 联动下拉（驱动格应为 $D4）——不联动就等于放行「硬质岩 + 较软岩」',
  );
  for (const ref of ['$E$3:$E$4', '$F$3:$F$4', '$G$3:$G$6']) {
    need(hardFormula.includes(ref), `「岩心记录」坚硬程度下拉的 INDIRECT 缺了选项区 ${ref}`);
  }
  for (const col of ['D', 'E', 'F']) {
    need(dvAt(`${col}${LAST_ROW}`) != null, `「岩心记录」${col} 列下拉验证未覆盖到第 ${LAST_ROW} 行`);
  }

  // ── 无示例数据（C 列 RQD 公式除外；第 1~3 行是参数区/表头/提示，不算数据）
  let dataRows = 0;
  for (let r = FIRST_DATA_ROW; r <= ws.actualRowCount; r++) {
    let any = false;
    for (let c = 1; c <= LAST_COL; c++) {
      if (c === COL_RQD) continue;
      if (ws.getCell(r, c).value != null) any = true;
    }
    if (any) dataRows++;
  }
  need(dataRows === 0, `「岩心记录」含 ${dataRows} 行数据——模板不得携带示例数据`);
}

if (errors.length > 0) {
  console.error('模板校验失败：');
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log(
  `模板校验通过：${tplPath}\n` +
    `  参数区 ${PARAM_FIELDS.length} 项均为「标签跨 ${PARAM_LABEL_SPAN} 列 + 数值跨 ≥${PARAM_VALUE_SPAN} 列」合并块；` +
    `打印 A4 横向、fitToWidth=${wb.getWorksheet('岩心记录')?.pageSetup?.fitToWidth}（禁止 1 页宽）、` +
    `第 1~3 行与 A~${colLetter(FIXED_COLS)} 列每页重复、页脚带页码。`,
);
