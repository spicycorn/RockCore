/**
 * evolve 通用核心 —— OpenAI 兼容客户端 + 工具调用循环。
 *
 * 设计要点：
 *  - 全部请求都带 stream:true，按 SSE 拼 content 与 tool_calls（也兼容非流 JSON 响应）；
 *  - 工具循环有上限（maxToolRounds）：最后一轮不再发工具，逼模型用文字收尾；模型硬要调也当上限处理；
 *  - 工具权限/确认/审计都在 dispatchTool 里，模型自己说"能"不算；
 *  - 取消或出错时**不持久化这一轮**（避免留下半截 tool_calls 的非法历史），界面保留用户输入重试；
 *  - 成功后整轮追加进历史并裁剪，写入 adapter.storage（键 evolve.history）。
 */

import {
  HISTORY_KEY,
  parseHistory,
  serializeHistory,
  trimHistory,
} from "./history";
import { dispatchTool, toChatToolSpecs } from "./tools";
import type {
  ChatMessage,
  ChatResult,
  ChatToolSpec,
  ContentPart,
  EvolveAdapter,
  EvolveConfig,
  SendOptions,
  ToolCall,
  ToolProgress,
} from "./types";

const DEFAULT_SYSTEM_PROMPT = `你是嵌入在宿主软件里的 AI 助手。
工作方式：
- 只依据工具返回的事实回答，绝不编造数据；
- 需要读数据、看当前界面状态或操作软件时，调用提供的工具，不要靠猜；
- 写数据 / 执行操作的工具会先弹确认框，由宿主决定是否执行；你只需如实调用；
- 当前为只读模式时不要调用 write/op 类工具；
- 用中文简洁回答；信息不足或需要用户拍板时直接问。`;

export class EvolveAbortError extends Error {
  constructor() {
    super("已取消");
    this.name = "AbortError";
  }
}

export interface Evolve {
  getHistory(): ChatMessage[];
  reset(): Promise<void>;
  send(text: string, opts?: SendOptions): Promise<ChatResult>;
}

export interface CreateEvolveOptions {
  /** 测试注入；省略用全局 fetch */
  fetchImpl?: typeof fetch;
  /**
   * 对话历史存放键（默认 evolve.history）。
   * 视觉识别等专用实例可换一个键，避免和主对话的历史混在一起。
   */
  historyKey?: string;
}

function parseToolArgs(
  raw: string,
):
  | { args: Record<string, unknown>; error: null }
  | { args: null; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { args: {}, error: null };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { args: null, error: "参数必须是 JSON 对象" };
    }
    return { args: parsed as Record<string, unknown>, error: null };
  } catch (ex) {
    return {
      args: null,
      error: `参数不是合法 JSON：${ex instanceof Error ? ex.message : String(ex)}`,
    };
  }
}

function buildRequestBody(
  cfg: EvolveConfig,
  messages: ChatMessage[],
  toolSpecs: ChatToolSpec[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages,
    stream: true,
  };
  if (toolSpecs.length > 0) body.tools = toolSpecs;
  if (cfg.temperature != null) body.temperature = cfg.temperature;
  if (cfg.maxTokens != null) body.max_tokens = cfg.maxTokens;
  return body;
}

async function postChat(
  fetchImpl: typeof fetch,
  cfg: EvolveConfig,
  body: unknown,
  signal: AbortSignal | undefined,
  hasImages: boolean,
): Promise<Response> {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey.trim() !== "")
    headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  const resp = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    ...(signal != null ? { signal } : {}),
  });
  if (!resp.ok) {
    let detail = "";
    try {
      detail = (await resp.text()).slice(0, 500);
    } catch {
      /* 读不到错误体就不带 */
    }
    const visionHint =
      hasImages &&
      /image|vision|multimodal|unsupported|不支持|图片|视觉/i.test(detail)
        ? "\n（当前模型可能不支持图片输入：请在设置里换成支持视觉的模型）"
        : "";
    throw new Error(
      `AI 接口返回 ${resp.status}${detail !== "" ? `：${detail}` : ""}${visionHint}`,
    );
  }
  return resp;
}

interface RoundResult {
  text: string;
  toolCalls: ToolCall[];
}

/** 读一轮响应：SSE 流或（少数端点）非流 JSON */
async function readResponse(
  resp: Response,
  onDelta: (delta: string) => void,
): Promise<RoundResult> {
  const contentType = resp.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("text/event-stream")) {
    const raw = await resp.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("AI 接口返回的内容既不是事件流也不是 JSON");
    }
    const choices = (parsed as { choices?: unknown }).choices;
    const first =
      Array.isArray(choices) && choices.length > 0
        ? (choices[0] as {
            message?: { content?: string | null; tool_calls?: ToolCall[] };
          })
        : null;
    const text = first?.message?.content ?? "";
    if (text !== "") onDelta(text);
    const toolCalls = Array.isArray(first?.message?.tool_calls)
      ? first.message.tool_calls
      : [];
    return { text, toolCalls };
  }

  const body = resp.body;
  if (body == null) return { text: "", toolCalls: [] };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  const partials: Array<{ id: string; name: string; args: string }> = [];

  for (;;) {
    const { done, value } = await reader.read();
    if (value != null) buffer += decoder.decode(value, { stream: !done });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
      if (line === "" || line.startsWith(":")) continue;
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      let chunk: unknown;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      const choices = (chunk as { choices?: unknown }).choices;
      if (!Array.isArray(choices) || choices.length === 0) continue;
      const choice = choices[0] as {
        delta?: { content?: string | null; tool_calls?: unknown[] };
      };
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content !== "") {
        text += delta.content;
        onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls) {
          const tc = raw as {
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          };
          const idx = typeof tc.index === "number" ? tc.index : partials.length;
          const slot = partials[idx] ?? { id: "", name: "", args: "" };
          partials[idx] = slot;
          if (typeof tc.id === "string") slot.id = tc.id;
          if (tc.function?.name != null) slot.name += tc.function.name;
          if (tc.function?.arguments != null)
            slot.args += tc.function.arguments;
        }
      }
    }
    if (done) break;
  }

  const toolCalls: ToolCall[] = [];
  for (let i = 0; i < partials.length; i++) {
    const p = partials[i];
    if (p == null) continue;
    toolCalls.push({
      id: p.id !== "" ? p.id : `call_${i}`,
      type: "function",
      function: { name: p.name, arguments: p.args },
    });
  }
  return { text, toolCalls };
}

export function createEvolve(
  adapter: EvolveAdapter,
  options: CreateEvolveOptions = {},
): Evolve {
  const fetchImpl: typeof fetch | null =
    options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  const historyKey = options.historyKey ?? HISTORY_KEY;
  let messages: ChatMessage[] = [];
  let loaded = false;
  let sending = false;

  async function ensureLoaded(): Promise<void> {
    if (loaded) return;
    loaded = true;
    messages = parseHistory(await adapter.storage.get(historyKey));
  }

  async function persist(): Promise<void> {
    await adapter.storage.set(historyKey, serializeHistory(messages));
  }

  async function send(
    text: string,
    opts: SendOptions = {},
  ): Promise<ChatResult> {
    if (fetchImpl == null) throw new Error("当前环境没有可用的 fetch");
    if (sending) throw new Error("上一条消息还在处理中，请先等它结束或取消");
    sending = true;
    try {
      await ensureLoaded();
      const cfg = await adapter.getConfig();
      if (cfg.baseUrl.trim() === "")
        throw new Error("还没有配置 AI 端点：请到设置 → AI 助手 填写接口地址");
      if (cfg.model.trim() === "")
        throw new Error("还没有配置模型名：请到设置 → AI 助手 填写");

      const images = opts.images ?? [];
      const userContent: string | ContentPart[] =
        images.length > 0
          ? [
              { type: "text", text },
              ...images.map((url) => ({
                type: "image_url" as const,
                image_url: { url },
              })),
            ]
          : text;
      const turn: ChatMessage[] = [{ role: "user", content: userContent }];

      let systemPrompt = DEFAULT_SYSTEM_PROMPT;
      if (adapter.systemPrompt != null) {
        try {
          const extra = (await adapter.systemPrompt()).trim();
          if (extra !== "") systemPrompt += `\n\n${extra}`;
        } catch {
          /* 宿主补充说明失败不致命 */
        }
      }
      try {
        const ctx = await adapter.getContext();
        if (ctx != null)
          systemPrompt += `\n\n当前软件状态快照（JSON）：\n${JSON.stringify(ctx)}`;
      } catch {
        /* 快照失败不致命 */
      }

      const allTools = adapter.tools;
      const toolByName = new Map(allTools.map((t) => [t.name, t] as const));
      // 只读模式连 write/op 的工具定义都不给模型看（少一次"想调却被拒"的往返）
      const specs = toChatToolSpecs(
        cfg.operable ? allTools : allTools.filter((t) => t.risk === "read"),
      );
      const maxRounds = Math.max(1, Math.floor(cfg.maxToolRounds));

      let streamed = "";
      let hitLimit = false;
      const notify = (p: ToolProgress): void => {
        opts.onTool?.(p);
      };
      const isAborted = (): boolean => opts.signal?.aborted === true;

      for (let step = 0; step <= maxRounds; step++) {
        if (isAborted()) throw new EvolveAbortError();
        const allowTools = step < maxRounds ? specs : [];
        const requestMessages: ChatMessage[] = [
          { role: "system", content: systemPrompt },
          ...messages,
          ...turn,
        ];
        const resp = await postChat(
          fetchImpl,
          cfg,
          buildRequestBody(cfg, requestMessages, allowTools),
          opts.signal,
          images.length > 0,
        );
        const round = await readResponse(resp, (delta) => {
          streamed += delta;
          opts.onDelta?.(delta);
        });
        const textPart = round.text.trim() === "" ? null : round.text;

        if (round.toolCalls.length === 0) {
          turn.push({ role: "assistant", content: textPart ?? "" });
          break;
        }

        turn.push({
          role: "assistant",
          content: textPart,
          tool_calls: round.toolCalls,
        });
        if (step >= maxRounds) {
          hitLimit = true;
          for (const tc of round.toolCalls) {
            turn.push({
              role: "tool",
              tool_call_id: tc.id,
              content: "已达到单轮工具调用上限，未执行。",
            });
          }
          break;
        }

        for (const tc of round.toolCalls) {
          if (isAborted()) throw new EvolveAbortError();
          const parsed = parseToolArgs(tc.function.arguments);
          if (parsed.error != null) {
            notify({
              tool: tc.function.name,
              title: tc.function.name,
              risk: "read",
              phase: "error",
              summary: parsed.error,
            });
            turn.push({
              role: "tool",
              tool_call_id: tc.id,
              content: `调用失败：${parsed.error}`,
            });
            continue;
          }
          const def = toolByName.get(tc.function.name);
          if (def == null) {
            notify({
              tool: tc.function.name,
              title: tc.function.name,
              risk: "read",
              phase: "error",
              summary: `没有这个工具：${tc.function.name}`,
            });
            turn.push({
              role: "tool",
              tool_call_id: tc.id,
              content: `没有这个工具：${tc.function.name}`,
            });
            continue;
          }
          const res = await dispatchTool(
            def,
            parsed.args,
            adapter,
            cfg.operable,
            { onProgress: notify },
          );
          turn.push({
            role: "tool",
            tool_call_id: tc.id,
            content: res.content,
          });
        }
      }

      messages = trimHistory([...messages, ...turn]);
      await persist();
      return { text: streamed, complete: !hitLimit };
    } finally {
      sending = false;
    }
  }

  return {
    getHistory(): ChatMessage[] {
      return messages;
    },
    async reset(): Promise<void> {
      messages = [];
      loaded = true;
      await persist();
    },
    send,
  };
}
