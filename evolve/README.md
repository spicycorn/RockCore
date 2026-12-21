# evolve —— 可移植的自进化 / AI 助手核心（"有益寄生虫"）

> 权限口径（与宿主界面一致）：宿主侧 AI 与插件能做什么，只由「AI 工作台」抽屉的三档模式决定——**计划模式**只读（唯一放开的写动作是立即备份）；**操作软件**可改数据（本会话先成功备份才放行）；**修改软件**可改工作副本源码、跑门禁与热更，插件的启用 / 停用 / 删除也在此档。档位只由用户手动切换、不自动弹面板；核心里的「软件内确认 + 审计」一层在三档下原样保留、不降级。

> 这个文件夹是**通用核心**：不 import 宿主（RockCore）的任何代码、不碰宿主数据库。
> 别的软件要用时，把 `evolve/` 整个拷走，实现一个 `EvolveAdapter`，把面板挂上即可。
> 最小可读示例在 `examples/hello-adapter.ts`（一个假「待办软件」接入 evolve）；完整移植契约见下文。

## 当前内容（阶段 1 完成时）

| 文件                        | 作用                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `src/types.ts`              | 适配器契约（`EvolveAdapter`）、工具/确认/审计/消息/进度等类型                                        |
| `src/tools.ts`              | 工具注册表辅助：`isToolAllowed`、`toChatToolSpecs`、`dispatchTool`（权限→确认→执行→审计）            |
| `src/agent.ts`              | `createEvolve(adapter)`：OpenAI 兼容客户端（SSE 流式 / 工具调用循环 / 取消 / 错误归一 / 历史持久化） |
| `src/history.ts`            | 对话历史的解析、序列化、裁剪（裁口落在 user 消息上，不拆散 tool_calls 与结果）                       |
| `src/plugins.ts`            | 插件清单校验 + `PluginRuntime`（enable/disable/remove/runCommand；加载/停用/失败隔离）               |
| `src/guard.ts`              | 自进化守卫纯逻辑：受保护路径、sha256、基线比对、源码 diff、门禁编排、备份排序/裁剪                   |
| `src/index.ts`              | 出口（`export *`）                                                                                   |
| `examples/hello-adapter.ts` | 最小宿主适配器示例（7 件事分别怎么写、怎么调 `dispatchTool`）                                        |

## 宿主必须实现的 7 件事（`EvolveAdapter`）

1. `getConfig()` —— 端点（OpenAI 兼容 Base URL）、Key、模型名、`operable`（可操作开关）、`maxToolRounds`、温度、最大 token。
2. `getContext()` —— 结构化状态快照（当前界面/选中项/数据量…），每次请求前拼进 system prompt。
3. `tools` —— 宿主的工具清单：`{ name, title, description, params(JSON Schema), risk('read'|'write'|'op'), highRisk?, impact?, handler }`。
4. `confirm(req)` —— 软件内确认框（`ConfirmRequest`: 工具名/参数摘要/影响/风险/是否高风险），返回 true 才执行。
5. `storage` —— `get/set`（对话历史用，键 `evolve.history`）。
6. `audit(event)` —— 每次工具调用一条（时间/工具/参数摘要/结果/用时）。
7. 可选 `systemPrompt()` —— 宿主补充说明（软件说明 / 口径提示）。

## 用法（宿主侧）

```ts
import { createEvolve } from "../../evolve/src";
import type { EvolveAdapter } from "../../evolve/src";

const adapter: EvolveAdapter = {
  getConfig,
  getContext,
  tools,
  confirm,
  storage,
  audit,
};
const evolve = createEvolve(adapter);
const { text } = await evolve.send("当前项目有哪些孔？", {
  onDelta,
  onTool,
  signal,
});
```

## 约定（改代码前先读）

- **权限**：`risk=read` 任何模式可调；`write`/`op` 必须 `operable=true`，并且必须过 `confirm` 才会调用 `handler`。
  `operable=false` 时连 write/op 的工具定义都不发给模型。
- **确认**：`highRisk=true` 的工具由宿主保证"每次逐次确认、不可免"（核心只管把标记传过去）。
- **失败**：`handler` 抛错 → 工具结果里带错误信息，本轮对话继续；HTTP 非 2xx → `send` 抛错（带状态码与错误体前 500 字）。
- **取消**：`send(..., { signal })` 传 AbortSignal；取消/出错时**这一轮不写进历史**，用户输入由界面保留重试。
- **上限**：`maxToolRounds` 轮工具调用；最后一轮不发工具定义，逼模型文字收尾；若模型仍返回工具调用 → 记一条"已达到上限"，`complete=false`。
- **历史**：成功后追加并裁剪（最旧裁到 user 消息边界），写入 `storage`。
- **状态**：`send` 进行中再调会抛错（不并发跑两轮）。
- **安全**：本核心不执行 shell、不直接读写文件系统——一切副作用都必须经过宿主注册的工具（走权限+确认+审计）。

## 移植契约（阶段 6 补全）

### 1. 适配器语义与错误约定（`EvolveAdapter`）

| 成员              | 语义                                                                                                          | 错误/边界约定                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `getConfig()`     | 每次 `send` 前读一次：端点 / Key / 模型 / `operable` / `maxToolRounds` / 温度 / 最大 token                    | 抛错 → `send` 失败（这一轮不写历史）。未配置完整时界面自己禁用输入，不靠核心猜                                 |
| `getContext()`    | 结构化状态快照（当前界面 / 选中项 / 数据量…），每次请求拼进 system prompt                                     | 必须是 **纯 JSON 可序列化** 的小对象；别把大表塞进去                                                           |
| `tools`           | 宿主工具定义数组；`risk: 'read' \| 'write' \| 'op'`、`highRisk?`、`impact?(args)`、`handler(args)`            | `handler` 抛错 → 自动变成 `{ error }` 作为工具结果回给模型（本轮继续）；抛错不要带宿主私有对象（会被 JSON 化） |
| `confirm(req)`    | 执行 write/op 前的确认；`ConfirmRequest` = 工具名/中文标题/参数摘要/影响/风险/是否高风险                      | 返回 `false` = 拒绝（不执行、记"已拒绝"）；**界面没挂确认框时必须返回 false**（绝不默认放行）                  |
| `storage`         | 对话历史持久化（键默认 `evolve.history`；`createEvolve(adapter, { historyKey })` 可用别的键，如视觉识别实例） | `get` 返回 `null` 表示没有历史；`set` 失败 → 本轮失败                                                          |
| `audit(event)`    | 每次工具调用一条：时间/工具/参数摘要/风险/是否成功/耗时/错误                                                  | 审计失败不应阻断工具本身（宿主自行决定是否吞错）                                                               |
| `systemPrompt?()` | 可选：宿主说明 / 口径提示（拼在核心默认提示之后）                                                             | 别写业务数据（数据走 `getContext`）                                                                            |

**权限铁律**（由核心的 `dispatchTool` 统一执行，宿主不要另写一套）：
`risk=read` 任何模式可调；`write`/`op` 必须 `operable=true` 且 `confirm()` 返回 true 才调用 `handler`；
`highRisk=true` 每次逐次确认、不可免；`operable=false` 时连 write/op 的工具定义都不发给模型。
宿主想自定义"批量调用/插件调用"入口时，必须复用 `dispatchTool(tool, args, adapter, operable)`。

### 2. 最小宿主示例

见 `examples/hello-adapter.ts`：

- 6 个必填 + 1 个可选的写法；
- 三个工具（read / write / op+highRisk）怎么声明与 `impact` 怎么写；
- 怎么用 `createEvolve(adapter).send(...)` 拿到流式文字与工具进度；
- 宿主自己驱动某个工具时怎么调 `dispatchTool`（插件 `ctx.callTool` 与自进化白名单命令都走它）。

照抄骨架后，把 `getConfig` 换成从你的设置读、`tools` 换成你的业务操作、`confirm` 换成你的软件内对话框即可。

### 3. 受保护文件怎么声明（自进化守卫，可选接入）

宿主接入 `guard.ts` 时需要提供两样东西：

1. **基线**：随包发布的受保护文件哈希列表（RockCore 写在安装包 `evolve-runtime/meta.json` 的 `protectedHashes`，
   由 `app/scripts/prepare-evolve-runtime.mjs` 在打包前算出）；
2. **当前值**：工作副本里对应文件的 sha256（`sha256Hex(await readBytes(path))`）。

`runGuard({ current, baseline, run, allowProtectedChanges? })` 依次做：
受保护文件比对 → `tsc` → 黄金哈希（宿主自查判定数值没被改动）→ 构建；任一步失败即停，后续标"跳过"。
**受保护路径建议**：判定/计算核心目录、数值基线文件、`evolve/src/` 自身（否则改核心可绕开确认/审计）。

  但**别用整条目录前缀当边界**：核心目录里往往还混着不定义口径的文件（导入解析、导出、排版、几何），一条前缀会把它们一起挡住，
  于是"界面/流程的小修改"也得走解锁。RockCore 已改成「口径文件的精确清单 + 少数前缀」，其余文件放行但仍逐次确认；
  数值层面靠黄金哈希兜底——把"哪些入口会被哈希覆盖"写进文档，接手的宿主才知道哪些改动会被自动拦下。
AI 改受保护文件必须显式解锁（`allowProtectedChanges=true` 或工具参数 `allowProtected=true`），并在确认框写清原因。

### 4. 移植时的门禁清单（宿主自己定，但建议至少这些）

- 类型检查（对**工作副本**，排除测试文件）；
- 判定/数值黄金哈希（你的"口径不能动"看门狗）；
- 产物构建（证明改动能真的编出来）；
- 受保护文件哈希（证明没动受保护路径）。

四步全过才允许"应用"（替换生效目录 → 重新载入）；应用前先备份上一版（保留最近 N 份，可一键回滚）。
RockCore 的门禁实现：`app/src/lib/evolveRuntime.ts` 的 `guard()` + `evolve/deploy/restore`。

### 5. 插件权限模型（可选接入）

宿主实现 `PluginFs { listIds, read, write, remove }` 与 `callTool(name, args)`，用 `PluginRuntime`：
`list()` / `enable(id)`（= import + activate）/ `disable(id)`（deactivate）/ `remove(id)` / `runCommand(pluginId, commandId)`。
插件只能拿到 `ctx` 的三件事：`callTool`（必须走宿主 `dispatchTool` 同一闸门）、`registerCommand`（≤20 条）、`log`。
**不给**文件系统 / shell / 网络。插件源码经 Blob URL dynamic import，CSP 要放开 `script-src 'self' blob:`。

### 6. 安全边界（核心承诺 / 宿主必须守住）

- 核心不执行 shell、不直接读写文件、不发网络请求（除了 `fetchImpl` 调的模型端点）；
- 一切副作用 = 宿主注册的工具 → 必经 operable + confirm + audit；
- 高风险工具永远逐次确认、不提供"本会话免确认"；
- 自进化只改"工作副本"，应用前过四步门禁、应用时先备份、可回滚；
- 模型输出只当数据，不解释 HTML/不加 `innerHTML`；工具返回要截断，避免提示词被大表撑爆；
- 受保护文件默认拦截，解锁必须显式且写在确认文案里。

### 7. 移植检查清单

1. 拷走 `evolve/`（`src/` 必需，`examples/` / `README` 可留作参考）；
2. 实现 `EvolveAdapter` 的 6+1 项（照着 `examples/hello-adapter.ts`）；
3. 写你宿主的工具（read / write / op，`highRisk` 标对）；
4. 挂一个界面面板：消息区 + 输入区 + 「可操作」开关 + 确认框（核心不提供 UI）；
5. 想接插件 → 实现 `PluginFs` + `callTool`（用 `dispatchTool`）→ 挂插件面板；
6. 想接自进化 → 备好运行时目录（源码工作副本 + 构建工具链）+ 受保护基线 + 四步门禁 → 挂自进化面板；
7. 跑通你的门禁后，再让 AI 用 `write`/`op` 工具改你的软件。

## 测试

## 插件（阶段 4）

- 清单 `plugin.json`：`{ id（小写字母/数字/_/-，1–40）, name, version（x.y.z）, description?, permissions?, main?（默认 main.js） }`；
  校验用 `validatePluginManifest`。
- 入口 `main.js`（ESM）：`export function activate(ctx) {...}` 必填，`export function deactivate() {}` 可选。
  `ctx` 只提供三件事：`callTool(name, args)`（走宿主工具闸门：可操作开关 → 确认 → 审计）、
  `registerCommand({ id, title, run })`（面板上的按钮，最多 20 条）、`log(message)`。
  没有文件系统 / shell / 网络后门——插件能做的只有「调工具 + 注册命令 + 写日志」。
- 运行时 `PluginRuntime(deps)`：`list()` / `enable(id)` / `disable(id)` / `remove(id)` / `runCommand(pluginId, commandId)`；
  存储由宿主通过 `PluginFs { listIds, read, write, remove }` 提供（本核心不碰文件系统）。
  `enable` 先 `disable` 再加载 = 热重载；坏插件（manifest / 加载 / activate 抛错）只标记该插件 failed，不影响本体。
- 加载方式：源码 → Blob URL → dynamic import，因此宿主 CSP 需要 `script-src 'self' blob:`（RockCore 已放开）。
- RockCore 的实现：插件存在本机 settings 表（`evolve.plugins.index` 索引 + 每插件 `evolve.plugin.<id>.plugin.json` / `.main.js`），
  AI 工作台抽屉里的「插件」面板可启停删除；AI 用 `write_plugin` 工具写插件（不自动启用）。

用例在 `src/__tests__/`（`agent.test.ts`、`tools.test.ts`），跑 `app` 的 vitest（`npx vitest run`），
`app/vite.config.ts` 的 `test.include` 已包含 `../evolve/src/**/*.test.ts`。
