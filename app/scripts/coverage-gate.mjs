// test:coverage 的真正门禁。为什么不用 vitest 自带 thresholds：
// 覆盖率引擎只统计"被加载过"的文件，而本项目 9 个视图全靠动态 import——同一提交
// 每次运行恰好加载哪些文件会变，分母随之漂（实测分支 2562~2726），阈值架在漂的数上必然随机红。
// 本脚本把语义钉死成两条确定规则：
//   ① src 全集聚合：src 下每个**有运行时语句**的源码文件必须至少被加载一次。缺席=红，点名文件——
//      新文件没测试会红、运行漂移也会红，红是确定的，修法是给那个文件写会碰到它的测试。
//      唯一豁免：整份文件只有类型声明（编译后不剩任何语句），按 AST 判定，不看文件名。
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
// 注意：全集口径下 9 个重型视图大多只算"被加载"（1/1 行）——它们的真实行为覆盖靠
// 真机 MCP 断言（终验 drill）而不是这里的百分比；别把这个数字读成质量结论。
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

// 纯类型声明文件（编译后一条运行时语句都不剩）在运行时根本"加载不到"，①对它没有意义。
// 判定走 AST 而不是看文件名：只要文件里出现任何可执行语句，就照样要求它被测试加载。
const typeOnly = (f) => {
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
      (ts.isExportDeclaration(st) && st.isTypeOnly),
  );
};
const exempt = srcFiles.filter(typeOnly);
const required = srcFiles.filter((f) => !exempt.includes(f));

const missing = required.filter((f) => !covered.has(resolve(f).replaceAll('\\', '/').toLowerCase()));
if (missing.length) {
  console.error('RED: 以下 src 文件没有被任何测试运行加载（新文件要测试；漂移也会走到这）：');
  for (const f of missing) console.error('  - ' + relative(APP, f));
  process.exit(1);
}

// 4) 全集就位：直接采用 summary.total 判定
const t = summary.total;
const rows = [
  ['lines', t.lines.pct],
  ['statements', t.statements.pct],
  ['branches', t.branches.pct],
  ['functions', t.functions.pct],
];
console.log(
  '覆盖率（src 需加载的 ' + required.length + ' 个文件全部就位；另有 ' + exempt.length + ' 个纯类型声明文件不参与）：',
);
let bad = 0;
for (const [k, v] of rows) {
  const ok = v >= THRESHOLDS[k];
  if (!ok) bad++;
  console.log(`  ${ok ? '✓' : '✗'} ${k} ${v}% ≥ ${THRESHOLDS[k]}%`);
}
console.log(bad ? 'RED: 覆盖率阈值不达标' : 'GREEN: 覆盖率门禁通过（分母=src 全集，确定）');
process.exit(bad ? 1 : 0);
