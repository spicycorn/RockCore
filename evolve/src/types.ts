/**
 * evolve 通用核心 —— 类型与适配器契约。
 *
 * 铁律：这一层不许 import 宿主（RockCore）的任何代码。它要能整个文件夹搬去别的软件。
 * 宿主能提供什么、核心能做什么，全在 EvolveAdapter 里写死约定。
 */

/** 工具风险等级：read = 只读；write = 写数据；op = 执行软件功能 */
export type ToolRisk = "read" | "write" | "op";

/** 工具参数用的 JSON Schema（只用到 OpenAI function calling 认的这几个字段） */
export interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: readonly unknown[];
  additionalProperties?: boolean;
}

export interface ToolDefinition {
  /** 唯一名，snake_case */
  name: string;
  /** 中文短名（确认框 / 工具卡片显示） */
  title: string;
  /** 给模型看的说明 */
  description: string;
  params: JsonSchema;
  risk: ToolRisk;
  /** true = 高风险（删项目/删孔/覆盖导入…）：每次逐次确认，不可免 */
  highRisk?: boolean;
  /** 确认框里的「将影响什么」；可写死，也可按参数算 */
  impact?: string | ((args: Record<string, unknown>) => string);
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

/** 写/操作工具在执行前问宿主（软件内确认框）；返回 false = 用户取消 */
export interface ConfirmRequest {
  tool: string;
  title: string;
  argsPreview: string;
  impact: string;
  risk: ToolRisk;
  highRisk: boolean;
}

/** 审计记录（宿主决定落哪儿；本核心只产生事件） */
export interface AuditEvent {
  at: string;
  tool: string;
  title: string;
  risk: ToolRisk;
  argsPreview: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

export interface EvolveConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 可操作开关：false = 只读（默认）；true = 可写数据 / 可操作 */
  operable: boolean;
  maxToolRounds: number;
  temperature: number | null;
  maxTokens: number | null;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ChatRole = "system" | "user" | "assistant" | "tool";

/** OpenAI 兼容的消息形状（只保留本项目用到的字段） */
export interface ChatMessage {
  role: ChatRole;
  content?: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ChatToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchema };
}

/** 工具执行进度（给界面的工具卡片） */
export interface ToolProgress {
  tool: string;
  title: string;
  risk: ToolRisk;
  phase: "start" | "done" | "error" | "denied";
  argsPreview?: string;
  summary?: string;
}

export interface EvolveStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** 宿主（任何接入 evolve 的软件）要实现的 7 件事 */
export interface EvolveAdapter {
  getConfig(): Promise<EvolveConfig> | EvolveConfig;
  /** 结构化状态快照：当前界面/选中项/数据量…（每次请求前拼进 system prompt） */
  getContext(): Promise<unknown> | unknown;
  /** 宿主把自己的能力登记成工具 */
  tools: ToolDefinition[];
  /** 写/操作工具的软件内确认框（AppDialog；关闭/超时都按取消） */
  confirm(req: ConfirmRequest): Promise<boolean>;
  /** 对话历史等本地存储（宿主可接 settings / 文件） */
  storage: EvolveStorage;
  /** 审计：每次工具调用一条 */
  audit(event: AuditEvent): Promise<void> | void;
  /** 可选：给模型的宿主侧补充说明（软件说明 / 口径提示），拼进 system prompt */
  systemPrompt?: () => string | Promise<string>;
}

export interface SendOptions {
  signal?: AbortSignal;
  /** 图片（data URL）；会作为 image_url 内容块随用户消息发出 */
  images?: string[];
  onDelta?: (delta: string) => void;
  onTool?: (progress: ToolProgress) => void;
}

export interface ChatResult {
  /** 本轮模型流式输出的全部文字（含工具调用轮里的说明文字） */
  text: string;
  /** false = 撞了单轮工具调用上限被迫收尾（不是正常完成） */
  complete: boolean;
}

// ---------------------------------------------------------------------------
// 插件（阶段 4）：manifest / 宿主 API / 插件模块导出
// ---------------------------------------------------------------------------

export interface PluginManifest {
  /** 小写字母/数字/_/-，1–40 字符 */
  id: string;
  name: string;
  /** x.y.z */
  version: string;
  description?: string;
  /** 信息性权限声明（真正的闸门仍是宿主工具的 operable + 确认） */
  permissions?: string[];
  /** 入口文件名（插件目录/存储内的相对名，默认 main.js） */
  main?: string;
}

/** 插件注册的一条命令（面板里显示成按钮） */
export interface PluginCommandSpec {
  id: string;
  title: string;
  run: () => void | Promise<void>;
}

/** 插件 activate(ctx) 拿到的受控 API：只能调宿主工具（同一套权限/确认/审计）+ 注册命令 + 写日志 */
export interface PluginContext {
  manifest: PluginManifest;
  callTool(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<{ ok: boolean; content: string }>;
  registerCommand(cmd: PluginCommandSpec): void;
  log(message: string): void;
}

/** 插件入口模块（ESM）约定导出：activate 必填、deactivate 可选 */
export interface PluginModule {
  activate?(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
