/**
 * AI 助手配置（OpenAI 兼容端点）——settings 键、默认值、合法性校验都只写在这一处。
 *
 * 约定（与仓库其它阈值一致）：
 *  - 存在 settings 表（`ai.*`），界面可调；默认值只在下面定义一份；
 *  - 脏值回落默认（或夹到合法区间），绝不把非法值直接发出去 / 存成 NaN；
 *  - `baseUrl` 留空 = 未启用；
 *  - 端点主机不是 localhost / 127.0.0.1 / ::1 → 视为外部端点（界面必须明示数据会外发）。
 */

import { getSetting, setSetting, type Sql } from '../db/repos';

export const AI_KEY = {
  baseUrl: 'ai.baseUrl',
  apiKey: 'ai.apiKey',
  model: 'ai.model',
  operable: 'ai.operable',
  maxToolRounds: 'ai.maxToolRounds',
  temperature: 'ai.temperature',
  maxTokens: 'ai.maxTokens',
} as const;

export const AI_DEFAULTS = {
  baseUrl: '',
  apiKey: '',
  model: '',
  /** 可操作开关：false = 只读（默认），true = 可写数据 / 可操作 */
  operable: false,
  maxToolRounds: 8,
  temperature: null as number | null,
  maxTokens: null as number | null,
} as const;

export const AI_MAX_TOOL_ROUNDS_MIN = 1;
export const AI_MAX_TOOL_ROUNDS_MAX = 50;
export const AI_TEMPERATURE_MIN = 0;
export const AI_TEMPERATURE_MAX = 2;
export const AI_MAX_TOKENS_MIN = 1;
export const AI_MAX_TOKENS_MAX = 1_000_000;

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  operable: boolean;
  maxToolRounds: number;
  temperature: number | null;
  maxTokens: number | null;
}

/** 去首尾空白、去结尾多余的 `/`（`https://x/v1/` 与 `https://x/v1` 是同一个端点） */
export function normalizeBaseUrl(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

/** 1–50 的整数；空/非数字回默认 8；小数向下取整 */
export function parseMaxToolRounds(raw: string | number | null | undefined): number {
  const t = String(raw ?? '').trim();
  if (t === '') return AI_DEFAULTS.maxToolRounds;
  const n = Number(t);
  if (!Number.isFinite(n)) return AI_DEFAULTS.maxToolRounds;
  return Math.min(AI_MAX_TOOL_ROUNDS_MAX, Math.max(AI_MAX_TOOL_ROUNDS_MIN, Math.floor(n)));
}

/** 0–2；空/非数字 = null（用端点默认） */
export function parseTemperature(raw: string | number | null | undefined): number | null {
  const t = String(raw ?? '').trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.min(AI_TEMPERATURE_MAX, Math.max(AI_TEMPERATURE_MIN, n));
}

/** 正整数；空/非数字/小于 1 = null（用端点默认） */
export function parseMaxTokens(raw: string | number | null | undefined): number | null {
  const t = String(raw ?? '').trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || Math.floor(n) < AI_MAX_TOKENS_MIN) return null;
  return Math.min(AI_MAX_TOKENS_MAX, Math.floor(n));
}

/** settings 里只存 '1' / '0'；其它写法一律当 false（只读，保守） */
export function parseOperable(raw: string | null | undefined): boolean {
  return raw === '1' || raw === 'true';
}

/**
 * 端点是不是本机：localhost / 127.0.0.1 / ::1 / *.localhost。
 * 留空视为"不算外发"；解析不了按外部处理（保守，界面会提示）。
 */
export function isLocalEndpoint(baseUrl: string): boolean {
  const b = normalizeBaseUrl(baseUrl);
  if (b === '') return true;
  try {
    const host = new URL(b).hostname.toLowerCase();
    return (
      host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

/** 端点是否已配置（留空 = 未启用） */
export function isAiConfigured(cfg: Pick<AiConfig, 'baseUrl'>): boolean {
  return normalizeBaseUrl(cfg.baseUrl) !== '';
}

/** 能不能真的发请求：端点与模型都要有；外部端点还必须有 Key（本地端点 Key 可空） */
export function isAiReady(cfg: Pick<AiConfig, 'baseUrl' | 'apiKey' | 'model'>): boolean {
  if (!isAiConfigured(cfg) || cfg.model.trim() === '') return false;
  return isLocalEndpoint(cfg.baseUrl) || cfg.apiKey.trim() !== '';
}

export async function loadAiConfig(db: Sql): Promise<AiConfig> {
  const [baseUrl, apiKey, model, operable, rounds, temperature, maxTokens] = await Promise.all([
    getSetting(db, AI_KEY.baseUrl),
    getSetting(db, AI_KEY.apiKey),
    getSetting(db, AI_KEY.model),
    getSetting(db, AI_KEY.operable),
    getSetting(db, AI_KEY.maxToolRounds),
    getSetting(db, AI_KEY.temperature),
    getSetting(db, AI_KEY.maxTokens),
  ]);
  return {
    baseUrl: normalizeBaseUrl(baseUrl),
    apiKey: apiKey ?? '',
    model: (model ?? '').trim(),
    operable: parseOperable(operable),
    maxToolRounds: parseMaxToolRounds(rounds),
    temperature: parseTemperature(temperature),
    maxTokens: parseMaxTokens(maxTokens),
  };
}

/** 整份写回（值先过校验/规范化，脏值不会落库） */
export async function saveAiConfig(db: Sql, cfg: AiConfig): Promise<void> {
  await Promise.all([
    setSetting(db, AI_KEY.baseUrl, normalizeBaseUrl(cfg.baseUrl)),
    setSetting(db, AI_KEY.apiKey, cfg.apiKey),
    setSetting(db, AI_KEY.model, cfg.model.trim()),
    setSetting(db, AI_KEY.operable, cfg.operable ? '1' : '0'),
    setSetting(db, AI_KEY.maxToolRounds, String(parseMaxToolRounds(cfg.maxToolRounds))),
    setSetting(db, AI_KEY.temperature, cfg.temperature == null ? '' : String(cfg.temperature)),
    setSetting(db, AI_KEY.maxTokens, cfg.maxTokens == null ? '' : String(cfg.maxTokens)),
  ]);
}
