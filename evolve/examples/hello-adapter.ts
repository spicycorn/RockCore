/**
 * evolve 最小宿主示例（阶段 6）。
 *
 * 场景：一个「待办清单」小软件想接入 evolve（AI 助手 + 工具 + 插件 + 自进化守卫）。
 * 这个文件只依赖 evolve 的类型（不 import 任何宿主/框架代码），把「宿主必须实现的东西」压到最少：
 *   - 6 个必填函数：getConfig / getContext / tools / confirm / storage / audit
 *   - 1 个可选：systemPrompt
 * 真正的 RockCore 适配器在 app/src/lib/evolveAdapter.ts，那里还接了图片输入、写工具、插件、
 * 自进化运行时等；这里只演示最小可用契约，方便移植时照抄骨架。
 *
 * 移植步骤见 ../README.md 的「移植契约」章节。
 */

import {
  createEvolve,
  dispatchTool,
  type AuditEvent,
  type ConfirmRequest,
  type EvolveAdapter,
  type EvolveConfig,
  type EvolveStorage,
  type EvolveContext,
  type ToolDefinition,
} from "../src/index";

// ── 宿主的"软件状态"（这里用内存假数据示意；真实宿主换成自己的 store / DB）──────────────
interface Todo {
  id: number;
  title: string;
  done: boolean;
}
const state: { todos: Todo[]; nextId: number } = {
  todos: [{ id: 1, title: "写周报", done: false }],
  nextId: 2,
};

/** 宿主的确认框（软件内 AppDialog / 命令面板；绝不用系统弹窗——可被拒绝、可被审阅） */
async function hostConfirm(req: ConfirmRequest): Promise<boolean> {
  // 真实宿主：弹一个确认框，标题 req.title，正文 req.argsPreview + req.impact，danger=req.highRisk；
  // 用户点确认才返回 true。这里演示用 window.confirm 兜底（仅示意，RockCore 用软件内 AppDialog）。
  return Promise.resolve(
    window.confirm(
      `[${req.tool}] ${req.title}\n${req.argsPreview}\n${req.impact}`,
    ),
  );
}

// ── 宿主的工具清单：read 随时可调；write/op 要 operable 且过 confirm；不可撤销的标 highRisk ──
const tools: ToolDefinition[] = [
  {
    name: "list_todos",
    title: "列出待办",
    description: "返回全部待办事项（只读）",
    params: { type: "object", properties: {} },
    risk: "read",
    handler: async () => state.todos,
  },
  {
    name: "add_todo",
    title: "新增待办",
    description: "新增一条待办（写操作，会先确认）",
    params: {
      type: "object",
      properties: { title: { type: "string", description: "待办标题" } },
      required: ["title"],
    },
    risk: "write",
    impact: (args) =>
      `将新增待办：${typeof args.title === "string" ? args.title : ""}`,
    handler: async (args) => {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (title === "") return { error: "title 不能为空" };
      const todo: Todo = { id: state.nextId, title, done: false };
      state.nextId += 1;
      state.todos.push(todo);
      return { ok: true, todo };
    },
  },
  {
    name: "clear_todos",
    title: "清空全部待办",
    description: "清空全部待办（不可撤销，每次逐次确认）",
    params: { type: "object", properties: {} },
    risk: "op",
    highRisk: true,
    impact: () => `将删除全部 ${state.todos.length} 条待办（不可恢复）`,
    handler: async () => {
      const removed = state.todos.length;
      state.todos.length = 0;
      return { ok: true, removed };
    },
  },
];

// ── 宿主的持久化：对话历史（键 evolve.history，核心自己管键名与裁剪）；插件 / 自进化状态另存 ──
const store = new Map<string, string>();
const storage: EvolveStorage = {
  get: async (key) => store.get(key) ?? null,
  set: async (key, value) => {
    store.set(key, value);
  },
};

// ── 审计：每次工具调用一条（核心在 dispatchTool 里调它；宿主负责落盘/落库）──────────────
const auditLog: AuditEvent[] = [];

// ── 拼出适配器：6 个必填 + 1 个可选 ────────────────────────────────────────────────
const adapter: EvolveAdapter = {
  // ① 端点 / 模型 / 开关 / 上限（真实宿主从设置读；不要写死 Key）
  getConfig: (): Promise<EvolveConfig> =>
    Promise.resolve({
      baseUrl: "http://127.0.0.1:11434/v1", // 本机 Ollama（数据不外发）；云端换 https://api.deepseek.com/v1
      apiKey: "", // 本地端点可为空；云端必填
      model: "qwen2.5:7b",
      operable: false, // 默认只读；改成 true 才允许 write/op 工具
      maxToolRounds: 8,
      temperature: 0.2,
      maxTokens: 2048,
    }),
  // ② 状态快照（核心拼进 system prompt；保持简短、结构化）
  getContext: (): EvolveContext => ({
    app: "todo-demo",
    summary: `待办 ${state.todos.length} 条，已完成 ${state.todos.filter((t) => t.done).length} 条`,
    details: { todos: state.todos },
  }),
  // ③ 工具清单（见上）
  tools,
  // ④ 确认框：write/op 执行前调用；返回 true 才执行。highRisk 每次都要问，不能做"本会话免确认"
  confirm: hostConfirm,
  // ⑤ 历史存储
  storage,
  // ⑥ 审计
  audit: async (event) => {
    auditLog.push(event);
  },
  // ⑦ 可选：宿主补充说明 / 口径
  systemPrompt: () =>
    "宿主是 todo-demo 待办软件；回答要简短，只依据工具返回的数据。",
};

// ── 使用 ────────────────────────────────────────────────────────────────────────
export async function askAssistant(question: string): Promise<string> {
  const evolve = createEvolve(adapter, {
    // 测试注入 fetch 时可加 fetchImpl；视觉识别等专用实例可加 historyKey 避免混用同一份历史
  });
  let streamed = "";
  const { text } = await evolve.send(question, {
    onDelta: (d) => {
      streamed += d; // 流式文字（界面里就是打字机效果；这里先攒起来）
    },
    onTool: (p) =>
      console.log(
        `[tool] ${p.tool} ${p.phase}${p.summary !== undefined ? ` ${p.summary}` : ""}`,
      ),
  });
  return text !== "" ? text : streamed;
}

/**
 * 如果宿主想自己驱动单个工具（例如插件里 ctx.callTool 的实现，或自进化守卫里的白名单命令），
 * 用核心的 dispatchTool —— 权限（operable）→ 确认 → 执行 → 审计 全在这一处，别自己另写一套：
 */
export async function callToolDirectly(
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; content: string } | null> {
  const tool = adapter.tools.find((t) => t.name === name);
  if (tool == null) return null;
  const cfg = await adapter.getConfig();
  const result = await dispatchTool(tool, args, adapter, cfg.operable);
  return { ok: result.ok, content: result.content };
}
