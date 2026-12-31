// 从真实界面代码里机械抽取「人可操作的事件入口」，作为控制类 MCP 全量清单的对账基准。
// 为什么要机械抽取：避免我凭印象列清单，做到「漏没漏」可以被脚本对账。
// 规则：遍历 app/src/views（含 settings/ 等全部子目录）与 app/src/components（排除 __tests__），抓事件处理属性，
// 记录文件、行号、事件名、处理表达式、表达式里调用的函数名（callees）、就近的可见文案。
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import path, { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// 允许换根与换输出：对账脚本要用同一套抽取规则跑「拆分前的代码」，不能复制第二份规则
const flag = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const ROOT = path.resolve(flag('--root', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')));
const OUT = path.resolve(flag('--out', join(ROOT, '.build/tmp/control-inventory.json')));
const EVENTS = ['onClick', 'onDoubleClick', 'onChange', 'onSubmit', 'onKeyDown', 'onDrop', 'onContextMenu', 'onBlur'];

/** 递归列出源文件 */
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx|ts)$/.test(n) ? [p] : [];
  });
}

/** 从 `={` 之后扫描到配对的 `}`，容忍嵌套花括号与字符串 */
function readExpr(text, start) {
  let depth = 0;
  let inStr = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') inStr = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return text.slice(start + 1, Math.min(text.length, start + 200));
}

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

/** 就近可见文案：优先同一行里的 `>文案<`，退化到上一行的文案，用来帮我认出这是哪个按钮 */
function nearbyLabel(text, idx) {
  const before = text.slice(Math.max(0, idx - 320), idx);
  const after = text.slice(idx, Math.min(text.length, idx + 320));
  const pats = [...after.matchAll(/>([^{}<>]{1,28})</g), ...before.matchAll(/>([^{}<>]{1,28})</g)];
  const hit = pats.map((m) => m[1].replace(/\s+/g, ' ').trim()).find((s) => s.length > 0);
  return hit || '';
}

const candidates = [];
for (const dir of ['app/src/views', 'app/src/components']) {
  for (const f of walk(join(ROOT, dir))) {
    if (f.includes('__tests__')) continue;
    const text = readFileSync(f, 'utf8');
    const rel = relative(ROOT, f).replace(/\\/g, '/');
    for (const ev of EVENTS) {
      let from = 0;
      for (;;) {
        const at = text.indexOf(`${ev}={`, from);
        if (at < 0) break;
        from = at + 1;
        const start = at + ev.length + 1; // `{` 的位置
        const expr = readExpr(text, start).replace(/\s+/g, ' ').trim();
        if (!expr) continue;
        const callees = [...new Set([...expr.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]))].filter(
          (n) =>
            ![
              'then',
              'catch',
              'finally',
              'map',
              'filter',
              'forEach',
              'join',
              'split',
              'trim',
              'toString',
              'Number',
              'String',
              'Array',
              'JSON',
              'parseInt',
              'parseFloat',
              'Boolean',
              'Math',
              'Date',
              'slice',
              'push',
              'find',
              'some',
              'every',
              'includes',
              'sort',
              'reduce',
              'flat',
            ].includes(n),
        );
        candidates.push({
          file: rel,
          line: lineOf(text, at),
          event: ev,
          expr: expr.slice(0, 220),
          callees,
          label: nearbyLabel(text, at),
        });
      }
    }
  }
}

// 聚类：键必须带上文件——`set`/`patch` 这类局部 setter 在不同组件里是不同动作，
// 不带文件会把 16 个不同按钮误并成 1 条，导致分母虚低、"不漏"变成空话。
const clusters = new Map();
for (const c of candidates) {
  const scoped = c.callees.length ? c.callees.join(',') : `<inline:${c.label || c.event}>`;
  const key = `${c.file}::${scoped}`;
  if (!clusters.has(key)) clusters.set(key, { key, callees: c.callees, entries: [], labels: [] });
  const cl = clusters.get(key);
  cl.entries.push(`${c.file}:${c.line}#${c.event}`);
  if (c.label) cl.labels.push(c.label);
}
const list = [...clusters.values()].sort((a, b) => a.key.localeCompare(b.key));
// 按文件汇总，方便我分批逐文件复核并让你能按界面区块审漏
const byFile = new Map();
for (const c of list) {
  const f = c.key.split('::')[0];
  byFile.set(f, (byFile.get(f) || 0) + 1);
}
const payload = {
  generatedAt: new Date().toISOString(),
  rawCount: candidates.length,
  distinctActions: list.length,
  perFile: [...byFile.entries()].map(([file, count]) => ({ file, count })).sort((a, b) => b.count - a.count),
  actions: list,
};
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(payload, null, 2), 'utf8');

console.log(`原始事件入口 ${candidates.length} 条；按「文件 + 被调函数」聚类后候选动作 N=${list.length} 条`);
console.log('—— 每个界面的动作数（这就是要逐条落到 MCP 工具的量）——');
for (const { file, count } of payload.perFile) console.log(`${String(count).padStart(3)}  ${file}`);
