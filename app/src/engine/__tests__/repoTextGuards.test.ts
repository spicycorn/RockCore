/**
 * 仓库文本守卫（计划 14 验收后补挂，用户 2026-12-18 指定）。
 *
 * 这三条断言原本登记为计划里的 pwsh grep 判据（C8/C9/C10），但插件的检跑环境起不了
 * 嵌套 pwsh——审计日志里三条都在 27~39 ms 内以退出码 1 结束，而 pwsh 真启动要 600 ms
 * 以上，所以是 spawn 被挡，不是代码退步。判据本身没法在插件里改（没有这个动作，
 * 也不该去手改插件账本），于是把同样的断言搬进测试：跑在 `npm test` 与 CI 里，
 * 比一次性 grep 更长期。
 *
 * 读文件优先走 Vite 的 `?raw`：本项目 tsconfig 的 types 只开了 `vite/client`
 * （没装 @types/node），写 `import 'node:fs'` 会直接把 `tsc -b` 弄红。
 * 只有 CI workflow 那份例外——它在 Vite root（app/）之外，`?raw` 会被 vite 以
 * "Denied ID" 拒掉，所以那条改用运行时动态 import 取 node 的 fs（计算式说明符
 * 绕开 TS 的模块解析，跑在 vitest 的 node 环境里），并自己声明最小形状，不引 any。
 *
 * 每条都对应一个"改坏了必须有人知道"的约定，不是装饰性断言。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import view3d from '../../views/Borehole3DView.tsx?raw';
import dxfEngine from '../dxfExport.ts?raw';

/** 只声明用到的两个函数，避免把 any 带进断言 */
type NodeFsLike = { readFileSync(path: string, encoding: string): string };
type NodeUrlLike = { fileURLToPath(url: string | URL): string };

describe('DXF 类别层名只有一份映射（台账 E12 的收口成果）', () => {
  it('三维页不再自己定义 segLayer', () => {
    expect(view3d).not.toMatch(/function\s+segLayer/);
    expect(view3d).not.toMatch(/const\s+segLayer\s*=/);
  });

  it('三维页用的是引擎那份 sectionBandLayer（import 与调用点都在）', () => {
    expect(view3d).toMatch(/import\s*\{[^}]*sectionBandLayer[^}]*\}\s*from\s*'\.\.\/engine\/dxfExport'/s);
    expect(view3d).toMatch(/sectionBandLayer\(/);
  });

  it('引擎那一份确实导出 sectionBandLayer（唯一真源不许消失）', () => {
    expect(dxfEngine).toMatch(/export function sectionBandLayer/);
  });

  it('不许再出现「rock_class - 1」这种 1 基写法（S1 修掉的错一档 bug）', () => {
    // RockClass 是 0 基（Ⅰ=0…Ⅴ=4）。旧副本写成 [...][rock_class-1]，
    // 让三维导出的类别图层整体低一档、Ⅰ类掉进 SEG_UNK，剖面导出却一直是对的。
    expect(dxfEngine).toMatch(/SEG_UNK/);
    expect(dxfEngine).not.toMatch(/rock_class\s*-\s*1/);
    expect(view3d).not.toMatch(/rock_class\s*-\s*1/);
  });
});

describe('打包与发布：手动出单个安装包，标签与 Release 由人操作（2026-12-19 定的新流程）', () => {
  let workflow = '';

  /** 完整 prepare 的 run 行（行尾不带任何参数；带 --placeholder 之类占位尾巴的不算「完整」） */
  const PREPARE_RUN = /^\s*run:\s*node scripts\/prepare-evolve-runtime\.mjs\s*$/;

  /** 从某行往上找本步骤自己的 "- name:" 行，用来按步骤切块（判断这一步自己有没有带 if:） */
  const stepStart = (lines: string[], idx: number) =>
    lines.slice(0, idx).reduce((acc, l, i) => (/^\s*-\s+name:/.test(l) ? i : acc), -1);

  beforeAll(async () => {
    const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as NodeFsLike;
    const url = (await import(/* @vite-ignore */ 'node:' + 'url')) as NodeUrlLike;
    workflow = fs.readFileSync(
      url.fileURLToPath(new URL('../../../../.github/workflows/build.yml', import.meta.url)),
      'utf8',
    );
  });

  it('手动触发出包：workflow_dispatch 带 build_installer 输入项与 upload-artifact', () => {
    expect(workflow).toMatch(/^\s*workflow_dispatch:\s*$/m);
    expect(workflow).toMatch(/build_installer/);
    expect(workflow).toMatch(/actions\/upload-artifact@v\d+/);
  });

  it('工作流不再碰标签与 Release：没有 tags 触发、没有 gh release、步骤名里也没有 Release', () => {
    expect(workflow).not.toMatch(/tags:\s*\[/);
    expect(workflow).not.toMatch(/gh release/);
    const lines = workflow.split(/\r?\n/);
    const stepNames = lines.filter((l) => /^\s*-\s+name:/.test(l)).join('\n');
    expect(stepNames).not.toMatch(/Release/);
  });

  it('打包步骤在推 main（push）与手动勾选时跑，PR 与标签不打包', () => {
    const lines = workflow.split(/\r?\n/);
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*Tauri 打包/.test(l));
    expect(nameIdx).toBeGreaterThan(-1);
    const condIdx = lines.findIndex((l, i) => i > nameIdx && /^\s*if:\s*/.test(l));
    expect(condIdx).toBeGreaterThan(nameIdx);
    expect(lines[condIdx]).toContain("github.event_name == 'push'");
    expect(lines[condIdx]).toContain('workflow_dispatch');
    expect(lines[condIdx]).not.toContain('pull_request');
    expect(lines[condIdx]).not.toContain('refs/tags');
  });

  it('上传安装包的步骤与打包步骤同一条件（不打包就不传空产物）', () => {
    const lines = workflow.split(/\r?\n/);
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*上传安装包/.test(l));
    expect(nameIdx).toBeGreaterThan(-1);
    const condIdx = lines.findIndex((l, i) => i > nameIdx && /^\s*if:\s*/.test(l));
    expect(condIdx).toBeGreaterThan(nameIdx);
    expect(lines[condIdx]).toContain("github.event_name == 'push'");
    expect(lines[condIdx]).toContain('workflow_dispatch');
  });

  it('artifact 只上传安装包 exe 一个文件（不混模板与使用说明，避免目录嵌套）', () => {
    const at = workflow.indexOf('actions/upload-artifact');
    expect(at).toBeGreaterThan(-1);
    const block = workflow.slice(at, at + 700);
    // 产物落点由仓库根 .cargo/config.toml 的 target-dir 定义，本地与 CI 共用同一条规则；
    // 这里锁新落点，并额外禁止再出现入库前的旧路径——否则 CI 与本地会各自漂移（2026-12-21 就是这么红的）。
    expect(block).toMatch(/path:\s*\.build\/rust-target\/release\/bundle\/nsis\/\*\.exe/);
    expect(block).not.toMatch(/src-tauri[/\\]target[/\\]release[/\\]bundle/);
    expect(block).not.toMatch(/xlsx/);
    expect(block).not.toMatch(/使用说明/);
  });

  // 下面三条锁的是 2026-12-19 CI 那次红的现场：tauri 的 build script（cargo check 也会跑它）会校验
  // bundle.resources 里**每条** glob 至少命中一个文件，而 tauri.conf.json 声明了 "evolve-runtime/**/*"。
  // 那个目录是 gitignore 的构建产物：本机一直有、CI 干净检出没有，所以错只在 CI 出现，报的是
  //   glob pattern evolve-runtime/**/* path not found or didn't match any files.
  // 当时 prepare 步骤既排在 cargo check 之后、又只在 push / 手动触发时跑。修法是「先备好运行时再碰 cargo」；
  // 这三条里任何一条被改掉，那个红就会回来——而且本地跑 tauri build 完全看不出来。

  it('自进化运行时在任何 cargo 调用之前生成（build script 会校验 resources 的 glob）', () => {
    const lines = workflow.split(/\r?\n/);
    const prep = lines.findIndex((l) => PREPARE_RUN.test(l));
    const cargo = lines.findIndex((l) => /^\s*-\s+name:.*Rust 代码检查/.test(l));
    expect(prep).toBeGreaterThan(-1);
    expect(cargo).toBeGreaterThan(-1);
    expect(prep).toBeLessThan(cargo);
  });

  it('准备运行时的步骤不许带条件（cargo check 对 PR 也跑，prepare 有 if 就照样红）', () => {
    const lines = workflow.split(/\r?\n/);
    const prep = lines.findIndex((l) => PREPARE_RUN.test(l));
    expect(prep).toBeGreaterThan(-1);
    const start = stepStart(lines, prep);
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start, prep + 1).some((l) => /^\s*if:\s*/.test(l))).toBe(false);
  });

  it('node zip 的缓存步骤在准备运行时之前（否则每个 PR 都白下一遍约 35 MB）', () => {
    const lines = workflow.split(/\r?\n/);
    const cache = lines.findIndex((l) => /^\s*path:\s*app\/\.evolve-runtime-cache\s*$/.test(l));
    const prep = lines.findIndex((l) => PREPARE_RUN.test(l));
    expect(cache).toBeGreaterThan(-1);
    expect(prep).toBeGreaterThan(-1);
    expect(cache).toBeLessThan(prep);
  });
});

/**
 * 自进化守卫的保护清单只能有一份（计划 E 的同源锁）。
 * guard.ts 在 Vite root（app/）之外，`?raw` 会被拒，所以沿用本文件既有的运行时动态 import 取 node fs。
 */
describe('自进化守卫的保护清单只有一份（口径文件硬拦、其余 engine 文件放开）', () => {
  let guardText = '';
  let prepareText = '';
  let runtimeText = '';

  beforeAll(async () => {
    const urlMod = await import('node:' + 'url');
    const pathMod = await import('node:' + 'path');
    const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const path = pathMod as unknown as {
      dirname(p: string): string;
      resolve(p: string, to: string): string;
      join(...parts: string[]): string;
    };
    const here = path.dirname((urlMod as unknown as NodeUrlLike).fileURLToPath(import.meta.url));
    // __tests__ → engine → src → app → 仓库根
    const root = path.resolve(here, '../../../..');
    guardText = fsMod.readFileSync(path.join(root, 'evolve/src/guard.ts'), 'utf8');
    prepareText = fsMod.readFileSync(path.join(root, 'app/scripts/prepare-evolve-runtime.mjs'), 'utf8');
    runtimeText = fsMod.readFileSync(path.join(root, 'app/src/lib/evolveRuntime.ts'), 'utf8');
  });

  const arrayOf = (src: string, name: string): string[] => {
    const m = src.match(new RegExp(`(?:export )?const ${name} = \\[([\\s\\S]*?)\\n?\\]`));
    return m ? [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]) : [];
  };

  it('PROTECTED_PREFIXES 里不再有整条 src/engine/ 目录（否则不定义口径的文件被连坐）', () => {
    const prefixes = arrayOf(guardText, 'PROTECTED_PREFIXES');
    expect(prefixes).not.toContain('src/engine/');
    expect(prefixes).toEqual(
      expect.arrayContaining(['scripts/perfBaseline.mjs', 'scripts/perfBaseline.hash.json', 'evolve/src/']),
    );
  });

  it('guard 的口径清单与 prepare 写进随包基线的那份逐字相同（不同源就是假绿）', () => {
    const fromGuard = arrayOf(guardText, 'PROTECTED_FILES');
    const fromPrepare = arrayOf(prepareText, 'PROTECTED_APP_FILES');
    expect(fromGuard).toHaveLength(7);
    expect(fromPrepare.sort()).toEqual([...fromGuard].sort());
    expect(fromGuard).toContain('src/engine/integrity.ts');
  });

  it('evolveRuntime 按清单采集受保护哈希，不再整条扫 src/engine 目录', () => {
    expect(runtimeText).toMatch(/PROTECTED_FILES/);
    expect(runtimeText).not.toMatch(/joinWin\([^)]*'src\/engine'/);
  });
});

describe('随包前端的版本记账不能被悄悄改掉（PLAN-my0ullwn：旧 web/ 不得遮住新前端）', () => {
  let mainText = '';

  beforeAll(async () => {
    const urlMod = await import('node:' + 'url');
    const pathMod = await import('node:' + 'path');
    const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const path = pathMod as unknown as {
      dirname(p: string): string;
      resolve(p: string, to: string): string;
      join(...parts: string[]): string;
    };
    const here = path.dirname((urlMod as unknown as NodeUrlLike).fileURLToPath(import.meta.url));
    // __tests__ → engine → src → app → 仓库根
    const root = path.resolve(here, '../../../..');
    mainText = fsMod.readFileSync(path.join(root, 'app/src-tauri/src/main.rs'), 'utf8');
  });

  it('清单里必须登记程序版本 appVersion（缺了它，升级后旧 web/ 会静默遮住新内置 dist）', () => {
    expect(mainText).toMatch(/fn write_web_manifest\(root: &Path, app_version: &str\)/);
    expect(mainText).toMatch(/"appVersion"\s*:\s*app_version/);
    // 任何一处调用退回"只传路径"的老签名，都会丢掉版本记账 —— 必须是 0 处
    expect(mainText).not.toMatch(/write_web_manifest\(&web\)/);
  });

  it('resolve_web_url 必须先比对版本、不一致就用随包种子重铺；铺不动要回退内置 dist', () => {
    expect(mainText).toMatch(
      // 从函数头起 3000 字内依次出现：读版本 → 比对 → 重铺 → 铺不动才返回 None
      /fn resolve_web_url[\s\S]{0,3000}?web_manifest_app_version[\s\S]{0,3000}?restock_web_from_seed[\s\S]{0,3000}?return None/,
    );
    // 重铺实现自身必须"清干净再复制、并当场重建清单后自证"，否则会出现铺一半继续用的脏状态
    expect(mainText).toMatch(
      /fn restock_web_from_seed[\s\S]{0,1200}?clear_dir[\s\S]{0,1200}?copy_dir_all[\s\S]{0,1200}?write_web_manifest[\s\S]{0,1200}?verify_web_tree/,
    );
  });
});

describe('写动作统一刷新库级计数（重测 R-07 回归锁）', () => {
  let appTs = '';
  beforeAll(async () => {
    const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const urlMod = (await import('node:' + 'url')) as unknown as NodeUrlLike;
    appTs = fsMod.readFileSync(urlMod.fileURLToPath(new URL('../../store/app.ts', import.meta.url)), 'utf8');
  });

  it('afterWrite 单点包装 refreshDbStatus；每个改库计数的写动作成功路径必须走它', () => {
    expect(appTs).toMatch(/const afterWrite = async[\s\S]{0,150}refreshDbStatus\(\)/);
    const writeActions = [
      'saveProject',
      'removeProject',
      'saveProfileLine',
      'removeProfileLine',
      'saveProfileBoundary',
      'removeProfileBoundary',
      'saveBorehole',
      'applyTemplateParams',
      'createBoreholeFromTemplate',
      'removeBorehole',
      'commitImport',
      'commitBatch',
      'saveSegmentEdits',
      'splitSegmentAt',
      'mergeSegmentsAt',
      'regradeSegments',
    ];
    // 按 "async name(" 行首边界切出每个 action 的函数体（缩进跟随 prettier，不限层数）
    const marks = [...appTs.matchAll(/^ {2,}async (\w+)\(/gm)].map((m) => ({ name: m[1], idx: m.index ?? 0 }));
    const bodies = new Map<string, string>();
    marks.forEach((mk, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].idx : appTs.length;
      bodies.set(mk.name, appTs.slice(mk.idx, end));
    });
    for (const fn of writeActions) {
      expect(bodies.has(fn), `store 里已没有名为 ${fn} 的 action——改名了就把守卫名单一起改，否则它形同虚设`).toBe(true);
      expect(bodies.get(fn), `${fn} 的成功路径没走 afterWrite：dbStatus 滞后会复发`).toContain('await afterWrite()');
    }
  });
});

describe('说明书首启自动打开（重测需求 4 回归锁）', () => {
  it('store init 比对版本标记后只自动开一次，并写回标记', async () => {
    const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const urlMod = (await import('node:' + 'url')) as unknown as NodeUrlLike;
    const storeTs = fsMod.readFileSync(urlMod.fileURLToPath(new URL('../../store/app.ts', import.meta.url)), 'utf8');
    expect(storeTs).toContain('getSetting(db, MANUAL_SEEN_KEY)) !== MANUAL_SEEN_MARK');
    expect(storeTs).toContain('setSetting(db, MANUAL_SEEN_KEY, MANUAL_SEEN_MARK)');
    expect(storeTs).toContain("set({ activeTab: 'manual' })");
  });
});
