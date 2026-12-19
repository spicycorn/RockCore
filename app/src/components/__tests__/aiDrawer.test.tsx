// @vitest-environment jsdom
/**
 * AI 抽屉的交互用例：开合、未配置引导、发送（含流式结果落历史）、可操作开关落库、取消。
 * 端点用假的 fetch 打桩（JSON 形状，避免依赖 jsdom 里的 Response/ReadableStream）；
 * 设置用只认 settings 表的假 Sql，不碰真库。
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  template: null as Uint8Array | null,
  image: new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: unknown) => {
    if (cmd === 'bundled_template') return mocks.template;
    if (cmd === 'read_file_bytes') return mocks.image;
    return null;
  }),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock('../../lib/dialogs', () => ({
  pickAttachmentFiles: vi.fn(async () => ['C:\\tmp\\photo.png']),
  pickExcelFiles: vi.fn(async () => null),
  pickFolder: vi.fn(async () => null),
  saveFileAs: vi.fn(async () => null),
  pickBackupFile: vi.fn(async () => null),
}));

import { AiDrawer, toggleAiDrawer } from '../AiDrawer';
import { ConfirmHost } from '../ui';
import { useApp } from '../../store/app';
import type { Sql } from '../../db/repos';
import { defaultConfig } from '../../engine/config';

function fakeDb(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const db: Sql = {
    execute: async (sql: string, bind?: unknown[]) => {
      if (sql.includes('INSERT INTO settings') && bind != null) store.set(String(bind[0]), String(bind[1]));
      return null;
    },
    select: async <T,>(sql: string, bind?: unknown[]): Promise<T[]> => {
      if (sql.includes('FROM settings') && bind != null) {
        const key = String(bind[0]);
        return (store.has(key) ? [{ value: store.get(key) }] : []) as unknown as T[];
      }
      return [];
    },
    transaction: async () => 0,
  };
  return { db, store };
}

function jsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    body: null,
    text: async () => JSON.stringify(payload),
  };
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  useApp.setState({ toast: vi.fn() });
});

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as { readFileSync(path: string): Uint8Array };
  const proc = (globalThis as { process?: { cwd(): string } }).process;
  const p = `${proc != null ? proc.cwd() : '.'}/src-tauri/resources/岩心回次统计导入模板.xlsx`;
  const b = fs.readFileSync(p);
  // Tauri IPC 的字节命令返回 Uint8Array；照真实形状给桩
  mocks.template = b;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

async function openDrawer(): Promise<void> {
  render(<AiDrawer />);
  act(() => {
    toggleAiDrawer();
  });
  await screen.findByText('AI 助手');
}

describe('AI 抽屉', () => {
  it('默认收起；toggle 开合；未配置端点显示引导且发送是灰的', async () => {
    useApp.setState({ db: null });
    render(<AiDrawer />);
    expect(screen.queryByText('AI 助手')).toBeNull();

    act(() => {
      toggleAiDrawer();
    });
    expect(await screen.findByText('还没有配置 AI 端点')).toBeTruthy();
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      toggleAiDrawer();
    });
    expect(screen.queryByText('AI 助手')).toBeNull();
  });

  it('已配置本地端点：发送 → 用户与助手消息出现，历史落在 settings', async () => {
    const { db, store } = fakeDb({ 'ai.baseUrl': 'http://127.0.0.1:11434/v1', 'ai.model': 'm' });
    useApp.setState({ db });
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '你好呀' } }] }),
    ) as unknown as typeof fetch;

    await openDrawer();
    const box = screen.getByPlaceholderText(/问 AI/);
    fireEvent.change(box, { target: { value: '你好' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText('你好呀')).toBeTruthy();
    expect(screen.getByText('你好')).toBeTruthy();
    const saved = JSON.parse(store.get('evolve.history') ?? '[]') as Array<{ role: string; content: string }>;
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(saved[1].content).toBe('你好呀');
    // 成功后回到可发送状态
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeTruthy();
    });
  });

  it('发送中显示「停止」；点停止 → 提示已取消并把输入退回输入框', async () => {
    const { db } = fakeDb({ 'ai.baseUrl': 'http://127.0.0.1:11434/v1', 'ai.model': 'm' });
    useApp.setState({ db });
    globalThis.fetch = vi.fn(
      (_input: unknown, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ) as unknown as typeof fetch;

    await openDrawer();
    fireEvent.change(screen.getByPlaceholderText(/问 AI/), { target: { value: '慢问题' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const stop = await screen.findByRole('button', { name: '停止' });
    fireEvent.click(stop);
    expect(await screen.findByText(/已取消/)).toBeTruthy();
    await waitFor(() => {
      expect((screen.getByPlaceholderText(/问 AI/) as HTMLTextAreaElement).value).toBe('慢问题');
    });
  });

  it('可操作开关写 settings（ai.operable=1），并弹出提示', async () => {
    const { db, store } = fakeDb({ 'ai.baseUrl': 'http://127.0.0.1:11434/v1', 'ai.model': 'm' });
    const toast = vi.fn();
    useApp.setState({ db, toast: toast as never });
    await openDrawer();
    const box = screen.getByRole('checkbox', { name: /可操作/ });
    fireEvent.click(box);
    await waitFor(() => {
      expect(store.get('ai.operable')).toBe('1');
    });
    expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('可操作'));
  });

  it('外部端点：顶栏显示「数据外发」提示', async () => {
    const { db } = fakeDb({ 'ai.baseUrl': 'https://api.example.com/v1', 'ai.model': 'm', 'ai.apiKey': 'sk' });
    useApp.setState({ db });
    await openDrawer();
    expect(await screen.findByText('外部端点·数据外发')).toBeTruthy();
    expect(screen.getByText('数据会发到外部端点')).toBeTruthy();
  });
});

// 下面这条内含 previewWorkbook 的 ExcelJS 整表往返：coverage 的 v8 插桩下 2.6s、机器满载实测 5.6s，
// 会顶到 vitest 默认的 5s 线，所以单独放宽（策略见 app/vite.config.ts 的注释）。
// 上面 5 条纯交互用例仍走默认 5s，不动。
const roundTrip = { timeout: 30000 };
// ↑ it 给 30s、下面的子等待给 20s：子等待必须小于 it 超时，否则满载时的失败会变成
//   「找不到元素」这种误导性文案，而不是可读的超时。20s 的依据是维护者那一轮
//   tests 累计 40.66s / 墙钟 30.75s（约平时 6 倍慢）时，8s 的子等待会被顶穿。

describe('发图 → 识别 → 回填模板预览 → 确认后提交', () => {
  it('选图后发送：走视觉识别 + previewWorkbook，确认框点「确认导入」才 commitImport', roundTrip, async () => {
    const { db } = fakeDb({ 'ai.baseUrl': 'http://127.0.0.1:11434/v1', 'ai.model': 'm' });
    const commitImport = vi.fn(async () => true);
    const applyTemplateParams = vi.fn(async () => 1);
    const toast = vi.fn();
    useApp.setState({
      db,
      toast: toast as never,
      config: defaultConfig(),
      boreholeId: 1,
      boreholes: [{ id: 1, number: 'ZK09' } as never],
      commitImport: commitImport as never,
      applyTemplateParams: applyTemplateParams as never,
    });
    const record = {
      boreholeNo: 'ZK09',
      params: { collarX: 12 },
      runs: [
        {
          runNo: 1,
          runLength: 1.2,
          rock: '硬质岩',
          structure: '整体状或巨厚层状结构',
          hardness: '坚硬岩',
          pieces: [1.2],
        },
      ],
    };
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: JSON.stringify(record) } }] }),
    ) as unknown as typeof fetch;

    render(
      <>
        <AiDrawer />
        <ConfirmHost />
      </>,
    );
    act(() => {
      toggleAiDrawer();
    });
    const imageBtn = (await screen.findByRole('button', { name: '图片…' }, { timeout: 20000 })) as HTMLButtonElement;
    await waitFor(() => {
      expect(imageBtn.disabled).toBe(false);
    });
    fireEvent.click(imageBtn);
    expect(await screen.findByAltText('photo.png', undefined, { timeout: 20000 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(await screen.findByText('AI 识别结果确认导入', undefined, { timeout: 20000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));

    await waitFor(
      () => {
        expect(commitImport).toHaveBeenCalledTimes(1);
      },
      { timeout: 20000 },
    );
    const call = commitImport.mock.calls[0] as unknown[];
    expect(call[3]).toBe(1);
    expect(applyTemplateParams).toHaveBeenCalledWith(1, { collarX: 12 });
    await waitFor(
      () => {
        expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('AI 识别并导入完成'));
      },
      { timeout: 20000 },
    );
  });
});
