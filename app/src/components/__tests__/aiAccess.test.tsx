// @vitest-environment jsdom
/**
 * 「接入 AI」卡片用例。
 * 重点不在像素，而在**普通人能不能靠这三步接上**：客户端列表、接入/撤销按钮的可点性、
 * 自检的成功与失败两种人话、没装客户端时的引导与手动配置、权限档必须二次确认。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { AiAccessCard } from '../AiAccessCard';

const client = (over: Record<string, unknown> = {}) => ({
  id: 'claude',
  name: 'Claude 桌面版',
  found: true,
  path: 'C:\\fakeappdata\\Claude\\claude_desktop_config.json',
  installed: false,
  auto_writable: true,
  note: '',
  ...over,
});

function stub(opts: { clients?: unknown[]; mode?: string; audit?: unknown[]; selftestOk?: boolean } = {}) {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'detect_clients') return opts.clients ?? [client()];
    if (cmd === 'policy_get') return { mode: opts.mode ?? 'read', path: 'C:\\fakeappdata\\mcp-policy.json', note: '' };
    if (cmd === 'audit_tail') return { path: 'C:\\fakeappdata\\mcp-audit.jsonl', items: opts.audit ?? [] };
    if (cmd === 'mcp_selftest')
      return opts.selftestOk === false
        ? { ok: false, tool_count: 0, mode: 'read', error: '启动 MCP 失败：拒绝访问', elapsed_ms: 12 }
        : { ok: true, tool_count: 22, mode: opts.mode ?? 'read', error: '', elapsed_ms: 88 };
    if (cmd === 'install_client_config')
      return { ok: true, path: 'p', backupPath: 'p.rockcore-backup-1', message: '已接入' };
    if (cmd === 'uninstall_client_config')
      return { ok: true, path: 'p', backupPath: 'p.rockcore-backup-1', message: '已撤销' };
    if (cmd === 'policy_set') return { ok: true, mode: 'data', path: 'p' };
    return {};
  });
}

beforeEach(() => invoke.mockReset());
// 这个测试配置不会自动清理 DOM；不清就会串到下一个用例，出现「找到多个同名按钮」的假失败
afterEach(() => cleanup());

describe('AiAccessCard', () => {
  it('渲染三步：客户端列表、权限档、审计区', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText('Claude 桌面版')).toBeTruthy());
    expect(screen.getByRole('button', { name: '接入' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '只读' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '可改数据' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '可改软件' })).toBeTruthy();
    expect(screen.getByText(/还没有任何调用记录/)).toBeTruthy();
  });

  it('点「接入」会调 install_client_config 并随后跑自检', async () => {
    stub();
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '接入' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '接入' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('install_client_config', { id: 'claude' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('mcp_selftest'));
    await waitFor(() => expect(screen.getByText(/连接成功：接口可用，工具 22 个/)).toBeTruthy());
  });

  it('自检失败时给的是人话，不是空白', async () => {
    stub({ selftestOk: false });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: '接入自检' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '接入自检' }));
    // 失败原因在「自检结果」与底部错误条两处都会出现，所以断言至少有一处说了人话，
    // 而不是用 getByText（那会因为命中多处而假失败）
    await waitFor(() => expect(screen.getAllByText(/拒绝访问/).length).toBeGreaterThan(0));
  });

  it('一个客户端都没装时，给出引导与可复制的手动配置', async () => {
    stub({ clients: [client({ found: false, auto_writable: false })] });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/没检测到可用的 AI 工具/)).toBeTruthy());
    expect(screen.getByText(/"mcpServers"/)).toBeTruthy();
  });

  it('不能自动写的客户端（goose/DSH）只提示手动配，不给接入按钮', async () => {
    stub({
      clients: [client({ id: 'goose', name: 'goose', auto_writable: false, note: 'goose 的配置是 YAML，不自动改' })],
    });
    render(<AiAccessCard />);
    await waitFor(() => expect(screen.getByText(/不自动改/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: '接入' })).toBeNull();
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
