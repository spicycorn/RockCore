// @vitest-environment jsdom
/**
 * AI 确认框（AiConfirm）的交互用例：
 *  - 高风险：高风险提示 + danger 样式 + 按钮文字「确认执行（不可撤销）」，点确认才 true；
 *  - 非高风险：没有高风险提示，点取消 → false；
 *  - 确认框 Host 没挂载：直接 false（没拿到确认就不执行）；
 *  - 忙碌标记：setAiBusy 通知订阅者（主界面据此锁定交互）。
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

import { confirmAiTool, isAiBusy, setAiBusy, subscribeAiBusy } from '../AiConfirm';
import { ConfirmHost } from '../ui';
import type { ConfirmRequest } from '../../../../evolve/src/index';

const req = (over: Partial<ConfirmRequest> = {}): ConfirmRequest => ({
  tool: 'update_segment',
  title: '改一个分段的围岩参数',
  argsPreview: '{"segmentId":11}',
  impact: '将修改分段 id=11 并重算该段围岩类别',
  risk: 'write',
  highRisk: false,
  ...over,
});

afterEach(() => {
  cleanup();
  setAiBusy(false);
  vi.clearAllMocks();
});

describe('confirmAiTool（软件内确认框）', () => {
  it('高风险：显示高风险提示与 danger 文案；点「确认执行（不可撤销）」才 true', async () => {
    render(<ConfirmHost />);
    let p!: Promise<boolean>;
    act(() => {
      p = confirmAiTool(
        req({
          highRisk: true,
          title: '提交导入（覆盖目标钻孔的旧数据）',
          impact: '将整体替换目标钻孔的回次与分段数据',
        }),
      );
    });
    expect(await screen.findByText(/AI 请求：提交导入/)).toBeTruthy();
    expect(screen.getByText(/工具：提交导入（覆盖目标钻孔的旧数据）/)).toBeTruthy();
    expect(screen.getByText(/高风险操作：每次都会询问/)).toBeTruthy();
    expect(screen.getByText(/此操作不可撤销/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认执行（不可撤销）' }));
    await expect(p).resolves.toBe(true);
  });

  it('非高风险：没有高风险提示与 danger 文案；点「取消」→ false', async () => {
    render(<ConfirmHost />);
    let p!: Promise<boolean>;
    act(() => {
      p = confirmAiTool(req());
    });
    expect(await screen.findByText(/AI 请求：改一个分段的围岩参数/)).toBeTruthy();
    expect(screen.queryByText(/高风险操作：每次都会询问/)).toBeNull();
    expect(screen.queryByText(/此操作不可撤销/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await expect(p).resolves.toBe(false);
  });

  it('确认框 Host 没挂载 → 直接 false（没拿到确认就不执行）', async () => {
    await expect(confirmAiTool(req())).resolves.toBe(false);
  });
});

describe('AI 忙碌标记', () => {
  it('setAiBusy 只在值变化时通知订阅者；取消订阅后不再收到', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAiBusy(listener);
    expect(isAiBusy()).toBe(false);
    setAiBusy(true);
    expect(isAiBusy()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    setAiBusy(true); // 同一个值不重复通知
    expect(listener).toHaveBeenCalledTimes(1);
    setAiBusy(false);
    expect(isAiBusy()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    setAiBusy(true);
    expect(listener).toHaveBeenCalledTimes(2);
    setAiBusy(false);
  });
});
