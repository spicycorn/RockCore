import { describe, expect, it } from 'vitest';
import {
  AI_KEY,
  AI_DEFAULTS,
  isAiConfigured,
  isAiReady,
  isLocalEndpoint,
  loadAiConfig,
  normalizeBaseUrl,
  parseMaxTokens,
  parseMaxToolRounds,
  parseOperable,
  parseTemperature,
  saveAiConfig,
} from '../aiConfig';
import type { Sql } from '../../db/repos';

/** 只认 settings 表的假 Sql：够 loadAiConfig / saveAiConfig 用，不碰真库 */
function fakeDb(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const db: Sql = {
    execute: async (sql: string, bind?: unknown[]) => {
      if (sql.includes('INSERT INTO settings') && bind != null) store.set(String(bind[0]), String(bind[1]));
      return null;
    },
    select: async <T>(sql: string, bind?: unknown[]): Promise<T[]> => {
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

describe('AI 配置的校验口径', () => {
  it('baseUrl 去空白、去结尾斜杠', () => {
    expect(normalizeBaseUrl('  https://api.deepseek.com/v1/  ')).toBe('https://api.deepseek.com/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:11434/v1///')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeBaseUrl(null)).toBe('');
  });

  it('maxToolRounds：空/非数字回默认 8，小数向下取整，夹在 1–50', () => {
    expect(parseMaxToolRounds('')).toBe(AI_DEFAULTS.maxToolRounds);
    expect(parseMaxToolRounds('abc')).toBe(8);
    expect(parseMaxToolRounds('0')).toBe(1);
    expect(parseMaxToolRounds('999')).toBe(50);
    expect(parseMaxToolRounds('3.9')).toBe(3);
    expect(parseMaxToolRounds(6)).toBe(6);
  });

  it('temperature：空/非数字 = null（用端点默认），数值夹在 0–2', () => {
    expect(parseTemperature('')).toBeNull();
    expect(parseTemperature('abc')).toBeNull();
    expect(parseTemperature('-1')).toBe(0);
    expect(parseTemperature('9')).toBe(2);
    expect(parseTemperature('0.7')).toBeCloseTo(0.7);
  });

  it('maxTokens：空/非数字/小于 1 = null，整数夹在 1–1,000,000', () => {
    expect(parseMaxTokens('')).toBeNull();
    expect(parseMaxTokens('abc')).toBeNull();
    expect(parseMaxTokens('0')).toBeNull();
    expect(parseMaxTokens('-5')).toBeNull();
    expect(parseMaxTokens('1.9')).toBe(1);
    expect(parseMaxTokens('99999999')).toBe(1_000_000);
  });

  it('可操作开关只认 1/true，其它一律当只读（false）', () => {
    expect(parseOperable('1')).toBe(true);
    expect(parseOperable('true')).toBe(true);
    expect(parseOperable('0')).toBe(false);
    expect(parseOperable('')).toBe(false);
    expect(parseOperable(null)).toBe(false);
    expect(parseOperable('yes')).toBe(false);
  });

  it('本地端点识别：localhost / 127.0.0.1 / ::1 / *.localhost 之外都算外部', () => {
    expect(isLocalEndpoint('')).toBe(true);
    expect(isLocalEndpoint('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalEndpoint('http://localhost:8080/v1')).toBe(true);
    expect(isLocalEndpoint('http://[::1]:11434/v1')).toBe(true);
    expect(isLocalEndpoint('https://api.deepseek.com/v1')).toBe(false);
    expect(isLocalEndpoint('not a url')).toBe(false);
  });

  it('isAiConfigured / isAiReady：端点空=未启用；外部端点还要 Key；本地端点 Key 可空', () => {
    expect(isAiConfigured({ baseUrl: '' })).toBe(false);
    expect(isAiConfigured({ baseUrl: 'https://x/v1' })).toBe(true);

    expect(isAiReady({ baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat' })).toBe(false);
    expect(isAiReady({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x', model: 'deepseek-chat' })).toBe(true);
    expect(isAiReady({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'qwen2.5:7b' })).toBe(true);
    expect(isAiReady({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: '' })).toBe(false);
  });
});

describe('AI 配置的读写（settings 表）', () => {
  it('空库读出来就是默认值：未配置、只读、8 轮', async () => {
    const { db } = fakeDb();
    expect(await loadAiConfig(db)).toEqual(AI_DEFAULTS);
  });

  it('保存再读回：baseUrl 规范化、可操作写 1/0、温度与 token 空值能往返', async () => {
    const { db, store } = fakeDb();
    await saveAiConfig(db, {
      baseUrl: ' https://api.deepseek.com/v1/ ',
      apiKey: 'sk-test',
      model: ' deepseek-chat ',
      operable: true,
      maxToolRounds: 3,
      temperature: 0.5,
      maxTokens: 128,
    });
    expect(store.get(AI_KEY.baseUrl)).toBe('https://api.deepseek.com/v1');
    expect(store.get(AI_KEY.operable)).toBe('1');
    expect(store.get(AI_KEY.maxToolRounds)).toBe('3');

    const loaded = await loadAiConfig(db);
    expect(loaded.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(loaded.apiKey).toBe('sk-test');
    expect(loaded.model).toBe('deepseek-chat');
    expect(loaded.operable).toBe(true);
    expect(loaded.maxToolRounds).toBe(3);
    expect(loaded.temperature).toBe(0.5);
    expect(loaded.maxTokens).toBe(128);

    await saveAiConfig(db, { ...loaded, operable: false, temperature: null, maxTokens: null });
    const again = await loadAiConfig(db);
    expect(again.operable).toBe(false);
    expect(again.temperature).toBeNull();
    expect(again.maxTokens).toBeNull();
    expect(store.get(AI_KEY.operable)).toBe('0');
  });

  it('库里存了脏值：读的时候回落默认，不把 NaN / 越界值发出去', async () => {
    const { db } = fakeDb({
      [AI_KEY.maxToolRounds]: 'abc',
      [AI_KEY.temperature]: '9',
      [AI_KEY.maxTokens]: '-3',
      [AI_KEY.operable]: 'yes',
      [AI_KEY.baseUrl]: 'http://127.0.0.1:11434/v1',
    });
    const cfg = await loadAiConfig(db);
    expect(cfg.maxToolRounds).toBe(8);
    expect(cfg.temperature).toBe(2);
    expect(cfg.maxTokens).toBeNull();
    expect(cfg.operable).toBe(false); // 非法写法按只读处理（保守）
    expect(cfg.baseUrl).toBe('http://127.0.0.1:11434/v1');
  });
});
