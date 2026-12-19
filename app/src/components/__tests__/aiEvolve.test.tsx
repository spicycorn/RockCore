// @vitest-environment jsdom
/**
 * 自进化工具（阶段 5）用例：read_source / write_source / run_guard / apply_evolution / rollback_evolution。
 * 运行时单例（evolveRuntime）被 mock 成假的；工具自身只做参数校验与门禁/部署流程编排。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ runtime: null as unknown }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('../../lib/evolveRuntime', () => ({ getEvolveRuntime: () => h.runtime }));

import { buildWriteTools } from '../../lib/evolveWriteTools';
import type { ToolDefinition } from '../../../../evolve/src/index';

interface FakeRuntime {
  listSource: ReturnType<typeof vi.fn>;
  readSource: ReturnType<typeof vi.fn>;
  writeSource: ReturnType<typeof vi.fn>;
  sourceDiff: ReturnType<typeof vi.fn>;
  guard: ReturnType<typeof vi.fn>;
  deploy: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  backups: ReturnType<typeof vi.fn>;
}

let runtime: FakeRuntime;
let tools: ToolDefinition[];

const tool = (name: string): ToolDefinition => {
  const t = tools.find((x) => x.name === name);
  if (t == null) throw new Error(`缺工具 ${name}`);
  return t;
};

const steps = [
  { id: 'protected', title: '受保护', ok: true, detail: '一致' },
  { id: 'tsc', title: 'tsc', ok: true, detail: '通过' },
  { id: 'perf', title: 'perf', ok: true, detail: '通过' },
  { id: 'build', title: 'build', ok: true, detail: '通过' },
];

beforeEach(() => {
  runtime = {
    listSource: vi.fn(async () => ['src/App.tsx', 'evolve/src/guard.ts']),
    readSource: vi.fn(async () => 'export const x = 1;\n'),
    writeSource: vi.fn(async () => undefined),
    sourceDiff: vi.fn(async () => ({
      diff: {
        files: [{ path: 'app/src/App.tsx', kind: 'modified', oldLines: 2, newLines: 4, deltaLines: 2 }],
        added: 0,
        removed: 0,
        modified: 1,
        deltaLines: 2,
      },
      changedProtected: [],
    })),
    guard: vi.fn(async () => ({ report: { ok: true, steps }, env: {} })),
    deploy: vi.fn(async () => ({ backupId: 'b200', bytes: 1024, pruned: [] })),
    restore: vi.fn(async () => undefined),
    reload: vi.fn(async () => 'http://127.0.0.1:5555/index.html'),
    backups: vi.fn(async () => []),
  };
  h.runtime = runtime;
  tools = buildWriteTools({} as never);
});

describe('read_source / write_source', () => {
  it('read_source：不给 path 列清单；给 path 读内容；超长截断；抛错转 error', async () => {
    expect(await tool('read_source').handler({})).toMatchObject({ files: ['src/App.tsx', 'evolve/src/guard.ts'] });
    expect(await tool('read_source').handler({ path: 'src/App.tsx' })).toMatchObject({
      path: 'src/App.tsx',
      content: 'export const x = 1;\n',
    });
    runtime.readSource.mockResolvedValueOnce('a'.repeat(25000));
    const long = (await tool('read_source').handler({ path: 'big.ts' })) as { content: string; length: number };
    expect(long.length).toBe(25000);
    expect(long.content).toContain('已截断');
    runtime.readSource.mockRejectedValueOnce(new Error('no such file'));
    expect(await tool('read_source').handler({ path: 'missing.ts' })).toMatchObject({
      error: 'no such file',
    });
  });

  it('write_source：普通文件直接写；受保护文件默认拒绝、allowProtected=true 才放行；运行时错误转 error', async () => {
    expect(await tool('write_source').handler({ path: 'src/App.tsx', content: 'x' })).toMatchObject({
      ok: true,
      path: 'src/App.tsx',
    });
    expect(runtime.writeSource).toHaveBeenCalledWith('src/App.tsx', 'x');

    const blocked = (await tool('write_source').handler({
      path: 'src/engine/classify.ts',
      content: 'x',
    })) as { error?: string };
    expect(blocked.error).toContain('受保护');
    expect(runtime.writeSource).toHaveBeenCalledTimes(1);

    expect(
      await tool('write_source').handler({
        path: 'src/engine/classify.ts',
        content: 'x',
        allowProtected: true,
      }),
    ).toMatchObject({ ok: true, path: 'src/engine/classify.ts' });
    expect(runtime.writeSource).toHaveBeenCalledTimes(2);

    const blocked2 = (await tool('write_source').handler({
      path: 'evolve/src/tools.ts',
      content: 'x',
    })) as { error?: string };
    expect(blocked2.error).toContain('受保护');

    runtime.writeSource.mockRejectedValueOnce(new Error('路径不合法（只允许工作副本内的相对路径）：../x'));
    const bad = (await tool('write_source').handler({ path: '../x', content: 'x' })) as { error?: string };
    expect(bad.error).toContain('路径不合法');
  });
});

describe('run_guard / apply_evolution / rollback_evolution', () => {
  it('run_guard：把 allowProtectedChanges 透传；返回每步结果；异常转 error', async () => {
    expect(await tool('run_guard').handler({})).toMatchObject({ ok: true, steps });
    expect(runtime.guard).toHaveBeenCalledWith({});
    await tool('run_guard').handler({ allowProtectedChanges: true });
    expect(runtime.guard).toHaveBeenLastCalledWith({ allowProtectedChanges: true });

    runtime.guard.mockRejectedValueOnce(new Error('内置 node 缺失'));
    expect(await tool('run_guard').handler({})).toMatchObject({ error: '内置 node 缺失' });
  });

  it('apply_evolution：门禁通过才部署并 reload；返回 diff 摘要与备份 id', async () => {
    const res = (await tool('apply_evolution').handler({ note: '改导入提示' })) as Record<string, unknown>;
    expect(res).toMatchObject({ ok: true, backupId: 'b200', url: 'http://127.0.0.1:5555/index.html' });
    expect(res.diff).toMatchObject({ modified: 1, deltaLines: 2 });
    expect(runtime.deploy).toHaveBeenCalledWith({ keep: 3 });
    expect(runtime.reload).toHaveBeenCalledTimes(1);

    runtime.deploy.mockClear();
    runtime.guard.mockResolvedValueOnce({
      report: { ok: false, steps: [{ id: 'tsc', title: 'tsc', ok: false, detail: 'TS2307' }] },
      env: {},
    });
    const failed = (await tool('apply_evolution').handler({})) as { ok?: boolean; error?: string; steps?: unknown[] };
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('门禁未通过');
    expect(runtime.deploy).not.toHaveBeenCalled();
  });

  it('apply_evolution：受保护文件被改且没解锁 → 直接拒绝，不跑门禁', async () => {
    runtime.sourceDiff.mockResolvedValueOnce({
      diff: {
        files: [{ path: 'app/src/engine/classify.ts', kind: 'modified', oldLines: 1, newLines: 2, deltaLines: 1 }],
        added: 0,
        removed: 0,
        modified: 1,
        deltaLines: 1,
      },
      changedProtected: ['app/src/engine/classify.ts'],
    });
    const res = (await tool('apply_evolution').handler({})) as { error?: string };
    expect(res.error).toContain('受保护文件被改动');
    expect(runtime.guard).not.toHaveBeenCalled();

    runtime.sourceDiff.mockResolvedValueOnce({
      diff: { files: [], added: 0, removed: 0, modified: 0, deltaLines: 0 },
      changedProtected: ['app/src/engine/classify.ts'],
    });
    const ok = (await tool('apply_evolution').handler({ allowProtectedChanges: true })) as { ok?: boolean };
    expect(ok.ok).toBe(true);
    expect(runtime.guard).toHaveBeenLastCalledWith({ allowProtectedChanges: true });
  });

  it('rollback_evolution：restore 后 reload；缺 backupId 报错', async () => {
    expect(await tool('rollback_evolution').handler({ backupId: 'b100' })).toMatchObject({
      ok: true,
      backupId: 'b100',
    });
    expect(runtime.restore).toHaveBeenCalledWith('b100');
    expect(runtime.reload).toHaveBeenCalledTimes(1);
    expect(await tool('rollback_evolution').handler({})).toMatchObject({ error: 'backupId 必填' });
  });
});
