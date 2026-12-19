/** evolve 通用核心 —— 对话历史的持久化与裁剪（键与格式只在这里定） */

import type { ChatMessage } from "./types";

export const HISTORY_KEY = "evolve.history";
export const HISTORY_MAX_MESSAGES = 80;

export function parseHistory(raw: string | null): ChatMessage[] {
  if (raw == null || raw.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ChatMessage =>
        typeof m === "object" &&
        m !== null &&
        typeof (m as { role?: unknown }).role === "string",
    );
  } catch {
    return [];
  }
}

export function serializeHistory(messages: ChatMessage[]): string {
  return JSON.stringify(messages);
}

/**
 * 裁掉最旧的消息。裁口必须落在 user 消息上——否则会把 assistant 的 tool_calls
 * 与对应的 tool 结果拆散，下一轮请求会被接口以 400 拒绝。
 */
export function trimHistory(
  messages: ChatMessage[],
  maxMessages = HISTORY_MAX_MESSAGES,
): ChatMessage[] {
  if (messages.length <= maxMessages) return messages;
  let start = messages.length - maxMessages;
  while (start < messages.length && messages[start].role !== "user") start++;
  // 极端情况（最近 max 条里根本没有 user 消息）：保守从尾部截，保证不超限
  return start >= messages.length
    ? messages.slice(messages.length - maxMessages)
    : messages.slice(start);
}
