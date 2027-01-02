/**
 * 仓库文本守卫：把「某些文本必须出现 / 绝不允许出现」钉成长期断言。
 *
 * 盯的都是只在干净检出或装机上才暴露的事——文档口径、产物落点、CI 门禁步骤。
 * 一次性 grep 拦不住，所以全部跑在 `npm test` 与 CI 里。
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
/** 只声明用到的两个函数，避免把 any 带进断言 */
type NodeFsLike = {
  readFileSync(path: string, encoding: string): string;
  readdirSync(path: string, options: { recursive: true; encoding: 'utf8' }): string[];
};
type NodeUrlLike = { fileURLToPath(url: string | URL): string };

describe('打包与发布：日常包 + 按需离线包两条通道，标签与 Release 由人操作', () => {
  let workflow = '';

  beforeAll(async () => {
    const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as NodeFsLike;
    const url = (await import(/* @vite-ignore */ 'node:' + 'url')) as NodeUrlLike;
    workflow = fs.readFileSync(
      url.fileURLToPath(new URL('../../../../.github/workflows/build.yml', import.meta.url)),
      'utf8',
    );
  });

  it('手动触发出包：workflow_dispatch 带两个开关（打包 / 是否连离线包一起打）', () => {
    expect(workflow).toMatch(/^\s*workflow_dispatch:\s*$/m);
    expect(workflow).toMatch(/build_installer/);
    expect(workflow, '离线包要有独立开关，否则每次手动触发都被迫打一个 288MB 的包').toMatch(/build_offline/);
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
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*打包日常安装包/.test(l));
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
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*上传日常安装包/.test(l));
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
    // 落点仍只由仓库根 .cargo/config.toml 的 target-dir 定义；打完各自挪进 installers/<通道>/ 再上传，
    // 因为两个包文件名相同，留在原地就会被后一次打包盖掉。
    expect(block).toMatch(/path:\s*\.build\/installers\/online\/\*\.exe/);
    expect(block).not.toMatch(/src-tauri[/\\]target[/\\]release[/\\]bundle/);
    expect(block).not.toMatch(/xlsx/);
    expect(block).not.toMatch(/使用说明/);
  });

  it('离线包只在手动触发时打：推 main 不许每次堆一个约 288MB 的产物', () => {
    const lines = workflow.split(/\r?\n/);
    const buildIdx = lines.findIndex((l) => /tauri\.offline\.conf\.json/.test(l));
    expect(buildIdx, '离线通道不见了：连不上网的机器就没有包可装').toBeGreaterThan(-1);
    const cond =
      lines
        .slice(0, buildIdx)
        .reverse()
        .find((l) => /^\s*if:\s*/.test(l)) ?? '';
    expect(cond).toContain('workflow_dispatch');
    expect(cond).toContain('build_offline');
    expect(cond, '推 main 就打出离线包会把 Actions 存储吃空').not.toContain("github.event_name == 'push'");
  });

  it('两个包产物名必须不同，且顺序要隔开：先挪走日常包再打离线包', () => {
    const names = [...workflow.matchAll(/^\s+name:\s*(RockCore-\S+)$/gm)].map((m) => m[1]);
    expect(names.length, `没认出两个上传产物（${names.join(' / ')}）`).toBe(2);
    expect(new Set(names).size, `两个包共用产物名，后一个会静默盖掉前一个：${names.join(' / ')}`).toBe(2);
    const onlineMove = workflow.search(/bundle\/nsis\/\*\.exe \.build\/installers\/online\//);
    const offlineMove = workflow.search(/bundle\/nsis\/\*\.exe \.build\/installers\/offline\//);
    const offlineBuild = workflow.indexOf('tauri.offline.conf.json');
    expect(onlineMove, '日常包打完没挪出 bundle/nsis：离线打包会把它盖掉').toBeGreaterThan(-1);
    expect(offlineMove, '离线包打完没挪进 installers/offline/：下一次打包会把它盖掉').toBeGreaterThan(offlineBuild);
    expect(offlineBuild, '日常包没在离线打包之前挪走：两个包同名会被静默盖掉').toBeGreaterThan(onlineMove);
  });

  it('CI 里不再有任何自进化步骤：便携 node 缓存、运行时准备、evolve 资源都不许回潮', () => {
    expect(workflow).not.toMatch(/evolve/i);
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

describe('附件的类型口径只有一处出处（报告 F-02 回归锁）', () => {
  /** src 下全部源码文本（测试目录除外：样本值允许出现在那里） */
  let sources: Array<{ path: string; text: string }> = [];

  beforeAll(async () => {
    const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const urlMod = (await import('node:' + 'url')) as unknown as NodeUrlLike;
    const root = urlMod.fileURLToPath(new URL('../..', import.meta.url));
    sources = fsMod
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((n) => /\.tsx?$/.test(n) && !n.includes('__tests__'))
      .map((n) => ({ path: n.split('\\').join('/'), text: fsMod.readFileSync(`${root}/${n}`, 'utf8') }));
    expect(sources.length, '扫描落空：src 下一个源码文件都没读到，这条守卫等于没跑').toBeGreaterThan(50);
  });

  it('白名单不许被抄第二份（抄了就会各认一套类型：mp4 一头能挂一头不能挂）', () => {
    // 认的是"扩展名→MIME 的映射表"这件东西，不是 image/jpeg 这个词：
    // lib/imageCompress.ts 把图片重存成 JPEG 是另一回事，那里没有第二份口径。
    const owners = sources.filter((f) => /jpg:\s*['"]image\/jpeg['"]/.test(f.text)).map((f) => f.path);
    expect(owners, '扩展名→MIME 的映射只该在 lib/attachments.ts 里有一份').toEqual(['lib/attachments.ts']);
    for (const dead of ['guessMime', 'application/acad', 'bytesToBase64']) {
      expect(
        sources.filter((f) => f.text.includes(dead)).map((f) => f.path),
        `${dead} 已经不该留在仓库里`,
      ).toEqual([]);
    }
  });

  it('文件选择器与单文件挂接都跟界面那一个入口走，不各自表述', () => {
    const dialogs = sources.find((f) => f.path.endsWith('lib/dialogs.ts'));
    expect(dialogs, '没读到 lib/dialogs.ts').toBeDefined();
    expect(dialogs!.text).toContain('Object.keys(ATTACH_EXT_MIME)');
    const ops = sources.find((f) => f.path.endsWith('lib/mcp/opsAttachments.ts'));
    expect(ops, '没读到 lib/mcp/opsAttachments.ts').toBeDefined();
    expect(ops!.text).toContain('readAttachment(');
  });
});

describe('开发期假 IPC 桥只活在浏览器里（界面走查用的夹具不许进装机产物）', () => {
  let root = '';
  let fsMod: NodeFsLike;

  beforeAll(async () => {
    fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
    const urlMod = (await import('node:' + 'url')) as unknown as NodeUrlLike;
    root = urlMod.fileURLToPath(new URL('../..', import.meta.url));
  });

  const read = (rel: string): string => fsMod.readFileSync(`${root}/${rel}`, 'utf8');

  it('入口只在 DEV 且检测不到桌面壳时动态导入它，别处不许静态引它', () => {
    const main = read('main.tsx');
    expect(main).toMatch(/import\.meta\.env\.DEV[\s\S]{0,200}await import\('\.\/lib\/devMockBridge'\)/);
    expect(main).not.toMatch(/^import .*devMockBridge/m);
    const users = fsMod
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((n) => /\.tsx?$/.test(n) && !n.includes('__tests__') && !n.endsWith('devMockBridge.ts'))
      .filter((n) => fsMod.readFileSync(`${root}/${n}`, 'utf8').includes('devMockBridge'));
    // 只有 main.tsx 认得它：多一个引用点就多一条把它带进生产构建的路
    expect(users.map((n) => n.split('\\').join('/'))).toEqual(['main.tsx']);
  });

  it('真出过包就验产物：dist 里出现桥的标记就判红', () => {
    // 这条只在 build 之后有说服力；本地没构建过时 dist 不存在，跳过而不是假绿。
    let files: string[];
    try {
      files = fsMod.readdirSync(`${root}/../dist`, { recursive: true, encoding: 'utf8' });
    } catch {
      return;
    }
    const js = files.filter((n) => /\.js$/.test(n));
    expect(js.length, 'dist 存在却一个 js 都没有，这条守卫等于没跑').toBeGreaterThan(0);
    const dirty = js.filter((n) => fsMod.readFileSync(`${root}/../dist/${n}`, 'utf8').includes('ROCKCORE_DEV_MOCK'));
    expect(
      dirty.map((n) => n.split('\\').join('/')),
      '生产产物里混进了开发期假桥',
    ).toEqual([]);
  });
});
