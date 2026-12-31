// @vitest-environment jsdom
/**
 * 「接入 AI」说明书卡片用例（PLAN-my278l3l→my49wqw0 连续功能，用例随功能重写）。
 * 重点从"检测/自检按钮好不好使"变成**说明书本身能不能带普通人走完三步**：
 * 静态客户端表、配置片段随选择而变、exe 路径自动填对、复制按钮给出真内容，
 * 以及一条红线用例：**全流程绝不出现检测/自检那四个慢命令**（那是被用户裁定删掉的病根）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { rockcoreExePath } from '../../lib/aiAccess';

const invoke = vi.fn(async (..._a: [cmd: string, ...rest: unknown[]]): Promise<unknown> => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, ...rest: unknown[]) => invoke(cmd, ...rest) }));

// 库路径决定 exe 推导（装机态库与 exe 同目录）。stub 用中立路径：
// 证明卡片显示的是**推导出来的**安装目录，而不是写死的某个默认位。
const storeState = { dbStatus: { dbPath: 'D:\\Tools\\RockCore\\rockcore.db' } };
vi.mock('../../store/app', () => ({
  useApp: (sel: (s: typeof storeState) => unknown) => sel(storeState),
}));

import { AiAccessCard } from '../AiAccessCard';

function stub(opts: { mode?: string; audit?: unknown[] } = {}) {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'policy_get')
      return { mode: opts.mode ?? 'read', path: 'D:\\Tools\\RockCore\\mcp-policy.json', note: '' };
    if (cmd === 'audit_tail') return { path: 'D:\\Tools\\RockCore\\mcp-audit.jsonl', items: opts.audit ?? [] };
    if (cmd === 'policy_set') return { ok: true, mode: 'data', path: 'p' };
    return {};
  });
}

beforeEach(() => invoke.mockReset());
// 这个测试配置不会自动清理 DOM；不清就会串到下一个用例，出现「找到多个同名按钮」的假失败
afterEach(() => cleanup());

describe('AiAccessCard（说明书版）', () => {
  it('渲染三步与客户端表：配置块含 mcpServers 与 mcp --stdio，exe 路径按库位置自动填', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText('第一步 · 选你的 AI 工具，找到它的 MCP 设置入口')).toBeTruthy());
    expect(screen.getByText('第二步 · 复制这段配置，贴进去')).toBeTruthy();
    expect(screen.getByText('第三步 · 重启 AI 工具，一句话验证接上了')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Claude 桌面版' })).toBeTruthy();
    expect(screen.getByText(/"mcpServers"/)).toBeTruthy();
    expect(screen.getByText(/"mcp", "--stdio"/)).toBeTruthy();
    expect(screen.getByText(/D:\\Tools\\RockCore\\rockcore\.exe/)).toBeTruthy();
  });

  it('库路径拿不到时 exe 显示占位符——绝不编造一个写死的默认安装位', () => {
    expect(rockcoreExePath(null)).toBe('<安装目录>\\rockcore.exe');
    expect(rockcoreExePath('')).toBe('<安装目录>\\rockcore.exe');
    // 反例：任何形态的返回都不含 C:\software（安装目录由用户自选，产品不预设）
    expect(rockcoreExePath(undefined)).not.toMatch(/software/i);
  });

  it('红线：全流程绝不调用被裁定的检测/自检命令（detect/selftest/一键写入/撤销）', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cursor' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Cursor' }));
    fireEvent.click(screen.getByRole('button', { name: '可改数据' }));
    fireEvent.click(screen.getByRole('button', { name: '确定切换' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('policy_set', { mode: 'data' }));
    const names = invoke.mock.calls.map((c) => String(c[0]));
    for (const banned of ['detect_clients', 'mcp_selftest', 'install_client_config', 'uninstall_client_config']) {
      expect(names).not.toContain(banned);
    }
    expect(screen.queryByText(/自检中/)).toBeNull();
    expect(screen.queryByText(/检测中/)).toBeNull();
  });

  it('换客户端时配置片段跟着变（opencode 是 type:local，goose 给 YAML）', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'opencode' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'opencode' }));
    expect(screen.getByText(/"type": "local"/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'goose' }));
    expect(screen.getByText(/mcpServers:/)).toBeTruthy();
  });

  it('复制按钮把当前片段写进剪贴板（内容是带 exe 绝对路径的那段）', async () => {
    stub();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '复制上面这段' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '复制上面这段' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    expect(text).toContain('rockcore.exe');
    expect(text).toContain('--stdio');
  });

  it('改权限档必须二次确认，确认后才调 policy_set', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '可改数据' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '可改数据' }));
    expect(screen.getByText(/确定切到「可改数据」吗/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('policy_set', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '确定切换' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('policy_set', { mode: 'data' }));
  });

  it('审计有记录时按时间列出工具与结果', async () => {
    stub({ audit: [{ at: 1797000000, tool: 'segment_update', outcome: 'ok', ms: 7, mode: 'data' }] });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/segment_update/)).toBeTruthy());
  });
});
