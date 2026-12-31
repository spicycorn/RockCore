// 重复实现扫描：把「不同文件里同名同体的函数」点名，防止拆完大文件后又长出第二份口径。
//
// 为什么需要：本批把 round / tryParseDouble 这类口径函数散在数据层与判定层各一份，
// 一旦两份开始各自演化，同一个数字在导入、判定、出图里就会差出最后一位，而且没人报错。
//
// 判定口径（宁可漏报也不误伤）：
//   · 只看函数声明与 `const f = (…) => …` 的箭头函数；
//   · 名字必须相同；
//   · 函数体必须同构：形参名统一成 $0/$1…、去掉空白与注释后再比，
//     所以 `round(value, digits)` 与 `round(v, digits)` 会算同一份（变量名不同不算两种口径）；
//   · 只有**跨文件**的同名同体才算重复（同文件内多次定义属于语法不可能）。
// 用法：node app/scripts/dup-scan.mjs [--json 输出路径]
import ts from 'typescript';
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = join(ROOT, 'app/src');
const jsonArg = process.argv.indexOf('--json');

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (p.includes('__tests__') || p.includes('node_modules')) return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

/**
 * 取函数体的归一化文本：把函数自己的名字绑定（形参 + 体内 const/let/var/function/类名，
 * 按出现顺序）统一换成 $0/$1…（用 AST 标出标识符位置再替换，比正则安全——中文注释与字符串里的
 * 同名文字不会被误改），再去掉注释与多余空白后比较。
 * 目的：`round(value, digits)` 与 `round(v, digits)`（内部一个叫 f、一个叫 p）是同一份口径，
 * 不能因为变量名不同就漏报——漏报了这条判据就成了假绿。
 * 已知代价：被内层同名标识符遮蔽的外层符号也会一起改名（两边同样处理，只会偏向多报不会漏报）；
 * 另外只比同名函数，换个名字抄一份（如 round2 / 直接内联 Math.round(n*100)/100）它看不见。
 */
function signature(sf, node) {
  const body = node.body;
  if (!body) return '';
  const renames = new Map();
  let next = 0;
  const bind = (name) => {
    if (!name || renames.has(name)) return;
    renames.set(name, `$${next++}`);
  };
  for (const p of node.parameters ?? []) if (ts.isIdentifier(p.name)) bind(p.name.getText());
  const collectBindings = (x) => {
    if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name)) bind(x.name.getText());
    if ((ts.isFunctionDeclaration(x) || ts.isClassDeclaration(x) || ts.isFunctionExpression(x)) && x.name) {
      bind(x.name.getText());
    }
    x.forEachChild(collectBindings);
  };
  collectBindings(body);

  const text = body.getText(sf);
  const base = body.getStart(sf);
  const spans = [];
  const collect = (x) => {
    if (ts.isIdentifier(x) && renames.has(x.getText())) {
      spans.push({ start: x.getStart(sf) - base, end: x.getEnd() - base, to: renames.get(x.getText()) });
      return;
    }
    x.forEachChild(collect);
  };
  collect(body);
  spans.sort((a, b) => b.start - a.start);
  let out = text;
  for (const s of spans) out = out.slice(0, s.start) + s.to + out.slice(s.end);
  return out
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const found = new Map();
for (const file of walk(SRC)) {
  const src = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const add = (name, node) => {
    const body = signature(sf, node);
    if (!body) return;
    const key = `${name}::${body}`;
    found.set(key, [
      ...(found.get(key) ?? []),
      { file: rel, line: src.slice(0, node.getStart(sf)).split('\n').length },
    ]);
  };
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) add(node.name.getText(), node);
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isArrowFunction(node.initializer) &&
      ts.isIdentifier(node.name)
    ) {
      add(node.name.getText(), node.initializer);
    }
    node.forEachChild(visit);
  };
  sf.statements.forEach(visit);
}

const groups = [...found.entries()]
  .filter(([, sites]) => new Set(sites.map((s) => s.file)).size > 1)
  .map(([key, sites]) => ({ name: key.split('::')[0], body: key.split('::').slice(1).join('::'), sites }));

if (jsonArg >= 0 && process.argv[jsonArg + 1]) {
  mkdirSync(dirname(join(ROOT, process.argv[jsonArg + 1])), { recursive: true });
  writeFileSync(join(ROOT, process.argv[jsonArg + 1]), JSON.stringify({ groups }, null, 2), 'utf8');
}

if (groups.length) {
  console.error(`RED: 发现 ${groups.length} 组同名同体的重复实现（口径各写一份，迟早分叉）：`);
  for (const g of groups) console.error(`  · ${g.name}：${g.sites.map((s) => `${s.file}:${s.line}`).join(' ｜ ')}`);
  process.exit(1);
}
console.log('GREEN: 没有跨文件的同名同体函数（重复实现 0 组）');
