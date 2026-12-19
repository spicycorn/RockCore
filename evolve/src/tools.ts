/** evolve 通用核心 —— 工具注册、权限判断、确认调度、审计（写/操作工具的"闸门"都在这里） */

import type {
  AuditEvent,
  ChatToolSpec,
  ConfirmRequest,
  EvolveAdapter,
  ToolDefinition,
  ToolProgress,
  ToolRisk,
} from "./types";

/** read 工具任何模式都能调；write/op 只有「可操作」打开才放行 */
export function isToolAllowed(risk: ToolRisk, operable: boolean): boolean {
  return risk === "read" || operable;
}

export function toChatToolSpecs(
  tools: readonly ToolDefinition[],
): ChatToolSpec[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.params,
    },
  }));
}

const MAX_PREVIEW = 200;
const MAX_RESULT = 8000;

export function truncate(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}…（已截断，共 ${text.length} 字）`;
}

export function stringify(value: unknown): string {
  try {
    const s = JSON.stringify(value);
    return s === undefined ? "null" : s;
  } catch {
    return String(value);
  }
}

export function makeArgsPreview(args: Record<string, unknown>): string {
  const s = stringify(args);
  return s === "{}" ? "（无参数）" : truncate(s, MAX_PREVIEW);
}

export function summarizeResult(result: unknown): string {
  return truncate(stringify(result), MAX_PREVIEW);
}

/** 给模型的 tool 消息内容（截断，防大结果挤爆上下文） */
export function toolContent(result: unknown): string {
  return truncate(stringify(result), MAX_RESULT);
}

export function impactText(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): string {
  if (typeof tool.impact === "function") return tool.impact(args);
  return tool.impact ?? "";
}

export interface DispatchResult {
  ok: boolean;
  denied: boolean;
  /** tool 消息内容（给模型） */
  content: string;
  error?: string;
}

/**
 * 执行一个工具调用：
 *  ① 权限：read 放行；write/op 需要 operable=true，否则直接拒绝（绝不调用 handler）；
 *  ② 确认：write/op 调 adapter.confirm(...)，用户取消 → 拒绝（不写库、不执行）；
 *  ③ 执行：handler 抛错 → 归类为失败（content 带错误信息），不让整轮对话炸掉；
 *  ④ 审计：无论成功、拒绝、取消、失败都记一条。
 */
export async function dispatchTool(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  adapter: EvolveAdapter,
  operable: boolean,
  hooks: { onProgress?: (p: ToolProgress) => void } = {},
): Promise<DispatchResult> {
  const started = Date.now();
  const argsPreview = makeArgsPreview(args);
  const emit = (phase: ToolProgress["phase"], summary?: string): void => {
    hooks.onProgress?.({
      tool: tool.name,
      title: tool.title,
      risk: tool.risk,
      phase,
      argsPreview,
      ...(summary !== undefined ? { summary } : {}),
    });
  };
  const audit = async (ok: boolean, error?: string): Promise<void> => {
    const event: AuditEvent = {
      at: new Date().toISOString(),
      tool: tool.name,
      title: tool.title,
      risk: tool.risk,
      argsPreview,
      ok,
      durationMs: Date.now() - started,
      ...(error !== undefined ? { error } : {}),
    };
    await adapter.audit(event);
  };

  emit("start");

  if (!isToolAllowed(tool.risk, operable)) {
    const error =
      "当前为只读模式（在设置里打开「可操作」后才能写数据或执行操作）";
    emit("denied", error);
    await audit(false, error);
    return { ok: false, denied: true, content: `已拒绝：${error}`, error };
  }

  if (tool.risk !== "read") {
    const req: ConfirmRequest = {
      tool: tool.name,
      title: tool.title,
      argsPreview,
      impact: impactText(tool, args),
      risk: tool.risk,
      highRisk: tool.highRisk === true,
    };
    let approved = false;
    try {
      approved = await adapter.confirm(req);
    } catch {
      approved = false; // 确认框本身出错：按取消处理（保守）
    }
    if (!approved) {
      const error = "用户取消了这次操作";
      emit("denied", error);
      await audit(false, error);
      return { ok: false, denied: true, content: `已取消：${error}`, error };
    }
  }

  try {
    const result = await tool.handler(args);
    emit("done", summarizeResult(result));
    await audit(true);
    return { ok: true, denied: false, content: toolContent(result) };
  } catch (ex) {
    const error = ex instanceof Error ? ex.message : String(ex);
    emit("error", error);
    await audit(false, error);
    return {
      ok: false,
      denied: false,
      content: `工具执行失败：${error}`,
      error,
    };
  }
}
