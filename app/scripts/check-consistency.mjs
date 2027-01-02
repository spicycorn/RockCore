#!/usr/bin/env node
/**
 * 账实一致门禁
 *
 * 目的：这个项目曾经连续跑偏过——README 与使用说明里还写着早已不存在的 v12 模板口径、
 * 技术栈写着被删掉的依赖、测试数量停在 67 项。人写文档会忘记同步，机器不会。
 *
 * 原则：
 *   · 只检查"账与实是否一致"，不产生任何业务结论。
 *   · 一次性报出全部问题（含文件与行号），不修完不会绿。
 *   · 模板版本以生成器脚本里的「（vNN）」为唯一真源，绝不在此写死 v13——
 *     将来模板升到 v14，门禁自动跟随；反而会把没跟上的文档逼出来。
 *
 * 运行：cd app && npm run check:consistency（CI 已挂载）
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const repoRoot = path.resolve(appRoot, '..');

/**
 * 维护者指定的版本号（见 README「版本与发布约定」）。
 * 未经维护者明确指示不得改动；真要升版本，必须连这里一起改——
 * 目的是让"升版本"成为一次显式的、留痕的决定，而不是某次顺手改动的副产品。
 */
const PINNED_VERSION = '0.2.0';

/** 模板里已废弃的旧口径关键词：文档再出现即视为跑偏（会把命中行号打出来）。 */
const LEGACY_DOC_PHRASES = ['长度,块数', '基本信息', '黄底', '岩心段1'];

/** 已废弃的数据层方案名：代码与文档都不应再出现。 */
const REMOVED_DEPENDENCY = '@tauri-apps/plugin-sql';

const problems = [];

/**
 * 以严格 UTF-8 读取：文件本身坏了（GBK/ANSI 混入、非法字节）必须报成一条可读问题，
 * 而不是让后面的 JSON.parse 抛栈——那正是这个仓库刚踩过一次的坑（.gitignore 混合编码）。
 */
function readText(repoRelPath) {
  let buf;
  try {
    buf = readFileSync(path.resolve(repoRoot, repoRelPath));
  } catch {
    problems.push(`${repoRelPath} — 读不到文件`);
    return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    problems.push(`${repoRelPath} — 不是合法 UTF-8，中文内容与规则可能已失效（请另存为 UTF-8）`);
    return null;
  }
}

/** JSON 解析失败同样收成问题，不抛栈。 */
function parseJson(repoRelPath, text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    problems.push(`${repoRelPath} — JSON 解析失败：${e.message}`);
    return null;
  }
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function report(repoRelPath, message, line) {
  problems.push(`${repoRelPath}${line ? `:${line}` : ''} — ${message}`);
}

// ── ① 版本号四处一致，且等于维护者指定版本 ────────────────────────────
const versionFiles = {
  'app/package.json': (t, f) => parseJson(f, t)?.version,
  'app/package-lock.json': (t, f) => {
    const j = parseJson(f, t);
    if (!j) return null;
    const a = j.version;
    const b = j.packages?.['']?.version;
    return a === b ? a : `${a}（根字段）/${b}（packages[""]）不一致`;
  },
  'app/src-tauri/tauri.conf.json': (t, f) => parseJson(f, t)?.version,
  'app/src-tauri/Cargo.toml': (t) => /^version\s*=\s*"([^"]+)"/m.exec(t)?.[1] ?? null,
  'app/src-tauri/Cargo.lock': (t) => /name\s*=\s*"rockcore"\r?\nversion\s*=\s*"([^"]+)"/.exec(t)?.[1] ?? null,
  'app/src-tauri/src/mcp.rs': (t) => /SERVER_VERSION[^"]*"([^"]+)"/.exec(t)?.[1] ?? null,
  'app/src-tauri/resources/mcp-dsh-bundle/package.json': (t, f) => parseJson(f, t)?.version,
};

for (const [file, pick] of Object.entries(versionFiles)) {
  const text = readText(file);
  if (text == null) continue;
  const found = pick(text, file);
  if (found == null) {
    report(file, '读不到版本字段');
  } else if (found !== PINNED_VERSION) {
    report(file, `版本号为 ${found}，应为 ${PINNED_VERSION}`);
  }
}

// ── ② 界面版本号跟着包版本走：数字只在 package.json 一处，界面上用构建注入的值 ──
const appTsx = readText('app/src/App.tsx');
if (appTsx != null) {
  if (!appTsx.includes('v{__APP_VERSION__}')) {
    report(
      'app/src/App.tsx',
      lineOf(appTsx, appTsx.indexOf('rc-wordmark')),
      '顶栏没显示注入的版本号（现场报障要能看出装的是哪版）',
    );
  }
  const hardcoded = /RockCore\s+\d+\.\d+\.\d/.exec(appTsx);
  if (hardcoded) {
    report(
      'app/src/App.tsx',
      lineOf(appTsx, hardcoded.index),
      '界面写死了版本号，应走构建注入的 __APP_VERSION__（数字只许有一个出处）',
    );
  }
}
const viteCfg = readText('app/vite.config.ts');
if (viteCfg != null) {
  if (!viteCfg.includes('__APP_VERSION__')) {
    report('app/vite.config.ts', null, '没把包版本注入成 __APP_VERSION__：界面版本号就没有出处');
  } else if (!viteCfg.includes('package.json')) {
    report('app/vite.config.ts', null, '__APP_VERSION__ 不是从 app/package.json 取的：版本号出现了第二个出处');
  }
}

// ── ③ 模板版本真源：生成器脚本里的（vNN） ─────────────────────────────
const genScript = readText('app/scripts/make-template.mjs');
let templateVersion = null;
if (genScript != null) {
  const m = /[（(]\s*v(\d+)\s*[）)]/.exec(genScript);
  if (!m) {
    report('app/scripts/make-template.mjs', '找不到模板版本标记（vNN），无法校验文档口径');
  } else {
    templateVersion = `v${m[1]}`;
  }
}

// ── ④ 对外口径载体（README + 软件内置说明书）与模板版本一致、不含旧口径词 ──
for (const doc of ['README.md', 'app/src/manual/manual.ts']) {
  const text = readText(doc);
  if (text == null) continue;
  if (templateVersion && !text.includes(templateVersion)) {
    report(doc, `未出现当前模板版本 ${templateVersion}（文档口径可能停留在旧模板）`);
  }
  for (const phrase of LEGACY_DOC_PHRASES) {
    let idx = text.indexOf(phrase);
    while (idx !== -1) {
      report(doc, `出现已废弃的旧口径「${phrase}」`, lineOf(text, idx));
      idx = text.indexOf(phrase, idx + phrase.length);
    }
  }
}
// 说明书首启标记必须跟着版本走：升版后用户才会再被自动带到说明书页一次
const manualTs = readText('app/src/manual/manual.ts');
if (manualTs != null) {
  const mm = /MANUAL_SEEN_MARK = '([^']+)'/.exec(manualTs);
  if (mm == null) {
    report('app/src/manual/manual.ts', '找不到 MANUAL_SEEN_MARK 定义（首启自动打开会失效）');
  } else if (mm[1] !== PINNED_VERSION) {
    report('app/src/manual/manual.ts', `MANUAL_SEEN_MARK=${mm[1]}，应为当前版本 ${PINNED_VERSION}`);
  }
}

// ── ⑤ 已废弃的依赖不得回到代码或文档 ─────────────────────────────────
const pkgJson = readText('app/package.json');
const pkgObj = parseJson('app/package.json', pkgJson);
if (pkgObj) {
  for (const field of ['dependencies', 'devDependencies']) {
    if (REMOVED_DEPENDENCY in (pkgObj[field] ?? {})) {
      report('app/package.json', `${field} 里又出现了已废弃的 ${REMOVED_DEPENDENCY}`);
    }
  }
}
const readme = readText('README.md');
if (readme != null && readme.includes('plugin-sql')) {
  report('README.md', `技术栈描述残留 ${REMOVED_DEPENDENCY} 字样`, lineOf(readme, readme.indexOf('plugin-sql')));
}

// ── ⑥ .gitignore 必须是可解码的 UTF-8，且真的忽略了依赖与构建产物 ──────
// 中文注释和规则都靠这个文件；一旦编码写坏，忽略规则会整段失效，
// 于是 node_modules、dist、本地 .db（里面有真实工程数据）可能被误提交到远端。
const gitignorePath = path.resolve(repoRoot, '.gitignore');
try {
  const buf = readFileSync(gitignorePath);
  // fatal: true 让解码在遇到非法字节序列时直接抛错，而不是塞替换字符。
  new TextDecoder('utf-8', { fatal: true }).decode(buf);
  const text = buf.toString('utf8');
  // 这三条缺任何一条，都会把不该进仓库的东西推上远端；宁可在这里挡住。
  for (const must of ['node_modules/', 'app/dist/', '*.db']) {
    if (!text.split('\n').some((l) => l.trim() === must)) {
      report('.gitignore', `缺少 ${must} 忽略规则（依赖 / 构建产物 / 本地数据库不该进仓库）`);
    }
  }
} catch (e) {
  report('.gitignore', `不是合法 UTF-8（${e.message}），中文注释与规则可能失效`);
}

// ── ⑦ 界面约定：字号档位真的能全局生效、状态色令牌真的存在────
// 界面很难自动化，但"约定"可以机检。这两类破坏都很安静：
// 令牌被删 → 组件里的 var() 静默变成空值，界面塌成浏览器默认色；
// 混进像素字号 → 设置里的字号档位管不到那一块，用户觉得"调了没反应"。
const UI_TOKENS = [
  '--color-state-idle',
  '--color-state-info',
  '--color-state-ok',
  '--color-state-warn',
  '--color-state-block',
  '--color-state-warn-soft',
  '--color-state-block-soft',
  '--rc-font-scale',
];
const UI_CLASSES = ['.rc-flag', '.rc-table', '.rc-num', '.rc-view', '.rc-toolbar', '.rc-card'];
const stylesCss = readText('app/src/styles.css');
if (stylesCss != null) {
  for (const tok of UI_TOKENS) {
    // 必须匹配「声明」而不是名字：只在 var() 引用里出现过、:root 里却没定义，同样解析成空值
    const decl = new RegExp(`${tok.replace(/-/g, '\\-')}\\s*:`);
    if (!decl.test(stylesCss))
      report('app/src/styles.css', `没有 ${tok} 的声明（只在 var() 里引用等于没定义，会解析成空值）`);
  }
  for (const cls of UI_CLASSES) {
    if (!stylesCss.includes(cls))
      report('app/src/styles.css', `没有 ${cls} 的定义（组件里写它就是个空类，改了样式没效果）`);
  }
  if (!/font-size:\s*calc\(1rem\s*\*\s*var\(--rc-font-scale\)\)/.test(stylesCss)) {
    report('app/src/styles.css', '根字号没挂到 --rc-font-scale，设置页的字号档位不会生效');
  }
}

// 界面文字一律用 rem（Tailwind 的 text-sm 或 text-[…rem]）；扫描整个 src，含注释——
// 注释里写这个字面量同样会被复制进新代码，所以一并拦。
function walkTs(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const PX_FONT = /text-\[\d+(\.\d+)?px\]/;
for (const file of walkTs(path.resolve(appRoot, 'src'))) {
  const text = readFileSync(file, 'utf8');
  const hit = PX_FONT.exec(text);
  if (hit != null) {
    const rel = path.relative(repoRoot, file).split(path.sep).join('/');
    report(rel, `出现像素字号 ${hit[0]}：字号档位管不到它，界面文字请一律用 rem`, lineOf(text, hit.index));
  }
}

// ── ⑧ 发布通道：日常包只嵌运行时引导器，离线包必须还在，两个产物不许同名 ──
// 要装软件的机器绝大多数自带 WebView2 运行库，所以日常包只嵌约 2MB 的引导器，缺了安装时联网补；
// 另有一条离线通道把整套运行库背进包里（约 281MB）专供连不上网的机器。三处都是安静的破坏：
// 默认模式被顺手改回 offlineInstaller → 每个用户白下载 281MB；离线通道被删 → 断网机器装不上；
// 两个产物同名 → 后一个静默盖掉前一个，你以为发出去的是小包。
const DAILY_WEBVIEW = 'embedBootstrapper';
const OFFLINE_CONF_REL = 'app/src-tauri/tauri.offline.conf.json';
const tauriConfRel = 'app/src-tauri/tauri.conf.json';
const tauriConfText = readText(tauriConfRel);
if (tauriConfText != null) {
  const mode = parseJson(tauriConfRel, tauriConfText)?.bundle?.windows?.webviewInstallMode?.type;
  if (mode !== DAILY_WEBVIEW) {
    report(
      tauriConfRel,
      `日常包必须是 ${DAILY_WEBVIEW}（当前 ${mode}）：换成 offlineInstaller 会让每台机器多背约 281MB，` +
        '离线需求走 tauri build --config ' +
        OFFLINE_CONF_REL.replace('app/src-tauri/', 'src-tauri/'),
      lineOf(tauriConfText, tauriConfText.indexOf('webviewInstallMode')),
    );
  }
}

const offlineConfText = readText(OFFLINE_CONF_REL);
if (offlineConfText == null) {
  report(OFFLINE_CONF_REL, '离线通道的覆盖配置不存在，断网机器没有包可装');
} else if (
  parseJson(OFFLINE_CONF_REL, offlineConfText)?.bundle?.windows?.webviewInstallMode?.type !== 'offlineInstaller'
) {
  report(OFFLINE_CONF_REL, '这里必须把 webviewInstallMode.type 设成 offlineInstaller，否则离线通道形同虚设');
}

// 说明书必须跟着这条走：它写着"装的时候要不要联网"，说错了用户会在断网机器上干等。
const STALE_OFFLINE_PHRASE = '安装包自带 WebView2 离线安装器';
const manualText = readText('app/src/manual/manual.ts');
if (manualText != null) {
  if (manualText.includes(STALE_OFFLINE_PHRASE)) {
    report(
      'app/src/manual/manual.ts',
      `还写着「${STALE_OFFLINE_PHRASE}」——日常包已经不带离线安装器了，这句是假话`,
      lineOf(manualText, manualText.indexOf(STALE_OFFLINE_PHRASE)),
    );
  }
  if (!manualText.includes('连不上网就换离线包')) {
    report('app/src/manual/manual.ts', '没说清两个包各自用在哪（断网机器要换离线包），用户只能瞎猜装哪个');
  }
}

// ── 输出 ───────────────────────────────────────────────────────────
if (problems.length > 0) {
  console.error(`账实一致检查未通过（${problems.length} 项）：`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error('\n修完再跑一次；这条检查会常驻 CI。');
  process.exit(1);
}

console.log(
  `账实一致检查通过：版本 ${PINNED_VERSION} ${Object.keys(versionFiles).length} 处同步；文档口径对齐模板 ${templateVersion}；` +
    `无废弃依赖与旧口径残留；界面令牌与 rem 字号约定齐备；发布通道配置对得上（日常包走引导器 + 离线覆盖配置就位）；.gitignore 编码正常。`,
);
