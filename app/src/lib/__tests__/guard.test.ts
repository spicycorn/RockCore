import { describe, expect, it, vi } from 'vitest';
import {
  backupIdOf,
  backupsToPrune,
  diffProtected,
  diffSource,
  isProtectedPath,
  protectedDiffEmpty,
  PROTECTED_FILES,
  runGuard,
  sha256Hex,
  sortBackups,
  type FileHash,
  type SourceFile,
} from '../../../../evolve/src/index';
import { checkSourceRelPath, createEvolveRuntime, joinWin, type EvolveRuntimeDeps } from '../evolveRuntime';

const ENV = {
  base_dir: 'C:\\app',
  web_dir: 'C:\\app\\web',
  backups_dir: 'C:\\app\\web-backups',
  source_dir: 'C:\\res\\evolve-runtime\\source',
  app_dir: 'C:\\res\\evolve-runtime\\source\\app',
  node_path: 'C:\\res\\evolve-runtime\\node\\node.exe',
  initial_web_dir: 'C:\\res\\evolve-runtime\\source\\initial-web',
};
const APP = ENV.app_dir;
const SOURCE = ENV.source_dir;
const RUNTIME = SOURCE.slice(0, SOURCE.length - '\\source'.length);
const META = joinWin(RUNTIME, 'meta.json');

interface Harness {
  deps: EvolveRuntimeDeps;
  calls: Array<{ cmd: string; args?: Record<string, unknown> }>;
  files: Map<string, string>;
}

function harness(
  files: Record<string, string>,
  handlers: Record<string, (args?: Record<string, unknown>) => unknown> = {},
): Harness {
  const store = new Map(Object.entries(files));
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const deps: EvolveRuntimeDeps = {
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ cmd, ...(args !== undefined ? { args } : {}) });
      if (cmd in handlers) return handlers[cmd](args) as T;
      if (cmd === 'evolve_env') return ENV as unknown as T;
      throw new Error(`未打桩的 invoke：${cmd}`);
    },
    readBytes: async (path: string) => {
      const text = store.get(path);
      if (text == null) throw new Error(`no file ${path}`);
      return new TextEncoder().encode(text);
    },
    writeBytes: async (path: string, bytes: Uint8Array) => {
      store.set(path, new TextDecoder().decode(bytes));
    },
    listDir: async (dir: string) => {
      const prefix = `${dir}\\`;
      const entries = [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((k) => ({ name: k.slice(prefix.length), path: k, size: store.get(k)?.length ?? 0 }));
      return { files: entries, truncated: false };
    },
  };
  return { deps, calls, files: store };
}

const hashOf = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text));

describe('guard 纯逻辑', () => {
  it('isProtectedPath：按文件分级——口径文件拦住、同目录非口径文件放开；前缀只剩 perfBaseline 与 evolve 核心；带 .. 的一律不算', () => {
    expect(isProtectedPath('src/engine/classify.ts')).toBe(true);
    expect(isProtectedPath('app/src/engine/enums.ts')).toBe(true);
    expect(isProtectedPath('scripts/perfBaseline.mjs')).toBe(true);
    expect(isProtectedPath('scripts/perfBaseline.hash.json')).toBe(true);
    expect(isProtectedPath('evolve/src/tools.ts')).toBe(true);
    expect(isProtectedPath('app/src/lib/foo.ts')).toBe(false);
    expect(isProtectedPath('src/views/ImportView.tsx')).toBe(false);
    // 硬拦截的口径文件：逐个必须拦住，app/ 前缀写法也要拦住
    for (const f of [
      'src/engine/integrity.ts',
      'src/engine/classify.ts',
      'src/engine/classificationTable.ts',
      'src/engine/f02Rules.ts',
      'src/engine/config.ts',
      'src/engine/enums.ts',
      'src/engine/statsModel.ts',
    ]) {
      expect(isProtectedPath(f)).toBe(true);
      expect(isProtectedPath(`app/${f}`)).toBe(true);
    }
    // 放开：同目录里不定义口径的文件不再被整目录前缀连坐（仍可热更，但要逐次确认；
    // 其中 excelImport / segments 由 run_guard 的黄金哈希阶段兜底）
    for (const f of [
      'src/engine/excelImport.ts',
      'src/engine/segments.ts',
      'src/engine/columnModel.ts',
      'src/engine/sectionModel.ts',
      'src/engine/reportModel.ts',
      'src/engine/reportExport.ts',
      'src/engine/dxfExport.ts',
      'src/engine/holeGeometry.ts',
      'src/engine/boreholeGeometry.ts',
      'src/engine/attachmentMatch.ts',
      'src/engine/perfUtils.ts',
    ]) {
      expect(isProtectedPath(f)).toBe(false);
    }
    // 整目录前缀语义确实没了：src/engine/ 下随便一个新文件名不再自动受保护
    expect(isProtectedPath('src/engine/whateverNew.ts')).toBe(false);
    expect(isProtectedPath('src/engine/../App.tsx')).toBe(false);
    expect(isProtectedPath('')).toBe(false);
  });

  it('sha256Hex：与标准向量一致', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('diffProtected：改/增/删分别列出', () => {
    const base: FileHash[] = [
      { path: 'a', sha256: '1' },
      { path: 'b', sha256: '2' },
      { path: 'c', sha256: '3' },
    ];
    const cur: FileHash[] = [
      { path: 'a', sha256: '1' },
      { path: 'b', sha256: '9' },
      { path: 'd', sha256: '4' },
    ];
    const d = diffProtected(base, cur);
    expect(d).toEqual({ changed: ['b'], added: ['d'], removed: ['c'] });
    expect(protectedDiffEmpty(d)).toBe(false);
    expect(protectedDiffEmpty({ changed: [], added: [], removed: [] })).toBe(true);
  });

  it('runGuard：受保护文件被改 → 直接拦截且不跑命令；显式解锁才继续；tsc 失败停住，后面标跳过', async () => {
    const base: FileHash[] = [{ path: 'src/engine/classify.ts', sha256: '1' }];
    const changed: FileHash[] = [{ path: 'src/engine/classify.ts', sha256: '2' }];

    const run1 = vi.fn(async () => ({ ok: true, output: '' }));
    const blocked = await runGuard({ current: changed, baseline: base, run: run1 });
    expect(blocked.ok).toBe(false);
    expect(run1).not.toHaveBeenCalled();
    expect(blocked.steps.map((s) => [s.id, s.ok])).toEqual([
      ['protected', false],
      ['tsc', false],
      ['perf', false],
      ['build', false],
    ]);
    expect(blocked.steps[0].detail).toContain('src/engine/classify.ts');

    const run2 = vi.fn(async () => ({ ok: true, output: '' }));
    const unlocked = await runGuard({
      current: changed,
      baseline: base,
      run: run2,
      allowProtectedChanges: true,
    });
    expect(unlocked.ok).toBe(true);
    expect(unlocked.steps[0].detail).toContain('显式解锁');
    expect(run2.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['tsc', 'perf', 'build']);

    const run3 = vi.fn(async (id: string) =>
      id === 'tsc' ? { ok: false, output: 'TS2307: 找不到模块' } : { ok: true, output: '' },
    );
    const failed = await runGuard({ current: base, baseline: base, run: run3 });
    expect(failed.ok).toBe(false);
    expect(failed.steps.map((s) => [s.id, s.ok])).toEqual([
      ['protected', true],
      ['tsc', false],
      ['perf', false],
      ['build', false],
    ]);
    expect(failed.steps[1].detail).toContain('TS2307');
    expect(failed.steps[2].detail).toContain('跳过');
  });

  it('runGuard：没有随包基线时受保护步骤按通过处理', async () => {
    const r = await runGuard({
      current: [{ path: 'src/engine/classify.ts', sha256: '1' }],
      baseline: null,
      run: async () => ({ ok: true, output: '' }),
    });
    expect(r.ok).toBe(true);
    expect(r.steps[0].detail).toContain('没有受保护基线');
  });

  it('diffSource：新增/修改/删除 + 行数变化', () => {
    const base: SourceFile[] = [
      { path: 'app/src/a.ts', sha256: 'a1', lines: 10 },
      { path: 'app/src/b.ts', sha256: 'b1', lines: 5 },
      { path: 'evolve/src/x.ts', sha256: 'x1', lines: 3 },
    ];
    const cur: SourceFile[] = [
      { path: 'app/src/a.ts', sha256: 'a2', lines: 14 },
      { path: 'app/src/b.ts', sha256: 'b1', lines: 5 },
      { path: 'app/src/c.ts', sha256: 'c1', lines: 2 },
    ];
    const d = diffSource(base, cur);
    expect(d.added).toBe(1);
    expect(d.modified).toBe(1);
    expect(d.removed).toBe(1);
    expect(d.deltaLines).toBe(4 + 2 - 3);
    expect(d.files.find((f) => f.path === 'app/src/a.ts')).toMatchObject({
      kind: 'modified',
      oldLines: 10,
      newLines: 14,
      deltaLines: 4,
    });
    expect(d.files.find((f) => f.path === 'evolve/src/x.ts')).toMatchObject({ kind: 'removed' });
  });

  it('备份 id 与裁剪：保留最新 keep 个，旧的在待删列表', () => {
    expect(backupIdOf(1700)).toBe('b1700');
    expect(sortBackups(['b90', 'b200', 'b150'])).toEqual(['b200', 'b150', 'b90']);
    expect(backupsToPrune(['b90', 'b200', 'b150'], 2)).toEqual(['b90']);
    expect(backupsToPrune(['b90'], 5)).toEqual([]);
  });
});

describe('evolveRuntime（宿主适配，假 deps）', () => {
  const baseFiles = (): Record<string, string> => ({
    [joinWin(APP, 'src/engine/classify.ts')]: 'export const x = 1;\n',
    [joinWin(APP, 'scripts/perfBaseline.mjs')]: '// baseline\n',
    [joinWin(APP, 'scripts/perfBaseline.hash.json')]: '{}\n',
    [joinWin(APP, 'src/App.tsx')]: 'export const App = 1;\n',
    [joinWin(SOURCE, 'evolve/src/tools.ts')]: 'export const tools = 1;\n',
  });

  it('protectedSnapshot：列出引擎/黄金哈希/evolve 核心的相对路径与哈希（排序稳定）', async () => {
    const h = harness(baseFiles());
    const rt = createEvolveRuntime(h.deps);
    const snap = await rt.protectedSnapshot();
    const paths = snap.map((s) => s.path);
    expect(paths).toContain('evolve/src/tools.ts');
    expect(paths).toContain('scripts/perfBaseline.mjs');
    expect(paths).toContain('scripts/perfBaseline.hash.json');
    expect(paths).toContain('src/engine/classify.ts');
    // 随包基线只装口径文件，且七项一个不少（fake 里只放了 classify.ts，其余六个记 'missing'——
    // 口径文件被删掉同样算篡改，不能当"没这个文件"放过）
    expect(paths.filter((p) => p.startsWith('src/engine/'))).toHaveLength(PROTECTED_FILES.length);
    expect(snap.find((s) => s.path === 'src/engine/config.ts')?.sha256).toBe('missing');
    // 不定义口径的引擎文件不再进随包基线（这正是这次细化的目的）
    expect(paths).not.toContain('src/engine/excelImport.ts');
    // 排序稳定：与路径字典序一致，两次采集可比
    expect(paths).toEqual([...paths].sort((a, b) => a.localeCompare(b)));
    expect(snap.find((s) => s.path === 'src/engine/classify.ts')?.sha256).toBe(await hashOf('export const x = 1;\n'));
  });

  it('readSource / writeSource：只允许工作副本内相对路径；../ / 盘符 / 绝对路径被拒', async () => {
    const h = harness(baseFiles());
    const rt = createEvolveRuntime(h.deps);
    expect(await rt.readSource('src/App.tsx')).toContain('App');
    await rt.writeSource('src/New.tsx', 'export const N = 2;\n');
    expect(h.files.get(joinWin(APP, 'src/New.tsx'))).toBe('export const N = 2;\n');

    await expect(rt.readSource('../evolve/src/tools.ts')).rejects.toThrow(/路径不合法/);
    await expect(rt.writeSource('C:\\evil.ts', 'x')).rejects.toThrow(/路径不合法/);
    await expect(rt.writeSource('/abs.ts', 'x')).rejects.toThrow(/路径不合法/);
    await expect(rt.writeSource('', 'x')).rejects.toThrow(/路径不能为空/);
    expect(() => checkSourceRelPath('src\\App.tsx')).not.toThrow();
  });

  it('sourceDiff：对照 meta 的 sourceHashes 给出改动摘要与受保护改动列表', async () => {
    const files = baseFiles();
    files[META] = JSON.stringify({
      sourceHashes: [
        { path: 'app/scripts/perfBaseline.hash.json', sha256: await hashOf('{}\n'), lines: 2 },
        { path: 'app/scripts/perfBaseline.mjs', sha256: await hashOf('// baseline\n'), lines: 2 },
        { path: 'app/src/engine/classify.ts', sha256: await hashOf('export const x = 1;\n'), lines: 2 },
        { path: 'app/src/App.tsx', sha256: await hashOf('old'), lines: 1 },
        { path: 'evolve/src/tools.ts', sha256: await hashOf('export const tools = 1;\n'), lines: 2 },
      ],
    });
    // 改了受保护的引擎文件 + 普通 App.tsx；tools.ts 没动
    files[joinWin(APP, 'src/engine/classify.ts')] = 'export const x = 2;\n\nexport const y = 3;\n';
    files[joinWin(APP, 'src/App.tsx')] = 'export const App = 1;\nexport const B = 2;\n';
    const h = harness(files);
    const rt = createEvolveRuntime(h.deps);
    const { diff, changedProtected } = await rt.sourceDiff();
    expect(changedProtected).toEqual(['app/src/engine/classify.ts']);
    expect(diff.files.find((f) => f.path === 'app/src/App.tsx')).toMatchObject({
      kind: 'modified',
      deltaLines: 2,
    });
    // 引擎测试/其它文件也会出现在 diff 里（不在 baseline 里的算新增），但受保护列表里只应有引擎改动
    expect(diff.modified).toBe(2);
  });

  it('guard：基线一致才跑命令；受保护被改 → 不跑任何构建命令', async () => {
    const files = baseFiles();
    const classifyHash = await hashOf('export const x = 1;\n');
    files[META] = JSON.stringify({
      protectedHashes: [
        // 基线按 guard 的清单生成：fake 里只有 classify.ts 存在，其余口径文件如实记 missing
        ...PROTECTED_FILES.map((p) => ({
          path: p,
          sha256: p === 'src/engine/classify.ts' ? classifyHash : 'missing',
        })),
        { path: 'evolve/src/tools.ts', sha256: await hashOf('export const tools = 1;\n') },
        { path: 'scripts/perfBaseline.hash.json', sha256: await hashOf('{}\n') },
        { path: 'scripts/perfBaseline.mjs', sha256: await hashOf('// baseline\n') },
      ],
    });
    const runOk = () => ({ ok: true, code: 0, output: 'ok' });
    const h1 = harness(files, { evolve_run: runOk });
    const rt1 = createEvolveRuntime(h1.deps);
    const r1 = await rt1.guard();
    expect(r1.report.ok).toBe(true);
    expect(h1.calls.filter((c) => c.cmd === 'evolve_run').map((c) => c.args?.kind)).toEqual(['tsc', 'perf', 'build']);

    files[joinWin(APP, 'src/engine/classify.ts')] = 'export const x = 999;\n';
    const h2 = harness(files, { evolve_run: runOk });
    const rt2 = createEvolveRuntime(h2.deps);
    const r2 = await rt2.guard();
    expect(r2.report.ok).toBe(false);
    expect(r2.report.steps[0].detail).toContain('src/engine/classify.ts');
    expect(h2.calls.filter((c) => c.cmd === 'evolve_run')).toHaveLength(0);

    const h3 = harness(files, { evolve_run: runOk });
    const rt3 = createEvolveRuntime(h3.deps);
    const r3 = await rt3.guard({ allowProtectedChanges: true });
    expect(r3.report.ok).toBe(true);
    expect(h3.calls.filter((c) => c.cmd === 'evolve_run')).toHaveLength(3);
  });

  it('deploy / restore / backup 列表 / reload：调用对应 Rust 命令并裁剪旧备份', async () => {
    const backups = [
      { id: 'b200', files: 3, bytes: 300 },
      { id: 'b100', files: 3, bytes: 300 },
      { id: 'b90', files: 3, bytes: 300 },
    ];
    const h = harness(
      {},
      {
        evolve_deploy_web: () => 1234,
        evolve_backups: () => backups,
        evolve_prune_backups: () => 1,
        evolve_restore_backup: () => undefined,
        evolve_reload: () => 'http://127.0.0.1:5555/index.html',
      },
    );
    const rt = createEvolveRuntime(h.deps);
    const dep = await rt.deploy({ now: 200, keep: 2 });
    expect(dep).toEqual({ backupId: 'b200', bytes: 1234, pruned: ['b90'] });
    expect(h.calls.find((c) => c.cmd === 'evolve_deploy_web')?.args).toEqual({
      backupId: 'b200',
    });
    expect(h.calls.find((c) => c.cmd === 'evolve_prune_backups')?.args).toEqual({ keep: 2 });

    await rt.restore('b100');
    expect(h.calls.find((c) => c.cmd === 'evolve_restore_backup')?.args).toEqual({ id: 'b100' });
    expect(await rt.backups()).toEqual(backups);
    expect(await rt.reload()).toContain('127.0.0.1');
  });
});
