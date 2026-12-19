import { describe, expect, it, vi } from "vitest";
import {
  dispatchTool,
  isToolAllowed,
  makeArgsPreview,
  toChatToolSpecs,
} from "../tools";
import type {
  AuditEvent,
  ConfirmRequest,
  EvolveAdapter,
  EvolveConfig,
  ToolDefinition,
} from "../types";

function makeAdapter(over: Partial<EvolveAdapter> = {}): {
  adapter: EvolveAdapter;
  confirmed: ConfirmRequest[];
  audits: AuditEvent[];
} {
  const confirmed: ConfirmRequest[] = [];
  const audits: AuditEvent[] = [];
  const cfg: EvolveConfig = {
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "",
    model: "test-model",
    operable: false,
    maxToolRounds: 8,
    temperature: null,
    maxTokens: null,
  };
  const adapter: EvolveAdapter = {
    getConfig: () => cfg,
    getContext: () => ({ view: "import" }),
    tools: [],
    confirm: async (req) => {
      confirmed.push(req);
      return true;
    },
    storage: { get: async () => null, set: async () => undefined },
    audit: (e) => {
      audits.push(e);
    },
    ...over,
  };
  return { adapter, confirmed, audits };
}

function tool(over: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: "list_projects",
    title: "列出项目",
    description: "列出所有项目",
    params: { type: "object", properties: {} },
    risk: "read",
    handler: async () => ({ projects: [{ id: 1, name: "测试工程" }] }),
    ...over,
  };
}

describe("权限判断", () => {
  it("read 永远允许；write/op 只有 operable 打开才允许", () => {
    expect(isToolAllowed("read", false)).toBe(true);
    expect(isToolAllowed("read", true)).toBe(true);
    expect(isToolAllowed("write", false)).toBe(false);
    expect(isToolAllowed("write", true)).toBe(true);
    expect(isToolAllowed("op", false)).toBe(false);
    expect(isToolAllowed("op", true)).toBe(true);
  });
});

describe("dispatchTool", () => {
  it("read 工具：直接执行，不需要确认，审计记一条 ok", async () => {
    const { adapter, confirmed, audits } = makeAdapter();
    const progress: string[] = [];
    const res = await dispatchTool(tool(), {}, adapter, false, {
      onProgress: (p) => progress.push(p.phase),
    });
    expect(res.ok).toBe(true);
    expect(confirmed).toHaveLength(0);
    expect(res.content).toContain("测试工程");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ tool: "list_projects", ok: true });
    expect(progress).toEqual(["start", "done"]);
  });

  it("只读模式下 write 工具：被拒，handler 不调用，审计记一条失败", async () => {
    const { adapter, confirmed, audits } = makeAdapter();
    const handler = vi.fn(async () => ({ ok: true }));
    const res = await dispatchTool(
      tool({ risk: "write", handler }),
      {},
      adapter,
      false,
    );
    expect(res.ok).toBe(false);
    expect(res.denied).toBe(true);
    expect(res.content).toContain("已拒绝");
    expect(handler).not.toHaveBeenCalled();
    expect(confirmed).toHaveLength(0);
    expect(audits).toHaveLength(1);
    expect(audits[0].ok).toBe(false);
  });

  it("可操作模式下 write 工具：先确认，同意才执行", async () => {
    const { adapter, confirmed, audits } = makeAdapter();
    const handler = vi.fn(async () => ({ updated: 3 }));
    const res = await dispatchTool(
      tool({ risk: "write", handler }),
      { id: 7 },
      adapter,
      true,
    );
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({
      tool: "list_projects",
      risk: "write",
      highRisk: false,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect(audits[0].ok).toBe(true);
  });

  it('确认框返回 false：不执行，返回"已取消"，审计记失败', async () => {
    const { adapter, audits } = makeAdapter({ confirm: async () => false });
    const handler = vi.fn(async () => ({ ok: true }));
    const res = await dispatchTool(
      tool({ risk: "write", handler }),
      {},
      adapter,
      true,
    );
    expect(res.ok).toBe(false);
    expect(res.denied).toBe(true);
    expect(res.content).toContain("已取消");
    expect(handler).not.toHaveBeenCalled();
    expect(audits[0].ok).toBe(false);
  });

  it("确认框自己抛错：按取消处理（保守），不执行", async () => {
    const { adapter } = makeAdapter({
      confirm: async () => {
        throw new Error("对话框崩了");
      },
    });
    const handler = vi.fn(async () => ({ ok: true }));
    const res = await dispatchTool(
      tool({ risk: "op", handler }),
      {},
      adapter,
      true,
    );
    expect(res.ok).toBe(false);
    expect(res.denied).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  });

  it("高风险标记原样传给确认框；impact 可按参数算", async () => {
    const { adapter, confirmed } = makeAdapter();
    await dispatchTool(
      tool({
        risk: "write",
        highRisk: true,
        impact: (args) => `将删除 ${String(args.id)} 号钻孔`,
        handler: async () => ({ ok: true }),
      }),
      { id: 5 },
      adapter,
      true,
    );
    expect(confirmed[0].highRisk).toBe(true);
    expect(confirmed[0].impact).toBe("将删除 5 号钻孔");
  });

  it("handler 抛错：本轮不炸，返回失败内容，审计记失败", async () => {
    const { adapter, audits } = makeAdapter();
    const res = await dispatchTool(
      tool({
        handler: async () => {
          throw new Error("数据库只读");
        },
      }),
      {},
      adapter,
      false,
    );
    expect(res.ok).toBe(false);
    expect(res.content).toContain("数据库只读");
    expect(audits[0].ok).toBe(false);
    expect(audits[0].error).toContain("数据库只读");
  });
});

describe("工具定义与摘要", () => {
  it("toChatToolSpecs 映射成 function calling 的形状", () => {
    const specs = toChatToolSpecs([tool()]);
    expect(specs).toEqual([
      {
        type: "function",
        function: {
          name: "list_projects",
          description: "列出所有项目",
          parameters: { type: "object", properties: {} },
        },
      },
    ]);
  });

  it('makeArgsPreview：空参数写"无参数"，长参数截断', () => {
    expect(makeArgsPreview({})).toBe("（无参数）");
    const long = makeArgsPreview({ text: "x".repeat(500) });
    expect(long.length).toBeLessThan(300);
    expect(long).toContain("已截断");
  });
});
