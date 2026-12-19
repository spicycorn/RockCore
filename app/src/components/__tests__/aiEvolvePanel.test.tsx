// @vitest-environment jsdom
/**
 * 自进化面板（AiEvolvePanel）用例：状态/改动摘要、跑门禁结果、备份列表、回滚（软件内确认框）。
 * evolveRuntime 单例被 mock 成假的。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ runtime: null as unknown }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('../../lib/evolveRuntime', () => ({ getEvolveRuntime: () => h.runtime }));

import { AiEvolvePanel, openAiEvolvePanel } from '../AiEvolvePanel';
import { ConfirmHost } from '../ui';
import { useApp } from '../../store/app';

interface FakeRuntime {
  env: ReturnType<typeof vi.fn>;
  readMeta: ReturnType<typeof vi.fn>;
  backups: ReturnType<typeof vi.fn>;
  sourceDiff: ReturnType<typeof vi.fn>;
  guard: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
}

let runtime: FakeRuntime;
let toast: ReturnType<typeof vi.fn>;

beforeEach(() => {
  toast = vi.fn();
  runtime = {
    env: vi.fn(async () => ({
      base_dir: 'C:\\app',
      web_dir: 'C:\\app\\web',
      backups_dir: 'C:\\app\\web-backups',
      source_dir: 'C:\\res\\evolve-runtime\\source',
      app_dir: 'C:\\res\\evolve-runtime\\source\\app',
      node_path: 'C:\\res\\evolve-runtime\\node\\node.exe',
      initial_web_dir: 'C:\\res\\evolve-runtime\\source\\initial-web',
    })),
    readMeta: vi.fn(async () => ({
      nodeVersion: 'v24.18.0',
      generatedAt: '2026-12-19T09:18:07.219Z',
    })),
    backups: vi.fn(async () => [{ id: 'b100', files: 3, bytes: 2048 }]),
    sourceDiff: vi.fn(async () => ({
      diff: {
        files: [
          {
            path: 'app/src/App.tsx',
            kind: 'modified',
            oldLines: 2,
            newLines: 4,
            deltaLines: 2,
          },
        ],
        added: 0,
        removed: 0,
        modified: 1,
        deltaLines: 2,
      },
      changedProtected: [],
    })),
    guard: vi.fn(async () => ({
      report: {
        ok: true,
        steps: [
          { id: 'protected', title: '受保护文件', ok: true, detail: '一致' },
          { id: 'tsc', title: 'tsc', ok: true, detail: '通过' },
        ],
      },
      env: {},
    })),
    restore: vi.fn(async () => undefined),
    reload: vi.fn(async () => 'http://127.0.0.1:5555/index.html'),
  };
  h.runtime = runtime;
  useApp.setState({ toast: toast as never });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openPanel(): Promise<void> {
  render(
    <>
      <AiEvolvePanel />
      <ConfirmHost />
    </>,
  );
  act(() => {
    openAiEvolvePanel();
  });
  await screen.findByText('自进化（前端热更）');
}

describe('自进化面板', () => {
  it('打开即刷新：显示随包版本 / 生效前端 / 改动摘要 / 备份列表', async () => {
    await openPanel();
    expect(await screen.findByText('v24.18.0')).toBeTruthy();
    expect(await screen.findByText(/行数/)).toBeTruthy();
    expect(screen.getByText(/app\/src\/App\.tsx/)).toBeTruthy();
    expect(await screen.findByText('b100')).toBeTruthy();
    expect(screen.getByText(/3 个文件 · 2 KB/)).toBeTruthy();
  });

  it('受保护文件被改时给出红色提示', async () => {
    runtime.sourceDiff.mockResolvedValueOnce({
      diff: { files: [], added: 0, removed: 0, modified: 0, deltaLines: 0 },
      changedProtected: ['app/src/engine/classify.ts'],
    });
    await openPanel();
    expect(
      await screen.findByText(/受保护文件被改动（默认拦截，需显式解锁）：app\/src\/engine\/classify\.ts/),
    ).toBeTruthy();
  });

  it('点「跑门禁」：显示每步结果', async () => {
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '跑门禁' }));
    await waitFor(() => {
      expect(runtime.guard).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/受保护文件：一致/)).toBeTruthy();
    expect(screen.getByText(/tsc：通过/)).toBeTruthy();
  });

  it('点「回滚」：先弹软件内确认框，确认后 restore + reload + toast', async () => {
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '回滚' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('回滚前端到备份 b100')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '回滚并重新载入' }));
    await waitFor(() => {
      expect(runtime.restore).toHaveBeenCalledWith('b100');
    });
    await waitFor(() => {
      expect(runtime.reload).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('已回滚到备份 b100'));
    });
  });
});
