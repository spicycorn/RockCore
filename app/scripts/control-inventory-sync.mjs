// 界面代码搬家后，让《MCP控制类清单.md》跟着真实代码走，不让人手改文件路径与行号。
//
// 为什么需要：清单的对账键是「文件 + 被调函数」。视图一拆出分件目录，动作所在的文件与行号就变了；
// 而且行号本来就会随注释增删漂移（本批实测：清单里的行号在拆分之前的提交上就已经偏了 9 行）。
// 手工改有两个坏结局：漏改 → 清单留着不存在的入口（假账）；顺手"合并一下" → N 变小，
// 判据从「不许漏」退化成「随便漏」。
//
// 做法：把每条老账按语义落回当前代码的候选，再整份按代码现值重写「就近文案 / 入口 / 被调函数」三列，
// 判定列（工具名、语义与口语说法、入参、档、副作用、验证方式、状态）原样保留。
// 匹配打分（宁可报"对不上"也不硬配）：
//   · 被调函数集合重合度——清单那一列是给人看的、可能被截断，所以按前缀互相包含判断；
//   · 事件名相同、就近文案相同、所在文件相同各加分；
//   · 最高分必须唯一且过线，否则列为"落不了位"交人工判定。
// 两边对不上的都点名列出并非 0 退出：老账落不了位 = 动作丢了；新候选没账 = 多出动作。
// 脚本绝不静默丢条目，也绝不改小 N。
// 用法：node app/scripts/control-inventory-sync.mjs [--write]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const LEDGER = join(ROOT, 'app/scripts/MCP控制类清单.md');
const WRITE = process.argv.includes('--write');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
};
const RESCUE = arg('--rescue') ? JSON.parse(readFileSync(join(ROOT, arg('--rescue')), 'utf8')) : {};

execFileSync('node', ['app/scripts/control-inventory.mjs'], { cwd: ROOT, stdio: 'ignore' });
const inv = JSON.parse(readFileSync(join(ROOT, '.build/tmp/control-inventory.json'), 'utf8'));
const strip = (p) => p.replace(/^app\/src\//, '');
const parseEntry = (s) => {
  const m = /^(.+?):(\d+)#(\w+)/.exec(s) ?? [];
  return { file: m[1] ?? s, line: Number(m[2] ?? 0), event: m[3] ?? '' };
};
/**
 * 动作所在的「域」：同一个视图和它拆出的分件算一个域。
 * 约定：文件名以 View 结尾的是视图本体（SectionView.tsx → views/section），
 * 其余文件（views/section/PlanPane.tsx）的域就是它自己的目录。只当比较键用，不是路径，故统一小写。
 */
const domain = (file) => {
  const i = file.lastIndexOf('/');
  const dir = file.slice(0, i);
  const base = file.slice(i + 1).replace(/\.(tsx|ts)$/, '');
  const own = /View$/.test(base) ? base.replace(/View$/, '') : '';
  return (own ? `${dir}/${own}` : dir).toLowerCase();
};
const clusters = inv.actions.map((a) => {
  const entries = a.entries.map(strip);
  const e0 = parseEntry(entries[0]);
  return {
    file: e0.file,
    dir: domain(e0.file),
    event: e0.event,
    line: e0.line,
    callees: a.callees,
    entries: entries.join('、'),
    sig: a.key.split('::').slice(1).join('::'),
    label: a.labels[0] ?? '—',
  };
});

const md = readFileSync(LEDGER, 'utf8').split('\n');
const secStart = md.findIndex((l) => l.startsWith('## '));
const supStart = md.findIndex((l) => l.startsWith('## 补充工具'));
if (secStart < 0 || supStart < 0) {
  console.error('清单结构不符合预期（找不到分节或「补充工具」节）');
  process.exit(1);
}
const preamble = md.slice(0, secStart);
const supplement = md.slice(supStart);
const oldRows = [];
for (const l of md.slice(secStart, supStart)) {
  if (!/^\|\s*\d+\s*\|/.test(l)) continue;
  const c = l
    .split('|')
    .slice(1, -1)
    .map((x) => x.trim());
  if (c.length < 11) continue;
  const inline = /^<inline:/.test(c[3]);
  const e0 = parseEntry(c[2].split('、')[0]);
  oldRows.push({
    label: c[1],
    entry: c[2],
    file: e0.file,
    dir: domain(e0.file),
    line: e0.line,
    event: e0.event,
    callees: inline
      ? []
      : c[3]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
    inlineLabel: inline ? c[3].replace(/^<inline:|>$/g, '') : '',
    rest: c.slice(4),
  });
}

/**
 * 打分：宁可报「对不上」也不硬配。
 * 搬家后能对上的三件事：事件名、就近文案、被调函数（去掉 on/set 前缀后按词干包含判断——
 * JSX 提成组件时动作调用会变成 props 回调，`editBoundary` → `onEdit`，这是搬家的必然形状）。
 * 行号只在「同域漂移校正」之后当辅助权重：删注释会让整片行号平移，所以先从有把握的落位里
 * 估出每个域的漂移量，再按校正后的距离给分。
 */
const stem = (n) => n.replace(/^(on|set|handle)/, '').toLowerCase();
const overlap = (a, b) => {
  if (!a.length || !b.length) return 0;
  const hit = a.filter((x) => {
    const sx = stem(x);
    return b.some((y) => {
      const sy = stem(y);
      return sx === sy || (Math.min(sx.length, sy.length) >= 4 && (sx.includes(sy) || sy.includes(sx)));
    });
  }).length;
  return hit / Math.max(a.length, b.length);
};
/** 行位置只作辅助权重：同文件才比距离；整块 JSX 搬进分件文件后新行号与老行号没有可比性，同域给中性分。 */
const near = (r, c, drift) => {
  if (r.file === c.file) return Math.max(0, 3 - Math.abs(c.line - (r.line + (drift ?? 0))) / 20);
  return r.dir === c.dir ? 1.5 : 0;
};
const score = (r, c, drift) => {
  let s = 3 * overlap(r.callees, c.callees);
  if (r.event && r.event === c.event) s += 1;
  if ((r.label && r.label === c.label) || (r.inlineLabel && r.inlineLabel === c.label)) s += 1.5;
  if (r.file === c.file) s += 1.5;
  return s + near(r, c, drift);
};

const rankedOf = (r, drift) =>
  clusters.map((c) => ({ c, s: score(r, c, drift) })).sort((a, b) => b.s - a.s || a.c.line - b.c.line);

const taken = new Set();
const matched = [];
/** 一轮分配：按最高分从高到低处理（有把握的先占位），要求过线且明显高于次高，否则留给下一轮/人工 */
const MIN = 5;
const assign = (rows, drift) => {
  const left = [];
  const cand = rows
    .map((r) => ({ r, list: rankedOf(r, typeof drift === 'function' ? drift(r) : drift) }))
    .sort((a, b) => b.list[0].s - a.list[0].s);
  for (const { r, list } of cand) {
    const free = list.filter((x) => !taken.has(x.c));
    const best = free[0];
    if (!best || best.s < MIN || (free[1] && free[1].s >= best.s)) {
      left.push(r);
      continue;
    }
    taken.add(best.c);
    matched.push({ cluster: best.c, row: r });
  }
  return left;
};

// 第一遍：不给漂移，先把「行号没怎么动」的都定下来，顺带估出每个文件（其次每个域）的行号漂移量
const afterFirst = assign(oldRows, 0);
const byFile = new Map();
const byDomain = new Map();
const push = (map, key, v) => map.set(key, [...(map.get(key) ?? []), v]);
for (const { cluster, row } of matched) {
  if (cluster.line === 0 || row.line === 0) continue;
  const d = cluster.line - row.line;
  if (row.file === cluster.file) push(byFile, row.file, d);
  if (row.dir === cluster.dir) push(byDomain, row.dir, d);
}
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const driftOf = (r) => {
  const f = byFile.get(r.file);
  if (f && f.length >= 2) return median(f);
  const d = byDomain.get(r.dir);
  return d && d.length >= 3 ? median(d) : 0;
};
// 第二遍：剩下的按漂移校正后的行号再试一次
const afterSecond = assign(afterFirst, driftOf);

// 第三遍：人判定的对应关系（--rescue 指向一份 JSON：{"老入口": "新入口"}）。
// 为什么要人判：同域同事件、回调名又都是空的入口（比如平面图与剖面图各有一处「点击画布」），
// 代码里没有任何可区分的特征，机器硬猜就会把账落到别的按钮上——那比不改更坏。
// 脚本对它只认一件事：新入口必须真的在当前候选里，否则直接报错，绝不容忍写错或过期的映射。
let rescued = 0;
const lost = [];
for (const r of afterSecond) {
  const to = RESCUE[r.entry];
  const hit = to ? clusters.filter((c) => c.entries.split('、').includes(to)) : [];
  if (!to || hit.length !== 1 || taken.has(hit[0])) {
    const list = rankedOf(r, driftOf(r));
    lost.push({
      r,
      why: to
        ? `--rescue 里的「${to}」在当前候选里${hit.length ? '已被别条占用' : '不存在'}`
        : `最高分 ${list[0].s.toFixed(1)}（${list[0].c.file}:${list[0].c.line}）；次高 ${list[1] ? list[1].s.toFixed(1) + '（' + list[1].c.file + ':' + list[1].c.line + '）' : '无'}`,
    });
    continue;
  }
  taken.add(hit[0]);
  matched.push({ cluster: hit[0], row: r });
  rescued += 1;
}
const orphans = clusters.filter((c) => !taken.has(c));

console.log(
  `老账 ${oldRows.length} 条；当前候选 N=${clusters.length} 条；落位 ${matched.length} 条（其中人判定 ${rescued} 条）`,
);
if (lost.length) {
  console.log(`\n⚠ 落不了位的老账 ${lost.length} 条（要人工判定：动作真没了，还是被别条抢了）：`);
  for (const { r, why } of lost)
    console.log(`   · ${r.entry}  文案「${r.label}」 被调=${r.callees.join(',')} → ${why}`);
}
if (orphans.length) {
  console.log(`\n⚠ 清单里还没账的新候选 ${orphans.length} 条（要么补工具条目，要么写明剔除理由）：`);
  for (const c of orphans) console.log(`   + ${c.file}  ${c.entries}  被调=${c.callees.join(',')}  文案「${c.label}」`);
}
if (!WRITE) {
  console.log('\n（--write 才改写清单）');
  process.exit(lost.length || orphans.length ? 1 : 0);
}
if (lost.length) {
  console.log('\n有老账落不了位，先人工判定再写文件（否则等于丢账）。');
  process.exit(1);
}

const groups = new Map();
for (const m of matched) groups.set(m.cluster.file, [...(groups.get(m.cluster.file) ?? []), m]);
const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
let seq = 0;
const out = [
  ...preamble.map((l) =>
    l
      .replace(/对账基准 N=\d+/, `对账基准 N=${clusters.length}`)
      .replace(
        /（\d+ 条原始入口 → 按「文件 \+ 被调函数」聚为 \d+ 条候选动作）/,
        `（${inv.rawCount} 条原始入口 → 按「文件 + 被调函数」聚为 ${clusters.length} 条候选动作）`,
      ),
  ),
];
for (const [file, list] of ordered) {
  out.push('', `## ${file}（${list.length} 条）`, '');
  out.push(
    '| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |',
    '| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |',
  );
  for (const { cluster, row } of list.sort((a, b) => a.cluster.entries.localeCompare(b.cluster.entries))) {
    seq++;
    const cellsOut = [
      String(seq),
      cluster.label !== '—' ? cluster.label : row.label,
      cluster.entries,
      cluster.callees.length ? cluster.callees.join(',') : cluster.sig,
      ...row.rest,
    ];
    out.push(`| ${cellsOut.join(' | ')} |`);
  }
}
out.push('', ...supplement);
writeFileSync(LEDGER, out.join('\n'), 'utf8');
console.log(`\n已重写清单：${seq} 条落位；N=${clusters.length}；孤儿候选 ${orphans.length} 条`);
process.exit(orphans.length ? 1 : 0);
