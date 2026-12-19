import { describe, expect, it, vi } from "vitest";
import { EvolveAbortError, createEvolve } from "../agent";
import type {
  AuditEvent,
  ChatMessage,
  ConfirmRequest,
  EvolveAdapter,
  EvolveConfig,
  ToolDefinition,
  ToolProgress,
} from "../types";

interface FakeResp {
  status?: number;
  sse?: unknown[];
  json?: unknown;
  textBody?: string;
}

/** 按顺序回放响应；记录每次请求的 body 供断言 */
function fakeFetch(responses: FakeResp[]): {
  fn: typeof fetch;
  calls: Array<{ url: string; body: unknown; auth: string | null }>;
} {
  let i = 0;
  const calls: Array<{ url: string; body: unknown; auth: string | null }> = [];
  const fn = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url: String(input),
      body:
        init?.body != null ? (JSON.parse(String(init.body)) as unknown) : null,
      auth: headers.Authorization ?? null,
    });
    const r = responses[Math.min(i, responses.length - 1)];
    i++;
    const status = r.status ?? 200;
    if (status >= 400) return new Response(r.textBody ?? "boom", { status });
    if (r.json !== undefined) {
      return new Response(JSON.stringify(r.json), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    const sse =
      (r.sse ?? []).map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") +
      "data: [DONE]\n\n";
    return new Response(sse, {
      status,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
  return { fn, calls };
}

const textChunk = (content: string): unknown => ({
  choices: [{ delta: { content }, index: 0, finish_reason: null }],
});

const toolCallChunk = (
  id: string,
  name: string,
  args: string,
  index = 0,
): unknown => ({
  choices: [
    {
      delta: {
        tool_calls: [
          { index, id, type: "function", function: { name, arguments: args } },
        ],
      },
      index: 0,
      finish_reason: null,
    },
  ],
});

interface Harness {
  adapter: EvolveAdapter;
  confirmed: ConfirmRequest[];
  audits: AuditEvent[];
  store: Map<string, string>;
  tools: ToolDefinition[];
  handler: ReturnType<typeof vi.fn>;
}

function makeHarness(
  cfg: Partial<EvolveConfig> = {},
  withWriteTool = true,
): Harness {
  const store = new Map<string, string>();
  const confirmed: ConfirmRequest[] = [];
  const audits: AuditEvent[] = [];
  const handler = vi.fn(async (_args: Record<string, unknown>) => ({
    projects: [{ id: 1, name: "演示工程" }],
  }));
  const tools: ToolDefinition[] = [
    {
      name: "list_projects",
      title: "列出项目",
      description: "列出所有项目",
      params: { type: "object", properties: {} },
      risk: "read",
      handler,
    },
  ];
  if (withWriteTool) {
    tools.push({
      name: "update_segment",
      title: "改分段",
      description: "修改一条分段",
      params: { type: "object", properties: {} },
      risk: "write",
      handler: async () => ({ updated: 1 }),
    });
  }
  const adapter: EvolveAdapter = {
    getConfig: () => ({
      baseUrl: "https://example.test/v1",
      apiKey: "sk-test",
      model: "test-model",
      operable: false,
      maxToolRounds: 4,
      temperature: null,
      maxTokens: null,
      ...cfg,
    }),
    getContext: () => ({ view: "import" }),
    tools,
    confirm: async (req) => {
      confirmed.push(req);
      return true;
    },
    storage: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => {
        store.set(k, v);
      },
    },
    audit: (e) => {
      audits.push(e);
    },
  };
  return { adapter, confirmed, audits, store, tools, handler };
}

describe("createEvolve：对话与流式", () => {
  it("纯文字回复：流式拼接、历史落库、请求带 Bearer 与 stream", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ sse: [textChunk("你好"), textChunk("，世界")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    const deltas: string[] = [];
    const res = await evolve.send("打个招呼", {
      onDelta: (d) => deltas.push(d),
    });

    expect(res.text).toBe("你好，世界");
    expect(res.complete).toBe(true);
    expect(deltas).toEqual(["你好", "，世界"]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe("https://example.test/v1/chat/completions");
    expect(f.calls[0].auth).toBe("Bearer sk-test");
    const sent = f.calls[0].body as {
      stream: boolean;
      messages: ChatMessage[];
      model: string;
    };
    expect(sent.stream).toBe(true);
    expect(sent.model).toBe("test-model");
    expect(sent.messages[0].role).toBe("system");
    expect(sent.messages[sent.messages.length - 1]).toMatchObject({
      role: "user",
      content: "打个招呼",
    });

    const saved = JSON.parse(
      h.store.get("evolve.history") ?? "[]",
    ) as ChatMessage[];
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ role: "user", content: "打个招呼" });
    expect(saved[1]).toMatchObject({
      role: "assistant",
      content: "你好，世界",
    });
    expect(evolve.getHistory()).toHaveLength(2);
  });

  it("只读模式下请求里没有 write 工具定义，只发 read 工具的", async () => {
    const h = makeHarness({ operable: false });
    const f = fakeFetch([{ sse: [textChunk("好")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("看看");
    const body = f.calls[0].body as {
      tools?: Array<{ function: { name: string } }>;
    };
    expect(body.tools?.map((t) => t.function.name)).toEqual(["list_projects"]);
  });

  it("可操作模式下把全部工具定义发给模型", async () => {
    const h = makeHarness({ operable: true });
    const f = fakeFetch([{ sse: [textChunk("好")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("看看");
    const body = f.calls[0].body as {
      tools?: Array<{ function: { name: string } }>;
    };
    expect(body.tools?.map((t) => t.function.name)).toEqual([
      "list_projects",
      "update_segment",
    ]);
  });
});

describe("createEvolve：工具调用循环", () => {
  it("模型调只读工具：执行 → 结果回给模型 → 再出一句最终回答", async () => {
    const h = makeHarness();
    const f = fakeFetch([
      { sse: [toolCallChunk("call_1", "list_projects", "{}")] },
      { sse: [textChunk("你有 1 个项目：演示工程。")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    const progresses: ToolProgress[] = [];
    const res = await evolve.send("有哪些项目？", {
      onTool: (p) => progresses.push(p),
    });

    expect(res.text).toContain("演示工程");
    expect(h.handler).toHaveBeenCalledTimes(1);
    expect(f.calls).toHaveLength(2);
    const second = f.calls[1].body as { messages: ChatMessage[] };
    const toolMsg = second.messages.find((m) => m.role === "tool");
    expect(toolMsg?.tool_call_id).toBe("call_1");
    expect(toolMsg?.content).toContain("演示工程");

    const saved = JSON.parse(
      h.store.get("evolve.history") ?? "[]",
    ) as ChatMessage[];
    expect(saved.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(saved[1].tool_calls?.[0].function.name).toBe("list_projects");
    expect(progresses.map((p) => p.phase)).toEqual(["start", "done"]);
    expect(h.audits).toHaveLength(1);
  });

  it("只读模式下模型硬调 write 工具：拒绝、不执行、不弹确认", async () => {
    const h = makeHarness({ operable: false });
    const f = fakeFetch([
      { sse: [toolCallChunk("call_1", "update_segment", '{"id":1}')] },
      { sse: [textChunk("这个操作需要打开可操作开关。")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    const res = await evolve.send("帮我改一下分段");

    expect(res.text).toContain("可操作");
    expect(h.confirmed).toHaveLength(0);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0].ok).toBe(false);
    expect(h.audits[0].tool).toBe("update_segment");
    const second = f.calls[1].body as { messages: ChatMessage[] };
    expect(second.messages.find((m) => m.role === "tool")?.content).toContain(
      "已拒绝",
    );
  });

  it("可操作模式下 write 工具：先确认，确认通过才执行", async () => {
    const h = makeHarness({ operable: true });
    const f = fakeFetch([
      {
        sse: [toolCallChunk("call_1", "update_segment", '{"id":1,"level":2}')],
      },
      { sse: [textChunk("已经改好了。")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("把 1 号分段改一下");
    expect(h.confirmed).toHaveLength(1);
    expect(h.confirmed[0]).toMatchObject({
      tool: "update_segment",
      risk: "write",
    });
    expect(h.audits[0].ok).toBe(true);
  });

  it("参数不是合法 JSON / 工具不存在：给模型错误结果，本轮不炸", async () => {
    const h = makeHarness();
    const f = fakeFetch([
      {
        sse: [
          toolCallChunk("call_1", "list_projects", "{oops", 0),
          toolCallChunk("call_2", "no_such_tool", "{}", 1),
        ],
      },
      { sse: [textChunk("好的")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("试试");
    const second = f.calls[1].body as { messages: ChatMessage[] };
    const toolMsgs = second.messages.filter((m) => m.role === "tool");
    expect(toolMsgs.map((m) => m.tool_call_id)).toEqual(["call_1", "call_2"]);
    expect(toolMsgs[0].content).toContain("调用失败");
    expect(toolMsgs[1].content).toContain("没有这个工具");
    expect(h.handler).not.toHaveBeenCalled();
  });

  it("撞到单轮工具调用上限：最后一轮不再发工具定义，返回 complete=false", async () => {
    const h = makeHarness({ operable: false, maxToolRounds: 1 });
    const f = fakeFetch([
      { sse: [toolCallChunk("call_1", "list_projects", "{}")] },
      { sse: [toolCallChunk("call_2", "list_projects", "{}")] }, // 模型无视没给工具也要调
      { sse: [textChunk("收尾")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    const res = await evolve.send("一直查");
    expect(res.complete).toBe(false);
    expect(f.calls).toHaveLength(2);
    const second = f.calls[1].body as { tools?: unknown[] };
    expect(second.tools).toBeUndefined();
    // 只有第一轮真正执行了工具；上限轮里模型的调用不进 handler
    expect(h.handler).toHaveBeenCalledTimes(1);
  });
});

describe("createEvolve：错误、取消与历史", () => {
  it("HTTP 500：send 抛出带状态码的错误，这一轮不写历史", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ status: 500, textBody: "server boom" }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await expect(evolve.send("你好")).rejects.toThrow(/500/);
    expect(h.store.has("evolve.history")).toBe(false);
    expect(evolve.getHistory()).toHaveLength(0);
  });

  it("没配端点/模型：直接抛可读错误（不发请求）", async () => {
    const h = makeHarness({ baseUrl: "", model: "" });
    const f = fakeFetch([{ sse: [textChunk("x")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await expect(evolve.send("你好")).rejects.toThrow(/配置 AI 端点/);
    expect(f.calls).toHaveLength(0);
  });

  it("signal 已取消：抛 AbortError，历史不变", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ sse: [textChunk("x")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      evolve.send("你好", { signal: ctl.signal }),
    ).rejects.toBeInstanceOf(EvolveAbortError);
    expect(f.calls).toHaveLength(0);
    expect(evolve.getHistory()).toHaveLength(0);
  });

  it("第二轮继续：历史带入上次的对话", async () => {
    const h = makeHarness();
    const f = fakeFetch([
      { sse: [textChunk("第一次")] },
      { sse: [textChunk("第二次")] },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("第一句");
    await evolve.send("第二句");
    const second = f.calls[1].body as { messages: ChatMessage[] };
    expect(
      second.messages.filter((m) => m.role === "user").map((m) => m.content),
    ).toEqual(["第一句", "第二句"]);
  });

  it("reset：清空历史并落库", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ sse: [textChunk("好")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("你好");
    await evolve.reset();
    expect(evolve.getHistory()).toHaveLength(0);
    expect(h.store.get("evolve.history")).toBe("[]");
  });

  it("historyKey 选项：历史写到指定键，不动默认键（视觉识别用独立历史）", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ sse: [textChunk("好")] }]);
    const evolve = createEvolve(h.adapter, {
      fetchImpl: f.fn,
      historyKey: "evolve.vision.history",
    });
    await evolve.send("识别");
    expect(h.store.has("evolve.vision.history")).toBe(true);
    expect(h.store.has("evolve.history")).toBe(false);
  });

  it("带图片被端点拒绝：错误里附带「不支持图片输入」的提示", async () => {
    const h = makeHarness();
    const f = fakeFetch([
      { status: 400, textBody: "image input not supported" },
    ]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await expect(
      evolve.send("看看这张图", { images: ["data:image/png;base64,AAAA"] }),
    ).rejects.toThrow(/不支持图片输入/);
  });

  it("带 images 的发送：用户消息 content 是 text + image_url 数组", async () => {
    const h = makeHarness();
    const f = fakeFetch([{ sse: [textChunk("好")] }]);
    const evolve = createEvolve(h.adapter, { fetchImpl: f.fn });
    await evolve.send("看图", { images: ["data:image/png;base64,AAAA"] });
    const sent = f.calls[0].body as { messages: ChatMessage[] };
    const user = sent.messages[sent.messages.length - 1];
    expect(Array.isArray(user.content)).toBe(true);
    const parts = user.content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(parts[0]).toMatchObject({ type: "text", text: "看图" });
    expect(parts[1]).toMatchObject({
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA" },
    });
  });
});
