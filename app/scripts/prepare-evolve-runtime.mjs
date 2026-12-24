#!/usr/bin/env node
/**
 * 阶段 5·S1：准备「自进化运行时」staging 目录（随安装包资源发布）。
 *
 * 产出 <app>/src-tauri/evolve-runtime/：
 *   source/app/          前端源码快照（index.html、src/、public/、vite.config.ts、tsconfig*.json、package.json、
 *                        scripts/perfBaseline.mjs + 黄金哈希）＋ 精简 node_modules（放在 source/app/node_modules，
 *                        这样 tsconfig 的 "paths": {"vitest": ["./node_modules/vitest"]} 与常规解析都对得上）
 *   source/evolve/       evolve 通用核心源码（app 的 tsconfig include 与 import 都指向 ../evolve）
 *   node/node.exe        便携 node（下载官方 win-x64 zip 并缓存，或 --node-dir 用本机已装的）
 *   meta.json            版本 / 生成时间 / 顶层依赖清单 / 各块体积（实测）
 *
 * 精简依赖 = app 的 dependencies 全量 + 类型检查/构建必需 devDependencies（vite、@vitejs/plugin-react、
 * @tailwindcss/vite、tailwindcss、typescript、@types/react、@types/react-dom、@types/three）的传递闭包
 * （dependencies + optionalDependencies（平台二进制）+ 非 optional 的 peerDependencies）；不装 eslint/prettier/tauri-cli，
 * 也不装 vitest/jsdom/@testing-library（守卫的 tsc 只查源码、不查测试：工作副本里的 tsconfig.guard.json 会排除 __tests__）。
 *
 * 用法：
 *   node scripts/prepare-evolve-runtime.mjs                 # 生成（node zip 走缓存）
 *   node scripts/prepare-evolve-runtime.mjs --dry-run       # 只打印清单与预计体积，不下载/不写
 *   node scripts/prepare-evolve-runtime.mjs --node-dir "C:\Program Files\nodejs"
 *   node scripts/prepare-evolve-runtime.mjs --node-version v24.18.0 --out .tmp-runtime
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get as httpGet } from 'node:https';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(APP_ROOT, '..');

/** 前端源码快照要带的 app 顶层文件/目录 */
const APP_SOURCE_ENTRIES = [
  'index.html',
  'public',
  'src',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'package.json',
  'scripts/perfBaseline.mjs',
  'scripts/perfBaseline.hash.json',
];

/** sourceHashes / sourceSnapshot 共用的 app 顶层文件清单（两边必须一致，否则 diff 会多报改动） */
/**
 * 判定与口径文件（相对 app 源码根）。必须与 evolve/src/guard.ts 的 PROTECTED_FILES 一一对应：
 * 两边不一致就会出现"改了口径文件、随包基线却说一致"的假绿。app/src/engine/__tests__/
 * repoTextGuards.test.ts 里有一条文本守卫锁住这两份清单逐字相同，改一边就得同步改另一边。
 */
const PROTECTED_APP_FILES = [
  'src/engine/integrity.ts',
  'src/engine/classify.ts',
  'src/engine/classificationTable.ts',
  'src/engine/f02Rules.ts',
  'src/engine/config.ts',
  'src/engine/enums.ts',
  'src/engine/statsModel.ts',
];

const APP_TOP_FILES = [
  'index.html',
  'package.json',
  'scripts/perfBaseline.hash.json',
  'scripts/perfBaseline.mjs',
  'tsconfig.app.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'vite.config.ts',
];

/**
 * 类型检查 / 构建需要保留的 devDependencies（其余 eslint/prettier/@tauri-apps/cli 等不进安装包）。
 *
 * 这里刻意**不列 jsdom**（原先列着，与上面那句注释自相矛盾，现纠正）：
 * ①非测试源码里没有任何 jsdom 的 import——全仓库只有 src/test/domSetup.ts 的一句注释和测试文件的
 *   // @vitest-environment jsdom 用到它；②随包的 tsconfig.guard.json 明确 exclude 了 __tests__ 与
 *   *.test.*，所以工作副本的门禁 tsc 不会编译到测试；③实测它连独占依赖共 26 个包 / 19.0 MB。
 * 前提要写死在这：**将来若让自进化在工作副本里跑测试，jsdom 必须加回来**（连同它为什么必须在的理由）。
 */
const KEEP_DEV_DEPS = [
  'vite',
  '@vitejs/plugin-react',
  '@tailwindcss/vite',
  'tailwindcss',
  'typescript',
  '@types/react',
  '@types/react-dom',
  '@types/three',
];

function parseArgs(argv) {
  const out = {
    // 目录名保持 `evolve-runtime`（虽然软件内 AI 工作台已删、这里只剩前端构建运行时）。
    // 原因是实测核实而非省事：Rust 侧按这个名字读资源——`main.rs:716-717`
    // `resource_dir().join("evolve-runtime")`，再 `.join("source")` / `.join("initial-web")` / `node/node.exe`。
    // 改名必须与那两行 Rust 常量**同批**改并真机验证首启播种，否则包里有目录、Rust 找另一个名字，
    // 现场播种 web/ 与 evolve_env（`code_env`/`guard_run` 等工具的地基）会直接失效（用户裁定：先不改名）。
    // 另：本脚本文件名与其中 PROTECTED_APP_FILES 不许改——repoTextGuards 用例钉住它与
    // evolve/src/guard.ts 的 PROTECTED_FILES 一一对应，改名字会把既有用例弄红。
    out: join(APP_ROOT, 'src-tauri', 'evolve-runtime'),
    cache: join(APP_ROOT, '.evolve-runtime-cache'),
    nodeDir: null,
    nodeVersion: process.version,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--out') out.out = resolve(APP_ROOT, argv[++i] ?? '');
    else if (a === '--cache') out.cache = resolve(APP_ROOT, argv[++i] ?? '');
    else if (a === '--node-dir') out.nodeDir = argv[++i] ?? null;
    else if (a === '--node-version') out.nodeVersion = argv[++i] ?? process.version;
    else throw new Error(`不认识的参数：${a}`);
  }
  return out;
}

const pkgDir = (name) => join(APP_ROOT, 'node_modules', ...name.split('/'));
const readPkg = (name) => {
  const p = join(pkgDir(name), 'package.json');
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
};

/**
 * 「包名 → 源目录」索引。
 *
 * 为什么必须做：npm 会把某些依赖**只装在包自己的 node_modules 里**（嵌套安装）。
 * 只按顶层 `node_modules/<name>` 找，会漏掉这类包及其依赖，随包闭包就缺件——
 * 2026-12-23 装机实测正是这样：`lazystream/node_modules/readable-stream` 需要
 * `process-nextick-args`，顶层没有它，于是 `require('exceljs')` 在装机上直接崩，
 * 守卫第三步（判定数值黄金哈希）必红。
 */
function buildPkgIndex() {
  const index = new Map();
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      if (e.name === 'node_modules') {
        walk(full, depth + 1);
        continue;
      }
      if (e.name.startsWith('@')) {
        let scopes = [];
        try {
          scopes = readdirSync(full, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const s of scopes) {
          if (!s.isDirectory()) continue;
          const key = `${e.name}/${s.name}`;
          if (!index.has(key)) index.set(key, join(full, s.name));
          walk(join(full, s.name), depth + 1);
        }
        continue;
      }
      if (!index.has(e.name)) index.set(e.name, full);
      walk(full, depth + 1);
    }
  };
  walk(join(APP_ROOT, 'node_modules'), 0);
  return index;
}

let pkgIndex = null;
/** 优先顶层，找不到再回落到嵌套位置（Node 自己也是这么往上一层层找的） */
function srcPkgDir(name) {
  const direct = pkgDir(name);
  if (existsSync(join(direct, 'package.json'))) return direct;
  if (pkgIndex == null) pkgIndex = buildPkgIndex();
  return pkgIndex.get(name) ?? null;
}

const readJsonSafe = (p) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

/** 某个包**自带**的 node_modules 下的包目录（嵌套安装）；这些包会随 copyDir 一起拷走 */
function nestedPkgDirs(dir) {
  const nm = join(dir, 'node_modules');
  if (!existsSync(nm)) return [];
  const out = [];
  let entries = [];
  try {
    entries = readdirSync(nm, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('@')) {
      for (const s of readdirSync(join(nm, e.name), { withFileTypes: true })) {
        if (s.isDirectory()) out.push(join(nm, e.name, s.name));
      }
      continue;
    }
    out.push(join(nm, e.name));
  }
  return out;
}

/**
 * 静态闭包校验：按 Node 真实的解析顺序（自己 → 逐级往上找 node_modules）检查每个依赖能不能被找到。
 *
 * 为什么不用 `require()` 探针：staging 产物在仓库里面，Node 会**沿目录往上逃进 `app/node_modules`
 * 全量树**，于是"产物里能跑"是假绿（2026-12-23 我就被骗过一次：产物里 perf 绿、装机上必崩）。
 * 静态校验只在暂存树内部解析，不受祖先目录污染。
 */
function verifyClosure(outModules) {
  const problems = [];
  const dirs = [];
  const collect = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = join(dir, e.name);
      if (e.name === 'node_modules') {
        collect(full);
        continue;
      }
      if (e.name.startsWith('@')) {
        for (const s of readdirSync(full, { withFileTypes: true })) if (s.isDirectory()) dirs.push(join(full, s.name));
        continue;
      }
      dirs.push(full);
      collect(full);
    }
  };
  collect(outModules);
  for (const pd of dirs) {
    const meta = readJsonSafe(join(pd, 'package.json'));
    if (!meta) continue;
    const deps = [...Object.keys(meta.dependencies ?? {}), ...Object.keys(meta.optionalDependencies ?? {})];
    for (const dep of deps) {
      let cur = pd;
      let found = false;
      for (let hop = 0; hop < 14 && !found; hop += 1) {
        const cand = join(dirname(cur), 'node_modules', ...dep.split('/'));
        if (existsSync(join(cand, 'package.json'))) {
          found = true;
          break;
        }
        const up = dirname(cur);
        if (up === cur) break;
        cur = up;
      }
      // 源树里 npm 压根没装这个依赖（未安装的 optional/peer），运行时也不会需要它，不算缺件
      if (!found && srcPkgDir(dep) != null)
        problems.push(`${pd.slice(outModules.length + 1).replace(/\\/g, '/')} → ${dep}`);
    }
  }
  return [...new Set(problems)].sort();
}

/** 计算精简依赖闭包（顶层包名集合） */
export function resolveSlimDeps() {
  const appPkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'));
  const roots = new Set(Object.keys(appPkg.dependencies ?? {}));
  for (const name of KEEP_DEV_DEPS) {
    if ((appPkg.devDependencies ?? {})[name] != null) roots.add(name);
  }
  // 随包只带"改前端 + 出 dist"用得着的东西：测试与 AI 相关依赖一律不许混进来。
  // 这是硬失败而不是警告——一旦哪天有人把 jsdom / 模型 SDK 加进 dependencies，
  // 安装包会静默变大、随包里还会多出与"改软件"无关的运行时。
  const BANNED =
    /^(jsdom|openai|@openai|@anthropic-ai|@langchain|langchain|ollama|ollama-js|torch|@huggingface|transformers)/;
  const banned = [...roots].filter((n) => BANNED.test(n));
  if (banned.length > 0) {
    throw new Error(
      `E_STAGING_BANNED｜随包运行时不允许包含测试/AI 相关依赖：${banned.join(', ')}（要带请先在计划里另行申请）`,
    );
  }
  const seen = new Set();
  const queue = [...roots];
  const missing = [];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    const srcDir = srcPkgDir(name);
    const pkg = srcDir == null ? null : JSON.parse(readFileSync(join(srcDir, 'package.json'), 'utf8'));
    if (pkg == null) {
      missing.push(name);
      continue;
    }
    seen.add(name);
    const next = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]);
    for (const peer of Object.keys(pkg.peerDependencies ?? {})) {
      if (pkg.peerDependenciesMeta?.[peer]?.optional === true) continue;
      next.add(peer);
    }
    for (const dep of next) {
      if (!seen.has(dep)) queue.push(dep);
    }
    // 嵌套安装的包**自带**的依赖不会经"按名字解析"进来（同名会命中顶层那份不同版本），
    // 但那份嵌套包会被 copyDir 整块拷走，所以它的依赖必须也进闭包，否则装机上 Cannot find module。
    for (const nested of nestedPkgDirs(srcDir)) {
      const nmeta = readJsonSafe(join(nested, 'package.json'));
      if (!nmeta) continue;
      for (const dep of [...Object.keys(nmeta.dependencies ?? {}), ...Object.keys(nmeta.optionalDependencies ?? {})]) {
        if (!seen.has(dep)) queue.push(dep);
      }
    }
  }
  for (const name of missing) seen.delete(name);
  return { names: [...seen].sort(), missing: [...new Set(missing)].sort(), rootCount: roots.size };
}

function dirSize(p) {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (st.isFile()) return st.size;
  let total = 0;
  for (const entry of readdirSync(p, { withFileTypes: true })) {
    total += dirSize(join(p, entry.name));
  }
  return total;
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** 下载（跟随 302）到文件；HTTP 错误即抛 */
function download(url, dest) {
  return new Promise((resolvePromise, reject) => {
    const go = (u, redirects) => {
      httpGet(u, { headers: { 'User-Agent': 'rockcore-prepare-evolve-runtime' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location != null) {
          res.resume();
          if (redirects > 5) return reject(new Error('重定向次数过多'));
          go(res.headers.location, redirects + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`下载失败 HTTP ${res.statusCode}: ${u}`));
        }
        const chunks = [];
        let got = 0;
        res.on('data', (c) => {
          chunks.push(c);
          got += c.length;
        });
        res.on('end', () => {
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, Buffer.concat(chunks));
          resolvePromise(got);
        });
      }).on('error', reject);
    };
    go(url, 0);
  });
}

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex');
}

function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, force: true });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { names, missing, rootCount } = resolveSlimDeps();

  // node.exe 来源：--node-dir 用本机 / 否则下载并缓存官方 zip
  const version = args.nodeVersion.startsWith('v') ? args.nodeVersion.slice(1) : args.nodeVersion;
  const zipUrl = `https://nodejs.org/dist/v${version}/node-v${version}-win-x64.zip`;
  const zipPath = join(args.cache, `node-v${version}-win-x64.zip`);
  const localNode = args.nodeDir != null ? join(args.nodeDir, 'node.exe') : null;

  const sourceBytes = APP_SOURCE_ENTRIES.reduce((n, e) => n + dirSize(join(APP_ROOT, e)), 0);
  const evolveBytes = dirSize(join(REPO_ROOT, 'evolve', 'src'));
  const depsBytes = names.reduce((n, name) => n + dirSize(pkgDir(name)), 0);
  console.log(`准备自进化运行时 → ${args.out}`);
  console.log(`  node：${localNode != null ? localNode : zipUrl}`);
  console.log(`  源码快照：app ${mb(sourceBytes)} + evolve ${mb(evolveBytes)}（${APP_SOURCE_ENTRIES.length} 个入口）`);
  console.log(`  精简依赖：${names.length} 个包（根 ${rootCount} 个）${mb(depsBytes)}`);
  // 其它平台的可选二进制不算缺失（win32/x64 上 npm 本来就不装它们），只报真正该有的
  const otherPlatform =
    /(?:^|[-/])(aix|android|darwin|freebsd|linux|netbsd|openbsd|openharmony|sunos|wasm32|win32-arm64|win32-ia32)(?:-|$)/;
  const reallyMissing = missing.filter((n) => !otherPlatform.test(n) && n !== 'fsevents');
  if (reallyMissing.length > 0) {
    console.log(`  ⚠ 本机 node_modules 里没有：${reallyMissing.join(', ')}（构建时可能缺类型）`);
  }
  if (args.dryRun) {
    const total = sourceBytes + evolveBytes + depsBytes + (localNode != null ? dirSize(localNode) : 0);
    console.log(`  [dry-run] 合计约 ${mb(total)}（node 若走下载还需加上解压后的 node.exe）`);
    return;
  }

  rmSync(args.out, { recursive: true, force: true });
  const outApp = join(args.out, 'source', 'app');
  const outEvolve = join(args.out, 'source', 'evolve');

  // 1) 源码快照
  for (const entry of APP_SOURCE_ENTRIES) {
    const src = join(APP_ROOT, entry);
    if (!existsSync(src)) throw new Error(`源码快照缺少：${entry}`);
    const dest = join(outApp, entry);
    if (statSync(src).isDirectory()) copyDir(src, dest);
    else {
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(src, dest);
    }
  }
  copyDir(join(REPO_ROOT, 'evolve', 'src'), join(outEvolve, 'src'));
  // **随包前端种子（D-2 裁定恢复）**：全新安装就从可写 `web/` 经应用自注册协议加载，
  // 与热更后的加载路径完全一致（不再出现"出厂一条路、热更另一条路"）。
  // 代价与补偿要写清：出厂前端因此变成磁盘上可读写的文件，所以加载前必须过完整性自证
  // （`main.rs` 的 `verify_web_tree`：清单缺失 / 哈希不符 / 有未登记文件 → 不加载这份、回退内置 dist 并写日志）。
  // 清单不在这里生成：由应用**首次播种时当场**对实际落盘内容生成，避免"出包一份账、装机另一份账"。
  const outInitialWeb = join(args.out, 'source', 'initial-web');
  const distDir = join(REPO_ROOT, 'app', 'dist');
  if (!existsSync(join(distDir, 'index.html')) || !existsSync(join(distDir, 'assets'))) {
    // 种子必须与本次构建同源：拿不到 dist 就停下，绝不拿上一轮的旧产物充当出厂前端
    console.error(`✗ 找不到前端构建产物（${distDir} 下缺 index.html 或 assets/）：请先构建再出包`);
    process.exit(1);
  }
  mkdirSync(outInitialWeb, { recursive: true });
  // 陈旧即停：prepare 是在 `tauri build` 之前单独跑的，`dist` 可能是上一轮的产物。
  // 只要源码里有任何文件比 dist 新，就把停下——绝不把旧前端当作出厂前端悄悄发出去。
  const newestMtime = (d) => {
    let m = 0;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      const v = e.isDirectory() ? newestMtime(full) : statSync(full).mtimeMs;
      if (v > m) m = v;
    }
    return m;
  };
  const srcNewest = Math.max(
    newestMtime(join(REPO_ROOT, 'app', 'src')),
    statSync(join(REPO_ROOT, 'app', 'index.html')).mtimeMs,
  );
  const distMtime = statSync(join(distDir, 'index.html')).mtimeMs;
  if (srcNewest > distMtime) {
    console.error(
      `✗ app/dist 比源码陈旧（dist ${new Date(distMtime).toISOString()} < 源码 ${new Date(srcNewest).toISOString()}）：先跑 npm run build 再 prepare`,
    );
    process.exit(1);
  }
  copyDir(distDir, outInitialWeb);
  const countSeed = (d) =>
    readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countSeed(join(d, e.name)) : 1), 0);
  console.log(`  ✓ 前端种子已随包：${countSeed(outInitialWeb)} 个文件（来自 app/dist）`);
  // 守卫的 tsc 只查源码不查测试（测试依赖 vitest/jsdom 不进安装包）：生成一份排除 __tests__ 的 tsconfig
  writeFileSync(
    join(outApp, 'tsconfig.guard.json'),
    JSON.stringify(
      {
        extends: './tsconfig.app.json',
        compilerOptions: { tsBuildInfoFile: './node_modules/.tmp/tsconfig.guard.tsbuildinfo' },
        include: ['src', '../evolve/src'],
        // 守卫的 tsc 不看任何测试：随包依赖里没有 vitest（BANNED 闸明确禁止测试运行时进包），
        // 所以两边的测试都必须排掉，否则装机上 `guard_run` 会在第二步报
        // `error TS2307: Cannot find module 'vitest'`（2026-12-23 装机实测正是这样）。
        exclude: [
          'src/**/__tests__/**',
          'src/**/*.test.ts',
          'src/**/*.test.tsx',
          '../evolve/src/__tests__/**',
          '../evolve/src/**/*.test.ts',
        ],
      },
      null,
      2,
    ) + '\n',
  );
  console.log('  ✓ 源码快照（app + evolve）');

  // 2) 精简 node_modules（放 source/app/node_modules，相对 paths 对得上）
  const outModules = join(outApp, 'node_modules');
  for (const name of names) {
    const dest = join(outModules, ...name.split('/'));
    if (existsSync(dest)) continue;
    // 嵌套安装的包要按索引回落查找，否则会静默漏拷（装机上表现为 Cannot find module）
    const src = srcPkgDir(name);
    if (src == null) {
      console.log(`  ⚠ 源树里找不到包，跳过：${name}`);
      continue;
    }
    copyDir(src, dest);
  }
  console.log(`  ✓ 精简依赖 ${names.length} 个包`);

  // 闭包完整性校验：光看包数量与体积发现不了"少一个传递依赖"。
  // 这里做**静态**校验（只在暂存树内按 Node 的解析顺序逐级往上找），
  // 不用 require() 探针——暂存树在仓库里，Node 会往上逃进 app/node_modules 全量树，那是假绿。
  const broken = verifyClosure(outModules);
  if (broken.length > 0) {
    throw new Error(
      `E_STAGING_CLOSURE｜随包依赖闭包不完整（共 ${broken.length} 处，示例：${broken.slice(0, 4).join('; ')}）`,
    );
  }
  console.log('  ✓ 依赖闭包静态校验（暂存树内每个依赖都能按 Node 规则解析到）');

  // 随包基线（守卫用）：受保护文件哈希 + 全部源码哈希/行数（diff 摘要用；行数口径与前端 countSourceLines 一致）
  const walk = (dir, rel, out) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(abs, r, out);
      else if (e.isFile()) out.push({ abs, rel: r });
    }
  };
  const utf8 = (abs) => readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
  const shaText = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
  const lineCount = (t) => t.split(/\r?\n/).length;
  const appSrcEntries = [];
  walk(join(outApp, 'src'), 'src', appSrcEntries);
  const evolveEntries = [];
  walk(join(outEvolve, 'src'), 'evolve/src', evolveEntries);
  const sourceHashes = [];
  for (const e of appSrcEntries) {
    const t = utf8(e.abs);
    sourceHashes.push({ path: `app/${e.rel}`, sha256: shaText(t), lines: lineCount(t) });
  }
  for (const k of APP_TOP_FILES) {
    const abs = join(outApp, k);
    if (!existsSync(abs)) continue;
    const t = utf8(abs);
    sourceHashes.push({ path: `app/${k}`, sha256: shaText(t), lines: lineCount(t) });
  }
  for (const e of evolveEntries) {
    const t = utf8(e.abs);
    sourceHashes.push({ path: e.rel, sha256: shaText(t), lines: lineCount(t) });
  }
  const protectedHashes = [];
  for (const e of appSrcEntries.filter((e) => PROTECTED_APP_FILES.includes(e.rel))) {
    protectedHashes.push({ path: e.rel, sha256: shaText(utf8(e.abs)) });
  }
  for (const k of ['scripts/perfBaseline.mjs', 'scripts/perfBaseline.hash.json']) {
    const abs = join(outApp, k);
    if (existsSync(abs)) protectedHashes.push({ path: k, sha256: shaText(utf8(abs)) });
  }
  for (const e of evolveEntries) {
    protectedHashes.push({ path: e.rel, sha256: shaText(utf8(e.abs)) });
  }
  sourceHashes.sort((a, b) => a.path.localeCompare(b.path));
  protectedHashes.sort((a, b) => a.path.localeCompare(b.path));
  console.log(`  ✓ 随包基线：${protectedHashes.length} 个受保护文件 / ${sourceHashes.length} 个源码文件`);

  // 3) 便携 node
  const outNode = join(args.out, 'node');
  mkdirSync(outNode, { recursive: true });
  if (localNode != null) {
    if (!existsSync(localNode)) throw new Error(`--node-dir 里没有 node.exe：${args.nodeDir}`);
    cpSync(localNode, join(outNode, 'node.exe'));
    console.log(`  ✓ 便携 node（复制本机 node.exe，${mb(dirSize(localNode))}）`);
  } else {
    if (!existsSync(zipPath) || dirSize(zipPath) === 0) {
      console.log(`  … 下载 ${zipUrl}`);
      const bytes = await download(zipUrl, zipPath);
      console.log(`  ✓ 下载完成 ${mb(bytes)}（缓存 ${zipPath}）`);
    }
    const tmp = join(args.cache, `node-v${version}-x64-extract`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    execFileSync('tar', ['-xf', zipPath, '-C', tmp], { stdio: 'inherit' });
    const inner = join(tmp, `node-v${version}-win-x64`);
    const exe = join(inner, 'node.exe');
    if (!existsSync(exe)) throw new Error(`zip 里没找到 node.exe：${exe}`);
    cpSync(exe, join(outNode, 'node.exe'));
    for (const extra of ['LICENSE']) {
      const p = join(inner, extra);
      if (existsSync(p)) cpSync(p, join(outNode, extra));
    }
    rmSync(tmp, { recursive: true, force: true });
    console.log(`  ✓ 便携 node（解压 node.exe，${mb(dirSize(join(outNode, 'node.exe')))}）`);
  }

  // 4) meta.json（清单 + 体积实测）
  const sizes = {
    sourceApp: dirSize(outApp) - dirSize(outModules),
    nodeModules: dirSize(outModules),
    evolve: dirSize(outEvolve),
    node: dirSize(outNode),
  };
  const total = sizes.sourceApp + sizes.nodeModules + sizes.evolve + sizes.node;
  const meta = {
    generatedAt: new Date().toISOString(),
    nodeVersion: `v${version}`,
    nodeSource: localNode != null ? 'local' : zipUrl,
    nodeSha256: sha256File(join(outNode, 'node.exe')),
    deps: names,
    topDeps: rootCount,
    appSourceEntries: APP_SOURCE_ENTRIES,
    protectedHashes,
    sourceHashes,
    sizesBytes: { ...sizes, total },
    sizesText: {
      sourceApp: mb(sizes.sourceApp),
      nodeModules: mb(sizes.nodeModules),
      evolve: mb(sizes.evolve),
      node: mb(sizes.node),
      total: mb(total),
    },
  };
  writeFileSync(join(args.out, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(
    `  ✓ 完成：源码 ${mb(sizes.sourceApp)} + 依赖 ${mb(sizes.nodeModules)} + evolve ${mb(sizes.evolve)} + node ${mb(sizes.node)} = ${mb(total)}`,
  );
  console.log(`  meta：${join(args.out, 'meta.json')}`);
}

main().catch((ex) => {
  console.error(`准备失败：${ex instanceof Error ? ex.message : String(ex)}`);
  process.exitCode = 1;
});
