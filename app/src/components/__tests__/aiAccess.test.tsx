// @vitest-environment jsdom
/**
 * 「接入 AI」卡片用例：接入只剩 DSH 一条路。
 *
 * 钉住的四件事：随包插件包状态如实显示（读不到就说读不到）、一键验证跑的是**真实只读查询**
 * 并写清边界（不代表 DSH 已连上）、四家客户端那套配置片段不再出现、
 * 以及一条红线：**整张卡片不起子进程自检、不写别人家配置、不碰已删除的档位命令**。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const invoke = vi.fn(async (..._a: [cmd: string, ...rest: unknown[]]): Promise<unknown> => ({}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, ...rest: unknown[]) => invoke(cmd, ...rest) }));

const reveal = vi.fn(async (_path: string): Promise<void> => undefined);
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: (p: string) => reveal(p) }));

// 库句柄决定"一键验证"能不能跑；db==null 时代码必须直接说明"库还没打开"，而不是发一条空查询
const select = vi.fn(async (_sql: string): Promise<unknown[]> => [
  { sqlite: '3.46.0', tables: 8, holes: 2, segments: 55 },
]);
const storeState: { db: unknown } = { db: { select } };
vi.mock('../../store/app', () => ({
  useApp: Object.assign((sel: (s: { db: unknown }) => unknown) => sel(storeState), { getState: () => storeState }),
}));

import { AiAccessCard } from '../AiAccessCard';

const BUNDLE = {
  dir: 'D:\\Tools\\RockCore\\resources\\mcp-dsh-bundle',
  readme: 'D:\\Tools\\RockCore\\resources\\mcp-dsh-bundle\\README.md',
  files: ['README.md', 'cordis.patch.yml', 'package.json'],
  ready: true,
};

function stub(opts: { bundle?: unknown; audit?: unknown[] } = {}) {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'dsh_bundle_status') return opts.bundle ?? BUNDLE;
    if (cmd === 'audit_tail') return { path: 'D:\\Tools\\RockCore\\mcp-audit.jsonl', items: opts.audit ?? [] };
    return {};
  });
}

beforeEach(() => {
  invoke.mockReset();
  reveal.mockClear();
  select.mockClear();
});
// 这个测试配置不会自动清理 DOM；不清就会串到下一个用例，出现「找到多个同名按钮」的假失败
afterEach(() => cleanup());

describe('AiAccessCard（DSH 一条路）', () => {
  it('插件包就绪：显示真实路径与在场文件数，并写明 DSH 侧状态本软件看不到', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText('已就绪 · 3 个文件')).toBeTruthy());
    expect(screen.getByText(/D:\\Tools\\RockCore\\resources\\mcp-dsh-bundle/)).toBeTruthy();
    expect(screen.getByText(/以 DSH 的「插件」页为准/)).toBeTruthy();
  });

  it('插件包读不到就照实说读不到，此时点「打开这个文件夹」不许去 reveal 一个不存在的路径', async () => {
    stub({ bundle: { ...BUNDLE, ready: false, files: [] } });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText('读不到')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '打开这个文件夹' }));
    expect(reveal).not.toHaveBeenCalled();
    expect(screen.getByText(/没有可打开的文件夹/)).toBeTruthy();
  });

  it('打开这个文件夹：定位到随包 README 所在处（DSH「添加插件」要选的就是那个文件夹）', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '打开这个文件夹' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '打开这个文件夹' }));
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(BUNDLE.readme));
  });

  it('一键验证跑一次真实只读查询，并把数字回显出来', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText('还没跑过')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '跑一次只读查询' }));
    await waitFor(() => expect(screen.getByText(/SQLite 3\.46\.0/)).toBeTruthy());
    expect(select).toHaveBeenCalledTimes(1);
    const sql = String(select.mock.calls[0][0]);
    expect(sql).toMatch(/sqlite_version\(\)/);
    expect(sql).toMatch(/count\(\*\) FROM boreholes/);
    // 只读：这条语句里不许出现任何写操作
    expect(sql).not.toMatch(/INSERT|UPDATE|DELETE|DROP|ALTER|BEGIN/i);
    expect(screen.getByText(/表 8 ｜ 钻孔 2 ｜ 分段 55/)).toBeTruthy();
  });

  it('自检的边界写在脸上：它只证明软件侧读得通，DSH 接没接上要看审计', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/这只证明/)).toBeTruthy());
    expect(screen.getByText(/不代表 DSH 已连上/)).toBeTruthy();
    expect(screen.getByText(/看下面的审计有没有新记录/)).toBeTruthy();
  });

  it('库还没打开时不许发查询：直接说明该先做什么', async () => {
    stub();
    (storeState as { db: unknown }).db = null;
    render(<AiAccessCard />);
    fireEvent.click(await screen.findByRole('button', { name: '跑一次只读查询' }));
    expect(select).not.toHaveBeenCalled();
    expect(await screen.findByText(/E_NO_DB/)).toBeTruthy();
    storeState.db = { select };
  });

  it('只剩一条路：不再出现四家客户端与手贴配置片段', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/DSH 插件包 · 一条路/)).toBeTruthy());
    for (const gone of ['Claude 桌面版', 'Cursor', 'opencode', 'goose']) {
      expect(screen.queryByText(gone)).toBeNull();
    }
    expect(screen.queryByText(/mcpServers/)).toBeNull();
    expect(screen.queryByText(/rockcore\.exe/)).toBeNull();
    // 仓库内文档的死链不许再出现在装机界面上
    expect(screen.queryByText(/docs\//)).toBeNull();
  });

  it('红线：整张卡片只碰两个轻命令，不起子进程自检、不写配置、不碰档位命令', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '打开这个文件夹' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '打开这个文件夹' }));
    fireEvent.click(screen.getByRole('button', { name: '跑一次只读查询' }));
    await waitFor(() => expect(screen.getByText(/SQLite 3\.46\.0/)).toBeTruthy());
    const names = invoke.mock.calls.map((c) => String(c[0]));
    // 已删除的档位命令不写在这里（写进来就等于在仓库里留下那两个名字）：
    // 下面那条白名单断言更硬——任何多余命令都会让它红。
    for (const banned of ['mcp_selftest', 'detect_clients', 'install_client_config', 'uninstall_client_config']) {
      expect(names).not.toContain(banned);
    }
    // 白名单锁死：任何新冒出来的 IPC（包括已经删掉的档位读写命令）都会让它红
    expect(new Set(names)).toEqual(new Set(['dsh_bundle_status', 'audit_tail']));
  });

  it('审计有记录时按时间列出工具与结果', async () => {
    stub({ audit: [{ at: 1797000000, tool: 'segment_update', outcome: 'ok', ms: 7 }] });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/segment_update/)).toBeTruthy());
  });
});
