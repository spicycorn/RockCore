// @vitest-environment jsdom
/**
 * 插件面板（PluginManager）交互用例：列表/空态、启用、停用、跑命令、删除（走软件内确认框）。
 * 运行时单例被 mock 成假的，只验证面板的交互与调用。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ runtime: null as unknown }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('../../lib/evolvePlugins', () => ({ getPluginRuntime: () => h.runtime }));

import { PluginManager, openPluginManager } from '../PluginManager';
import { setAiMode } from '../../lib/aiMode';
import { ConfirmHost } from '../ui';
import { useApp } from '../../store/app';
import type { PluginRecord } from '../../../../evolve/src/index';

function rec(over: Partial<PluginRecord> = {}): PluginRecord {
  return {
    id: 'demo',
    manifest: {
      id: 'demo',
      name: '演示插件',
      version: '1.0.0',
      description: '演示用',
      permissions: [],
      main: 'main.js',
    },
    status: 'disabled',
    commands: [],
    ...over,
  };
}

interface FakeRuntime {
  list: ReturnType<typeof vi.fn>;
  enable: ReturnType<typeof vi.fn>;
  disable: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  runCommand: ReturnType<typeof vi.fn>;
}

let runtime: FakeRuntime;
let toast: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // 插件的启用 / 停用 / 删除已按模式收口：只在「修改软件」档可做。
  // 这一组用例测的是面板行为本身，所以统一切到你授权的那一档；**断言内容一字未改**。
  setAiMode('modify');
  toast = vi.fn();
  runtime = {
    list: vi.fn(async () => [rec()]),
    enable: vi.fn(async () => rec({ status: 'enabled' })),
    disable: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    runCommand: vi.fn(async () => true),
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
      <PluginManager />
      <ConfirmHost />
    </>,
  );
  act(() => {
    openPluginManager();
  });
  await screen.findByText('插件（热插拔）');
}

describe('插件面板', () => {
  it('空态：没有插件时给引导', async () => {
    runtime.list.mockResolvedValue([]);
    await openPanel();
    expect(await screen.findByText(/还没有插件/)).toBeTruthy();
  });

  it('列表：显示名称/版本/状态/描述；启用中显示「停用」、已停用显示「启用」', async () => {
    runtime.list.mockResolvedValue([
      rec(),
      rec({
        id: 'other',
        manifest: { id: 'other', name: '另一个插件', version: '2.0.0', permissions: [], main: 'main.js' },
        status: 'enabled',
      }),
      rec({ id: 'broken', manifest: null, status: 'invalid', error: '缺少 plugin.json' }),
    ]);
    await openPanel();
    expect(await screen.findByText('演示插件')).toBeTruthy();
    expect(screen.getByText('另一个插件')).toBeTruthy();
    expect(screen.getAllByText('已停用').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('启用中')).toBeTruthy();
    expect(screen.getByText(/缺少 plugin\.json/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '启用' }).length).toBe(2); // 停用的 + invalid（invalid 禁用）
    expect(screen.getAllByRole('button', { name: '停用' }).length).toBe(1);
  });

  it('点「启用」：调 runtime.enable，成功后提示；启用失败时 toast 报原因', async () => {
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '启用' }));
    await waitFor(() => {
      expect(runtime.enable).toHaveBeenCalledWith('demo');
    });
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('已启用'));
    });

    runtime.enable.mockResolvedValueOnce(rec({ status: 'failed', error: '入口模块必须导出 activate(ctx)' }));
    fireEvent.click(await screen.findByRole('button', { name: '启用' }));
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('activate'));
    });
  });

  it('点「停用」：调 runtime.disable', async () => {
    runtime.list.mockResolvedValue([rec({ status: 'enabled' })]);
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '停用' }));
    await waitFor(() => {
      expect(runtime.disable).toHaveBeenCalledWith('demo');
    });
  });

  it('点插件命令按钮：调 runtime.runCommand(pluginId, commandId)', async () => {
    runtime.list.mockResolvedValue([
      rec({
        status: 'enabled',
        commands: [{ id: 'c1', title: '点我', run: () => undefined }],
      }),
    ]);
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '点我' }));
    await waitFor(() => {
      expect(runtime.runCommand).toHaveBeenCalledWith('demo', 'c1');
    });
  });

  // 负面用例（本轮新增）：权限收编后，插件管理类动作只在「修改软件」档可做，
  // 且被拒时必须**根本不调 runtime**——只看有没有真调用，不看提示文字写得多漂亮。
  it('计划模式点「启用」：被拒且 runtime.enable 一次都没被调用', async () => {
    setAiMode('plan');
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '启用' }));
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('修改软件'));
    });
    expect(runtime.enable).not.toHaveBeenCalled();
  });

  it('操作软件档点「删除」：连确认框都不该弹，runtime.remove 未被调用', async () => {
    setAiMode('operate');
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('修改软件'));
    });
    expect(runtime.remove).not.toHaveBeenCalled();
  });

  it('计划模式仍能浏览插件列表（没有把功能封死）', async () => {
    setAiMode('plan');
    await openPanel();
    expect(await screen.findByText('演示插件')).toBeTruthy();
  });

  it('删除：先弹软件内确认框，点确认才调 runtime.remove', async () => {
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('删除插件「演示插件」')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(runtime.remove).toHaveBeenCalledWith('demo');
    });
  });
});
