/**
 * 前端诊断采集（计划 B）。
 *
 * 为什么要有它：release 包里分不清「显示有问题」到底是界面、数据还是原生壳的时候，
 * 如果连 console 都看不到，就只能靠猜。这里把运行时错误收进一个小的环形缓冲，脱敏后批量
 * 交给 Rust 落盘（save_front_log），并在「改软件状态」面板提供「复制诊断信息」一键带走。
 *
 * 三条边界，都是刻意的：
 *  1) 只留消息与堆栈，**不写业务数据**——孔号、带小数的数值、四位以上长整数一律打码，
 *     所以日志里搜不到真实钻孔号或岩心数值；行号列号（三位以内）保留，堆栈还能用。
 *  2) 落盘失败就退回内存缓冲，业务照常跑——记日志永远不该把软件带崩。
 *  3) 上报路径里用的是**原始 console 引用**，不是被我们包过的那一个，否则会自己捕获自己形成回环。
 */

import { invoke } from '@tauri-apps/api/core';

export type DiagKind = 'error' | 'reject' | 'console';

export interface DiagEntry {
  /** 首次出现的时刻（ISO） */
  at: string;
  kind: DiagKind;
  /** 已脱敏、已截断的单行文本 */
  message: string;
  /** 同一句话重复出现的次数（去重计数，避免刷屏） */
  times: number;
}

export interface DiagOptions {
  /** 注入给测试用；默认真调用 Tauri 命令 */
  send?: (lines: string[]) => Promise<unknown>;
  maxEntries?: number;
  flushCount?: number;
  flushMs?: number;
}

const MAX_ENTRIES = 50;
const FLUSH_COUNT = 20;
const FLUSH_MS = 2000;
const MAX_MESSAGE = 2000;

/** 脱敏：孔号、小数、四位以上长整数打码（这三类是会被认错成业务数据的样子） */
export function redact(text: string): string {
  const masked = text
    .replace(/\r\n|\r|\n/g, ' ⏎ ')
    .replace(/ZK\s*\d+/gi, '«孔号»')
    .replace(/-?\d+\.\d+/g, '«小数»')
    .replace(/\b\d{4,}\b/g, '«长数»');
  return masked.length <= MAX_MESSAGE ? masked : `${masked.slice(0, MAX_MESSAGE)}…（已截断）`;
}

const store = new Map<string, DiagEntry>();
let installed = false;
let dirty = 0; // 自上次 flush 以来新增/变化的条数
let timer: ReturnType<typeof setInterval> | null = null;
let send: (lines: string[]) => Promise<unknown> = (lines) => invoke('save_front_log', { lines });
let maxEntries = MAX_ENTRIES;
let flushCount = FLUSH_COUNT;
let flushMs = FLUSH_MS;

function record(kind: DiagKind, raw: string): void {
  const message = redact(raw);
  const key = `${kind}|${message}`;
  const hit = store.get(key);
  if (hit != null) {
    hit.times += 1;
  } else {
    store.set(key, { at: new Date().toISOString(), kind, message, times: 1 });
    // 满了丢最旧：最近发生的错误比第一条更有用
    if (store.size > maxEntries) {
      const oldest = store.keys().next();
      if (!oldest.done) store.delete(oldest.value);
    }
  }
  dirty += 1;
  if (dirty >= flushCount) void flush();
}

/** 把未落盘的条目推给 Rust；失败就留在缓冲里等下一次（绝不抛出到业务） */
export async function flush(): Promise<boolean> {
  if (dirty === 0) return true;
  const lines = [...store.values()].map(
    (e) => `[${e.at}] [${e.kind}]${e.times > 1 ? ` ×${e.times}` : ''} ${e.message}`,
  );
  try {
    await send(lines);
    dirty = 0;
    return true;
  } catch {
    return false;
  }
}

/** 给「复制诊断信息」用：缓冲里的全部记录，最新的在最后 */
export function diagnosticsSnapshot(): string {
  const entries = [...store.values()];
  if (entries.length === 0) return '（这次运行还没捕获到前端错误）';
  return entries.map((e) => `[${e.at}] [${e.kind}]${e.times > 1 ? ` ×${e.times}` : ''} ${e.message}`).join('\n');
}

/**
 * 装上捕获。返回卸载函数。重复调用无副作用（只装一次），所以 App 模块顶层调也安全。
 * 测试可以直接调它并注入 send，不碰真实的 Tauri 通道。
 */
export function installFrontDiagnostics(options: DiagOptions = {}): () => void {
  if (options.send != null) send = options.send;
  if (options.maxEntries != null) maxEntries = options.maxEntries;
  if (options.flushCount != null) flushCount = options.flushCount;
  if (options.flushMs != null) flushMs = options.flushMs;
  if (installed) return () => undefined;
  installed = true;

  // 关键：先抓原始 console.error 再包装，上报链路里只用原始那个，避免自捕获回环
  const rawError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    record('console', args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
    rawError(...args);
  };

  const onError = (event: ErrorEvent) => {
    const where = event.filename != null ? ` @${event.filename}:${event.lineno}:${event.colno}` : '';
    const stack = event.error instanceof Error && event.error.stack != null ? ` | ${event.error.stack}` : '';
    record('error', `${event.message ?? '（无 message）'}${where}${stack}`);
  };
  const onReject = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    record('reject', text);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onReject);
  timer = setInterval(() => void flush(), flushMs);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onReject);
    if (timer != null) clearInterval(timer);
    timer = null;
    console.error = rawError;
    installed = false;
  };
}

/** 只给测试用：清空缓冲与状态，避免用例之间互相污染 */
export function resetFrontDiagnosticsForTest(): void {
  store.clear();
  dirty = 0;
  if (timer != null) clearInterval(timer);
  timer = null;
  installed = false;
  maxEntries = MAX_ENTRIES;
  flushCount = FLUSH_COUNT;
  flushMs = FLUSH_MS;
  send = (lines) => invoke('save_front_log', { lines });
}
