// @vitest-environment jsdom
/**
 * 前端诊断采集的行为用例（计划 B）。
 *
 * 关注点不是"有没有这个函数"，而是四件真会出事的事：错误确实被捕获、重复错误不刷屏、
 * 缓冲不会无限涨、日志里搜不到业务数据。另外两条专门防空判：脱敏不能把堆栈行号一起抹掉，
 * 落盘失败不能冒到业务。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(true)) }));

import {
  diagnosticsSnapshot,
  flush,
  installFrontDiagnostics,
  redact,
  resetFrontDiagnosticsForTest,
} from '../frontDiagnostics';

let uninstall: (() => void) | null = null;
let sent: string[][] = [];
const send = vi.fn((lines: string[]) => {
  sent.push(lines);
  return Promise.resolve(true);
});

const fireError = (message: string) => {
  // message / filename / lineno 都是只读 getter，只能用构造参数传
  window.dispatchEvent(new ErrorEvent('error', { message, filename: 'assets/index.js', lineno: 42, colno: 9 }));
};

beforeEach(() => {
  sent = [];
  send.mockClear();
  send.mockImplementation((lines: string[]) => {
    sent.push(lines);
    return Promise.resolve(true);
  });
  resetFrontDiagnosticsForTest();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  resetFrontDiagnosticsForTest();
  vi.restoreAllMocks();
});

describe('redact 脱敏', () => {
  it('孔号、小数、四位以上长整数都不再原样出现', () => {
    const text = redact('回次 ZK09 深度 12.34 录入编号 20240118 完整度异常');
    expect(text).not.toContain('ZK09');
    expect(text).not.toContain('12.34');
    expect(text).not.toContain('20240118');
    expect(text).toContain('完整度异常');
  });

  it('堆栈里的文件名与行列号（三位以内）要保留，否则日志没法用', () => {
    const text = redact('TypeError: x is undefined at load (assets/index.js:42:9)');
    expect(text).toContain('index.js:42:9');
  });

  it('换行被压成一行，日志才是一行一条', () => {
    expect(redact('第一行\n第二行\r\n第三行')).not.toMatch(/[\r\n]/);
  });

  it('超长消息截断，不给日志塞一坨', () => {
    expect(redact('x'.repeat(5000)).length).toBeLessThan(2100);
  });
});

describe('捕获与缓冲', () => {
  it('window 抛错后被记入，快照里能看到 [error] 与时间戳', () => {
    uninstall = installFrontDiagnostics({ send });
    fireError('分段保存失败');
    const snap = diagnosticsSnapshot();
    expect(snap).toContain('[error]');
    expect(snap).toContain('分段保存失败');
    expect(snap).toMatch(/\[\d{4}-\d{2}-\d{2}T/);
  });

  it('未处理的 Promise 拒绝也记（kind 是 reject）', () => {
    uninstall = installFrontDiagnostics({ send });
    const ev = Object.assign(new Event('unhandledrejection'), { reason: new Error('读取库失败 5.5') });
    window.dispatchEvent(ev);
    const snap = diagnosticsSnapshot();
    expect(snap).toContain('[reject]');
    expect(snap).toContain('读取库失败');
    expect(snap).not.toContain('5.5');
  });

  it('同一句话重复 30 次只留一条并计数，不刷屏', () => {
    uninstall = installFrontDiagnostics({ send, flushCount: 1000 });
    for (let i = 0; i < 30; i++) fireError('老问题又来啦');
    const snap = diagnosticsSnapshot();
    expect(snap.split('\n')).toHaveLength(1);
    expect(snap).toContain('×30');
  });

  it('超过上限丢最旧、留最新', () => {
    uninstall = installFrontDiagnostics({ send, maxEntries: 3, flushCount: 1000 });
    for (const m of ['错误1', '错误2', '错误3', '错误4', '错误5']) fireError(m);
    const lines = diagnosticsSnapshot().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.join('|')).not.toContain('错误1');
    expect(lines.join('|')).toContain('错误5');
  });

  it('console.error 被包一层，同时原始输出仍然发生（不能被我们吞掉）', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    uninstall = installFrontDiagnostics({ send, flushCount: 1000 });
    // 这条用例验的是「数字会被脱敏成 «小数»」，所以探针必须是数字；但短数字会被行首的
    // ISO 时间戳撞上（实测 04:50:37.259 里就含 `7.25`，那次断言就被**时间戳**判红，与脱敏无关）。
    // 取一个时间戳里不可能出现的长小数：脱敏照样命中，时间戳永远撞不上。
    console.error('渲染炸了 8231749.5');
    expect(diagnosticsSnapshot()).toContain('[console]');
    expect(diagnosticsSnapshot()).not.toContain('8231749.5');
    expect(spy).toHaveBeenCalledWith('渲染炸了 8231749.5');
  });

  it('卸载后不再捕获', () => {
    uninstall = installFrontDiagnostics({ send, flushCount: 1000 });
    uninstall();
    uninstall = null;
    fireError('卸载后的错误');
    expect(diagnosticsSnapshot()).toBe('（这次运行还没捕获到前端错误）');
  });
});

describe('落盘时机与失败降级', () => {
  it('到条数阈值就发一次，行里带 kind', async () => {
    uninstall = installFrontDiagnostics({ send, flushCount: 2 });
    fireError('甲');
    expect(send).not.toHaveBeenCalled();
    fireError('乙');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(sent[0]).toHaveLength(2);
    expect(sent[0][0]).toContain('[error]');
  });

  it('定时器也会发（没人操作时错误照样落盘）', async () => {
    vi.useFakeTimers();
    try {
      uninstall = installFrontDiagnostics({ send, flushCount: 1000, flushMs: 10 });
      fireError('定时器该发了');
      await vi.advanceTimersByTimeAsync(30);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('落盘失败只返回 false，不冒到调用方；缓冲仍在，下一轮还能重发', async () => {
    send.mockImplementation(() => Promise.reject(new Error('通道断了')));
    uninstall = installFrontDiagnostics({ send, flushCount: 1000 });
    fireError('网络断了');
    await expect(flush()).resolves.toBe(false);
    expect(diagnosticsSnapshot()).toContain('网络断了');

    send.mockImplementation((lines: string[]) => {
      sent.push(lines);
      return Promise.resolve(true);
    });
    await expect(flush()).resolves.toBe(true);
    expect(sent.at(-1)?.join('|')).toContain('网络断了');
  });

  it('没有新东西时不再发（不空转刷盘）', async () => {
    uninstall = installFrontDiagnostics({ send, flushCount: 1 });
    fireError('就一条');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await flush();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
