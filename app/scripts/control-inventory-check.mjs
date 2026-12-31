// 主判据：控制类清单必须覆盖代码里真实存在的全部界面动作。
// 做法：重跑机械抽取拿到 N，再解析清单 Markdown，要求
//   已列条目数 + 剔除条目数 == N、待填 == 0、每条已填项七个字段齐全、剔除必须写理由。
// 任何一条不满足就红——这样"漏没漏"不依赖我口头承诺。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mdPath = path.join(ROOT, 'app/scripts/MCP控制类清单.md');

// 注意：本沙箱里用管道捕获子进程输出会 EPERM，所以这里 stdio 用 ignore，
// 抽取脚本自己把结果写到 .build/tmp/control-inventory.json，判据读那个文件。
const ran = spawnSync(process.execPath, [path.join(ROOT, 'app/scripts/control-inventory.mjs')], {
  stdio: 'ignore',
  cwd: ROOT,
});
if (ran.status !== 0) {
  console.error('RED: 抽取脚本跑不起来，退出码=' + ran.status);
  process.exit(1);
}
const inv = JSON.parse(readFileSync(path.join(ROOT, '.build/tmp/control-inventory.json'), 'utf8'));
const N = inv.distinctActions;

const md = readFileSync(mdPath, 'utf8');
// 序号列只认「| 数字 |」，容忍列对齐补的空格：判据管的是内容全不全，不是列宽
const rows = (md.match(/^\|\s+\d+\s+\|[^\n]*$/gm) || []).map((l) =>
  l
    .split('|')
    .slice(1, -1)
    .map((x) => x.trim()),
);
const filled = rows.filter((r) => r.at(-1) === '已填');
const dropped = rows.filter((r) => r.at(-1).startsWith('剔除：'));
const pending = rows.filter((r) => r.at(-1) === '待填');

const problems = [];
if (rows.length !== N) problems.push(`条目行数 ${rows.length} ≠ 机械抽取候选数 N=${N}`);
if (pending.length) problems.push(`还有 ${pending.length} 条状态是「待填」`);
for (const r of rows) {
  const st = r.at(-1);
  if (st.startsWith('剔除：')) {
    if (r.at(-1).length < 14) problems.push(`剔除理由太短（疑似占位）：${r[2] || r[0]}`);
    continue;
  }
  // 已填：工具名、语义、入参、档、副作用、验证方式都不能空
  const [tool, sem, args, mode, side, verify] = r.slice(4, 10);
  const id = `${r[2] || ''}#${r[3] || ''}`;
  if (!tool) problems.push(`缺工具名：${id}`);
  if (sem.replace(/—/g, '').length < 10) problems.push(`缺语义或过短：${id}`);
  if (sem.indexOf('「') < 0) problems.push(`缺口语说法（应有至少 2 条「」括起的说法）：${id}`);
  if (!args) problems.push(`缺入参：${id}`);
  if (!mode) problems.push(`缺权限档：${id}`);
  if (!side) problems.push(`缺副作用：${id}`);
  if (!verify || verify.length < 10) problems.push(`缺验证方式：${id}`);
}
const supSec = md.split('## 补充工具')[1] || '';
// 同上：工具名列允许对齐补的空格
const supRows = (supSec.split('\n').filter((l) => /^\|\s+[a-z_]+\s+\|/.test(l)) || []).map((l) =>
  l
    .split('|')
    .slice(1, -1)
    .map((x) => x.trim()),
);
for (const r of supRows) {
  if (r.filter((x) => !x).length) problems.push(`补充工具字段不全：${r[0]}`);
}

const summary = {
  N,
  rowCount: rows.length,
  toolRows: filled.length,
  droppedRows: dropped.length,
  pendingRows: pending.length,
  supplementaryTools: supRows.length,
  declaredTools: filled.length + supRows.length,
  problems,
};
writeFileSync(path.join(ROOT, '.build/tmp/control-inventory-audit.json'), JSON.stringify(summary, null, 2), 'utf8');

if (problems.length) {
  console.error(`RED: 清单对账不通过（${problems.length} 处）`);
  for (const p of problems.slice(0, 15)) console.error('  · ' + p);
  process.exit(1);
}
console.log(
  `GREEN: N=${N} 全部对账；工具 ${filled.length} 条 + 剔除 ${dropped.length} 条（都有理由）+ 补充工具 ${supRows.length} 条，共对外 ${filled.length + supRows.length} 个控制类工具`,
);
