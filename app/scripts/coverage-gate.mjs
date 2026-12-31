// test:coverage 的真正门禁。为什么不用 vitest 自带 thresholds：
// 覆盖率引擎只统计"被加载过"的文件，而本项目 9 个视图全靠动态 import——同一提交
// 每次运行恰好加载哪些文件会变，分母随之漂（实测分支 2562~2726），阈值架在漂的数上必然随机红。
// 本脚本把语义钉死成三条确定规则：
//   ① 分母完整：src 下每个源码文件都必须出现在覆盖率分母里。缺席=红，点名文件。
//      它能抓到 include/exclude 写歪、文件不存在于任何解析路径；**抓不到"有代码但没测试"**——
//      all:true 会把没跑过的文件也按 0% 塞进分母，所以那条由 ①b 管。
//   ①b 执行性：有运行时语句的文件必须至少有一条语句被真正执行；执行不到就必须在
//      scripts/untestedFiles.baseline.json 里挂着账。两类都红：
//        · 新文件不在账上（等于悄悄加了一份没测的代码）；
//        · 账上的文件被测到了（账目过时，要求删掉该项——清单只许缩不许涨）。
//      无运行时语句的文件（纯类型声明、纯再导出的出口文件）不参与，按 AST 判定，不看文件名。
//   ② 全集就位后，四项指标对阈值做门槛：只防倒退（阈值=实测稳定值留缓冲），不代表质量达标。
// 路径：app/scripts/coverage-gate.mjs；vitest 的 include/exclude 口径与此保持一致。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const APP = resolve(import.meta.dirname, '..');
const SRC = join(APP, 'src');

// 阈值口径：**src 全集**（istanbul 静态计数 + all:true，每个文件都在分母，未被测试触碰=0%）。
// 这是诚实口径：旧的 68/82/55 打在"恰好加载的文件"上，分母本身会漂（CI 随机红的根因）。
// 数字=2026-12-28 全集口径四连跑一字不差（50.55/48.49/44.76/40.27）各留 2pp 防倒退缓冲。
// 上调指引：新增测试把数字抬上去后，可把阈值跟到"实测 −2pp"；只许涨不许悄悄跌。
// 注意：重型视图与导出链路目前没有单测执行到（挂在 ①b 的账上），它们的行为由真机 MCP
// 断言（终验 drill）与人工点验覆盖；别把这里的百分比读成质量结论。
const THRESHOLDS = {
  lines: 48,
  statements: 46,
  branches: 42,
  functions: 38,
};

// 1) 跑 vitest（不带 thresholds；测试本身挂了直接红）
// 单 worker：多 worker 下 v8 记录的跨进程合并仍有 ±2 行级噪声（实测），
// 覆盖率只在门禁跑，慢几十秒换"每个数字都确定"值得。
const run = spawnSync('npx', ['vitest', 'run', '--coverage', '--pool=forks', '--poolOptions.forks.maxForks=1'], {
  cwd: APP,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  // TEMP 继承宿主：不再自造目录（曾在仓库里落一个未跟踪的 .build-tmp-cov）
});
if (run.status !== 0) {
  console.error('RED: vitest 未全绿，覆盖率结论无意义');
  process.exit(run.status ?? 1);
}

// 2) 读 json-summary（key 是绝对路径）
const summaryPath = join(APP, 'coverage', 'coverage-summary.json');
if (!existsSync(summaryPath)) {
  console.error('RED: 没生成 coverage/coverage-summary.json');
  process.exit(1);
}
const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
const covered = new Map();
for (const [k, v] of Object.entries(summary)) {
  if (k === 'total') continue;
  covered.set(resolve(k).replaceAll('\\', '/').toLowerCase(), v);
}

// 3) src 全集（与 vite.config coverage include/exclude 同口径）
const srcFiles = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) {
      if (e.name === '__tests__') continue;
      walk(p);
    } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') && !/\.test\.tsx?$/.test(e.name)) {
      const rel = relative(SRC, p).replaceAll('\\', '/');
      if (rel.startsWith('test/') || rel.startsWith('types/')) continue;
      srcFiles.push(p);
    }
  }
};
walk(SRC);

// 编译后一条运行时语句都不剩的文件（只有类型声明，或只有 import / 再导出这类链接期语句）
// 运行时根本"加载不到"，①对它没有意义。判定走 AST 而不是看文件名：
// 只要文件里出现任何可执行语句（函数、常量、表达式、JSX……），就照样要求它被测试加载。
const noRuntime = (f) => {
  const sf = ts.createSourceFile(
    f,
    readFileSync(f, 'utf8'),
    ts.ScriptTarget.Latest,
    false,
    f.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  return sf.statements.every(
    (st) =>
      ts.isTypeAliasDeclaration(st) ||
      ts.isInterfaceDeclaration(st) ||
      ts.isImportDeclaration(st) ||
      ts.isImportEqualsDeclaration(st) ||
      ts.isExportDeclaration(st),
  );
};
const exempt = srcFiles.filter(noRuntime);
const required = srcFiles.filter((f) => !exempt.includes(f));

const missing = required.filter((f) => !covered.has(resolve(f).replaceAll('\\', '/').toLowerCase()));
if (missing.length) {
  console.error('RED（①a 分母完整）：以下 src 文件不在覆盖率分母里，vitest 的 include/exclude 与本脚本口径不一致：');
  for (const f of missing) console.error('  - ' + relative(APP, f));
  process.exit(1);
}

// ①b 执行性：有语句就必须至少执行到一条；执行不到就必须在债清单上挂着账
const relFromSrc = (p) => relative(SRC, p).replaceAll('\\', '/');
const debtPath = join(APP, 'scripts/untestedFiles.baseline.json');
if (!existsSync(debtPath)) {
  console.error('RED: 缺 scripts/untestedFiles.baseline.json——①b 没有账本可读，判据形同虚设');
  process.exit(1);
}
const debt = JSON.parse(readFileSync(debtPath, 'utf8')).files;
const uncovered = [];
for (const f of required) {
  const v = covered.get(resolve(f).replaceAll('\\', '/').toLowerCase());
  if (!v) continue; // 缺席由 ①a 报，这里不重复
  if (v.statements.total > 0 && v.statements.covered === 0) uncovered.push(relFromSrc(f));
}
const newDebt = uncovered.filter((r) => !debt.includes(r));
const paidDebt = debt.filter((r) => !uncovered.includes(r));
if (newDebt.length || paidDebt.length) {
  if (newDebt.length) {
    console.error(`RED: ${newDebt.length} 个文件有代码但单测一条语句都没执行到，也没挂账：`);
    for (const r of newDebt) console.error('  + ' + r);
    console.error('  修法：给它写会碰到它的测试；确实只由真机覆盖的，才写进 untestedFiles.baseline.json 并说明依据。');
  }
  if (paidDebt.length) {
    console.error(`RED: 债清单有 ${paidDebt.length} 项已不成立（被测到了、或路径写错）——账只许缩不许挂空：`);
    for (const r of paidDebt) console.error('  - ' + r);
    console.error('  修法：把它们从 untestedFiles.baseline.json 删掉。');
  }
  process.exit(1);
}
console.log(
  `①b 执行性：需执行的 ${required.length} 个文件里 ${required.length - uncovered.length} 个被执行到，${uncovered.length} 个挂账（只许缩）`,
);

// 4) 全集就位：直接采用 summary.total 判定
const t = summary.total;
const rows = [
  ['lines', t.lines.pct],
  ['statements', t.statements.pct],
  ['branches', t.branches.pct],
  ['functions', t.functions.pct],
];
console.log(
  '覆盖率（src 需加载的 ' +
    required.length +
    ' 个文件全部就位；另有 ' +
    exempt.length +
    ' 个无运行时语句的文件（纯类型 / 纯再出口）不参与）：',
);
let bad = 0;
for (const [k, v] of rows) {
  const ok = v >= THRESHOLDS[k];
  if (!ok) bad++;
  console.log(`  ${ok ? '✓' : '✗'} ${k} ${v}% ≥ ${THRESHOLDS[k]}%`);
}
console.log(bad ? 'RED: 覆盖率阈值不达标' : 'GREEN: 覆盖率门禁通过（分母=src 全集，确定）');
process.exit(bad ? 1 : 0);
