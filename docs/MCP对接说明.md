# RockCore 对外 MCP 接口说明

RockCore 通过 **stdio 上的 MCP（Model Context Protocol）** 对外提供工程数据的查询与操作能力。**软件内不再内置 AI 工作台**：与 AI 有关的一切（模型、对话、上下文、确认交互）由外部 agent 承担，RockCore 只负责**数据、领域动作、权限判定与审计**。

> **一句话架构**：外部 agent 是"手和嘴"，RockCore 是"账本和闸机"。**授权判定只在这里（服务端）发生**，任何 agent 客户端的确认 UI 都只是额外保护，不能当作授权。

---

## 1. 启动方式

```
rockcore.exe mcp --stdio
```

- 随安装包自带，**零额外运行时**（与主程序同一个二进制、同一套 rusqlite）。
- 传输：**stdio**。stdout **只写 JSON-RPC 帧**（一行一帧），诊断与日志只写 stderr 与日志文件——第三方客户端若报协议解析失败，先确认没有人往 stdout 写日志。
- 帧格式：换行分隔的 JSON-RPC 2.0（无 `Content-Length` 头）。
- 生命周期：`initialize` →（客户端）`notifications/initialized` → `tools/list` → `tools/call`。`initialize` 响应含 `protocolVersion`（按客户端请求版本回退）、`capabilities.tools`、`serverInfo{name:"rockcore", version:"0.0.1"}`。
- 进程无状态：每次调用独立开库；**只读工具用 `SQLITE_OPEN_READ_ONLY` 打开**，不锁主程序。
- 未实现的方法返回 JSON-RPC error `-32601`；未知工具、参数不合 schema、库打不开一律返回 `tools/call` 的 `isError:true` 结果，**进程不 panic**。

## 2. 权限档（人配，agent 不可自改）

策略文件 `mcp-policy.json`，查找顺序：环境变量 `ROCKCORE_MCP_POLICY` 指向的路径 → 软件数据目录下的 `mcp-policy.json`。**文件不存在时按最保守的 `read` 档运行**。

> **软件数据目录自 2026-12-26 起统一为 `C:\software\RockCore`**（Rust `data::data_root()` 是唯一真源：
> 环境变量 `ROCKCORE_DATA_DIR` 可重定向——仅供测试；未设时固定用该根，创建失败才回落旧 AppData 位并在
> stderr 与界面路径展示里如实说明）。库、策略、审计 `mcp-audit.jsonl`、控制桥 `mcp-bridge.json`、
> 日志 `logs\`、快照 `code-snapshots\`、AI 备份 `mcp-backups\` 全在这个根下——不再散落多处。
> 给普通用户的一页纸说明书见 `docs/AI接入说明书.md`。

```json
{
  "mode": "read",
  "requireBackup": ["import_commit", "segment_update", "batch_apply", "recompute", "export_report"]
}
```

> 当前实现只读这两个字段：**每工具要求的最低档由服务端写死**（见下表「档」列），不能在策略里放宽——
> 这是有意的：配置能放宽权限就等于给 agent 留了提权面。想扩面只能改代码并过一遍门禁。
> 「按工具细粒度 allow/deny」是后续项，目前**未实现**，不要照着它配。

- 三档：`read`（默认，只读 + 备份）→ `data`（可改工程数据）→ `code`（可改工作副本源码，且仍走四步门禁）。
- **不提供任何 `mode_set` 之类的工具**：agent 只能 `mode_get` 读到当前档；改档的唯一途径是**人在软件「设置 → 对外接口（MCP）」里操作**（或直接编辑该 JSON）。
- 被拒时结果文案必须包含：**当前档名、缺什么前置、该由谁在哪里改成什么**。例：`当前权限档为 read，segment_update 需要 data 档；请由用户在 RockCore「设置 → 对外接口（MCP）」中调整，或编辑 mcp-policy.json。`
- **写类前置**：`requireBackup` 里的工具在**本进程未见成功备份记录**时一律拒绝，先调 `backup_now`。

## 3. 工具总表

| 工具 | 作用 | 关键入参 | 返回 | 常见错误码 | 需要档 | 需先备份 |
| --- | --- | --- | --- | --- | --- | --- |
| `capability_list` | 列工具与所需档（自描述） | — | `{tools:[{name,mode,requiresBackup}]}` | — | read | 否 |
| `mode_get` | 读当前权限档与策略文件路径 | — | `{mode,policyPath,requireBackup}` | — | read | 否 |
| `version_get` | 软件/模板/引擎版本 | — | `{app,template,engine}` | — | read | 否 |
| `project_list` | 项目列表 | `{limit?,offset?}` | `{items:[{id,name,holeCount,updatedAt}]}` | `E_DB_OPEN` | read | 否 |
| `project_get` | 单项目详情 | `{projectId}` | `{id,name,holes[],meta}` | `E_NOT_FOUND` | read | 否 |
| `borehole_list` | 钻孔列表 | `{projectId}` | `{items:[{id,name,depth,meters}]}` | `E_NOT_FOUND` | read | 否 |
| `segments_get` | 分段与岩性（分页） | `{holeId,limit?,offset?}` | `{items:[{depthTop,depthBottom,lithology,rqd,…}],total}` | `E_NOT_FOUND` | read | 否 |
| `stats_get` | 统计（RQD、岩性占比、分级汇总） | `{holeId?,projectId?}` | `{rqdAvg,lithologyPct,classPct,…}` | `E_PARAM` | read | 否 |
| `classification_table_get` | 判级表与口径版本 | — | `{tableVersion,rows[]}` | — | read | 否 |
| `template_get` | 内置导入模板结构（v14） | — | `{columns[],rules}` | — | read | 否 |
| `validate_import` | 导入校验**干跑**（不落库） | `{csvPath 或 rows[]}` | `{ok,blocking[],warnings[],rowIssues[]}` | `E_PARAM` | read | 否 |
| `db_health` | 库健康（表数、版本、体积、完整性） | — | `{sqliteVersion,tables,sizeBytes,integrity}` | `E_DB_OPEN` | read | 否 |
| `logs_read` | 读启动/运行日志尾部 | `{lines?}` | `{path,tail[]}` | `E_NOT_FOUND` | read | 否 |
| `backup_now` | 立即在线备份（VACUUM INTO） | `{dest?}` | `{path,bytes,verified}` | `E_BACKUP` | **任意档均放行** | 否 |
| `import_commit` | 提交导入（覆盖该孔旧数据） | `{holeId,csvPath 或 rows[]}` | `{imported,skipped}` | `E_VALIDATE` `E_MODE` `E_NO_BACKUP` | data | **是** |
| `segment_update` | 改一个分段 | `{segmentId,patch{…}}` | `{segment}` | `E_NOT_FOUND` `E_MODE` `E_NO_BACKUP` | data | **是** |
| `batch_apply` | 批量应用参数 | `{scope,patch}` | `{affected}` | `E_PARAM` `E_MODE` `E_NO_BACKUP` | data | **是** |
| `recompute` | 一键重算 | `{projectId 或 holeId}` | `{recomputed,elapsedMs}` | `E_MODE` `E_NO_BACKUP` | data | **是** |
| `export_report` | 导出成果表 Excel | `{projectId,destDir}` | `{path,bytes}` | `E_MODE` `E_NO_BACKUP` `E_IO` | data | **是** |
| `source_patch` | 改工作副本源码（`oldText` 须恰好出现一次） | `{path,oldText,newText}` | `{path,snapshotDir,stamp}` | `E_PATCH_MISS` `E_PATCH_AMBIGUOUS` `E_PROTECTED` `E_MODE` | code | 是 |
| `guard_run` | 跑四步门禁 | `{}` | `{protectedHash,tsc,goldenHash,build,pass}` | `E_GUARD` | code | 否 |
| `web_apply` | 应用前端热更（先备份再换入并触发重载） | `{keep?}` | `{applied,backupId,bytes,pruned}` | `E_GUARD_NOT_GREEN` `E_MODE` | code | **是** |
| `web_rollback` | 把前端退回某次备份 | `{backupId}` | `{restored,backupId}` | `E_CONTROL_FAILED`（含"这个备份不完整"） | code | 否 |

### 实现状态（2026-12-21 实测，以 `tools/list` 为准）

上面是**目标接口面**。当前构建实际暴露 **22 个工具**，实现程度分三级，**别照文档想象它有全部能力**：

| 状态 | 工具 | 说明 |
| --- | --- | --- |
| ✅ 已实现并端到端验证 | `capability_list`、`mode_get`、`version_get`、`db_health`、`logs_read`、`project_list`、`borehole_list`、`segments_get`、`stats_get`、`backup_now`、`segment_update` | 副本库上跑通：只读取到真实数值；`segment_update` 在 data 档且已备份时确实改到了 `rqd` |
| ⚠️ 已在 `tools/list` 里声明，但调用返回 `E_NOT_IMPLEMENTED` | `validate_import`、`classification_table_get`、`template_get`、`import_commit`、`batch_apply`、`recompute`、`export_report` | 保留声明是为了让客户端能看到接口形状与所需档；**下一步补实现**，调用不会有任何副作用 |

> 变更说明（本轮）：原先同样挂在"未实现"里的那几条，当时用的是软件内工作台的旧名
> （`workspace_patch`、`guard_run`、`evolution_apply`、`evolution_rollback`），现已从 Rust 的占位声明中删除，
> 改由**前端注册表以真实动作实现**，对外名分别是 `source_patch`、`guard_run`、`web_apply`、`web_rollback`（见第 6 章的"改软件"类工具）。
> 之所以要删而不是同名新增：`control.rs` 的 `merge_tools` 是直接 append 不去重，
> 两边同名会让 `tools/list` 出现两个同名工具，违反 MCP 规范。
| ❌ 表里写了但当前没有 | `project_get` | 未进 `tools/list`；需要时按同一形状补 |

- 表中的「档」列即服务端硬编码的最低要求，无法用配置放宽。
- **备份前置按会话计**：同一个 MCP 进程内先成功调用 `backup_now` 才算满足；重开进程需重新备份。
- 端到端取证方式见仓库内 `.build/tmp/mcp-e2e/`（临时目录、不入库）：用 `app/src/db/schema.ts` 的**真实 DDL** 造副本库，断言只读档写被 `E_MODE` 拒、缺备份被 `E_NO_BACKUP` 拒、不存在的列被 `E_PARAM` 拒、`mode_set` 不存在、审计 JSONL 落盘、官方 MCP inspector 可连。

**参数校验**：`tools/list` 会原样返回；未列出的字段被拒绝（`additionalProperties:false`），避免拼错参数静默生效。错误码在 `isError` 结果的 `text` 与 `structuredContent.code` 两处都给。

**保护清单**：`src/engine/{integrity,classify,classificationTable,f02Rules,config,enums,statsModel}.ts`、`scripts/perfBaseline.mjs` 与其哈希基线 `perfBaseline.hash.json`，在任何档下都需**显式解锁**才允许 `source_patch` / `source_write`，且若改动导致判定数值变化，`guard_run` 的黄金哈希一步会红、`web_apply` 不生效。

## 4. 各家 agent 的最小配置样例

**Claude Desktop**（`claude_desktop_config.json`）
```json
{ "mcpServers": { "rockcore": { "command": "C:\\Program Files\\RockCore\\rockcore.exe", "args": ["mcp", "--stdio"],
  "env": { "ROCKCORE_MCP_POLICY": "C:\\RockCoreConfig\\mcp-policy.json" } } } }
```

**opencode**（项目或全局 `opencode.json`；权限保持 ask 由宿主再兜一层）
```json
{ "mcp": { "servers": { "rockcore": { "type": "local",
  "command": ["C:\\Program Files\\RockCore\\rockcore.exe", "mcp", "--stdio"],
  "environment": { "ROCKCORE_MCP_POLICY": "C:\\RockCoreConfig\\mcp-policy.json" } } },
  "permissions": { "mcp": { "rockcore": "ask" } } } }
```

**goose**（扩展配置，`goose configure` 里选 Developer → 直接写 YAML）
```yaml
extensions:
  rockcore:
    cmd: 'C:\Program Files\RockCore\rockcore.exe'
    args: [mcp, --stdio]
    envvars:
      ROCKCORE_MCP_POLICY: C:\RockCoreConfig\mcp-policy.json
```

**DSH（DeepSeek Harness）**：在 MCP 配置里加一个 stdio server，`command` 同上、`args` 为 `["mcp","--stdio"]`；RockCore 不假设宿主有确认 UI，**所有写类限制由本文第 2 节决定**。

任何其它支持 MCP stdio 的客户端同理：**一条命令 + 一个环境变量**。

## 5. 安全边界（必读）

1. **服务端是唯一授权边界**：档别与备份前置在 RockCore 内判定；不要依赖 agent 客户端"会弹确认"。
2. **agent 不能自行提权**：无 `mode_set`；策略文件不在任何工具的可写范围内。
3. **写操作前先 `backup_now`**：`requireBackup` 里的工具没有成功备份记录就一律拒绝；备份用 `VACUUM INTO`，不锁主程序。
4. **判定口径不可被 AI 顺手改动**：受保护文件清单 + 四步门禁（受保护哈希 → tsc → 黄金哈希 → 构建）+ 回滚点。
5. **审计**：每次 `tools/call` 追加一行 JSONL（时间、工具、参数摘要、结果、是否 isError、耗时、档别）到软件日志目录；出问题按时间戳回溯。
6. 软件界面与 MCP 共用同一个 SQLite；MCP 只读工具用只读连接，但**写类工具会真实写库**——档别请按需最小授予。

---

## 6. 控制类工具（让 agent 直接操作正在运行的软件）

上面的只读/写类工具是 MCP 进程自己连 SQLite；**控制类工具不同**：它们把动作交给**正在运行的软件界面**执行，
走的是界面上同一个函数，因此你在软件里看到的重算、导入、拆分、导出，与 agent 触发的是完全同一条代码路径
（不会出现"界面导出的表和 agent 导出的表两种口径"）。

### 6.1 前提与机制

| 项 | 说明 |
| --- | --- |
| 必须开着软件 | 软件没运行时调用控制类工具返回 `E_APP_NOT_RUNNING`，并附人话说明；**不会挂死、不会假成功** |
| 通道 | 软件启动后在本机开一个 **只绑 127.0.0.1 的随机端口**回环服务；令牌与端口写在数据目录 `mcp-bridge.json` |
| 校验 | 每个连接的第一帧必须带对令牌，否则直接断开；不监听外部地址 |
| 超时 | 单次调用 120 秒未回，返回 `E_FRONTEND_TIMEOUT`（界面卡住时 agent 能拿到明确错误） |
| 工具清单 | 控制类清单**由前端注册表动态提供**（`tools/list` 会合并进来），不在 Rust 里抄名字，避免两边漂 |
| 授权 | `requiredMode` 与备份前置在 **MCP 服务端**判定，不信前端返回值；审计照常落 JSONL |

### 6.2 当前已注册（63 条，清单核定项全部收口）

刷新与状态：`ui_state`、`ui_navigate`、`project_refresh`、`borehole_refresh`、`segments_refresh`、
`run_stats_ensure`、`section_lines_refresh`；
项目与钻孔：`project_select`、`project_save`、`borehole_select`、`borehole_save`、
`borehole_create_from_template`、`borehole_apply_template_params`；
分段：`segment_split`、`segment_merge`、`segment_save_edits`、`recompute`、`recompute_impact`；
导入：`import_preview`、`import_commit`、`import_batch_commit`；
模板与体检输出：`template_download`（取内置导入模板写到指定路径）、
`import_issues_export`（把一个表的解析结果——孔号匹配、问题行、阻断项——导成 JSON，不写库）；
附件：`attachment_list`（只回元信息，不把二进制塞进对话）、`attachment_read`（把附件写到指定路径）、
`attachment_add`（挂本机文件到钻孔，整批一个事务；空文件直接拒）、`attachment_remove`
（**必须回传与库里一致的文件名**才删）；
批量挂接：`batch_attach_preview`（扫目录按孔号预览匹配，一个字节都不写）、
`batch_attach_commit`（按孔号自动挂接；**对不上孔号的一律跳过并回报名单，绝不猜孔**）；
批量体检导出：`batch_import_issues_export`（多个表的问题行汇总成 xlsx，与界面「导出问题清单」
同一引擎函数与同一列样式；没有问题行时**不产出空文件**，改为明确报错）；

**改软件（`code` 档，12 条）**——全部是对既有 `evolveRuntime` 的薄封装，不重写第二套逻辑：
`code_env`（我在改哪份源码）、`source_list`、`source_read`、`source_write`、`source_patch`、`source_rollback`、
`source_diff`、`guard_run`（四步门禁，MCP 侧**没有"解锁受保护改动"的开关**）、`build_frontend`、
`web_apply`（先备份 `web/` 再换入并触发重载；**重载失败自动回滚**）、`web_backups`、`web_rollback`。
两条硬闸（有回归用例，不是口头保证）：
① 写源码前**先把原字节存快照**（返回 `stamp` 与 `snapshotDir`，可用 `source_rollback` 按原字节退回，不依赖 git）；
② 判定口径与门禁文件由 `evolve/src/guard.ts` 那份唯一清单拦（`E_PROTECTED`）；
实测发现那份清单**不含** `package.json` / `tauri.conf.json` / 依赖与 CI / schema 这些硬约束禁区，
所以在 MCP 侧又收紧一层（只加不减，未改 `guard.ts`——它的清单被既有用例钉着与 prepare 脚本一一对应）。
**读不是写**：`source_read` 只校验路径形状（禁 `..`、盘符、绝对路径），**不受上面的写禁区限制**——
`package.json`、`tauri.conf.json` 这类 agent 改不动的文件恰恰最需要读到（不读它们，agent 只能盲改）。
写入口（`source_write` / `source_patch` / `source_rollback`）的禁区一字未动，对同一文件依旧 `E_PROTECTED`。

`source_patch` 只在 `oldText` **恰好出现一次**时才改：找不到报 `E_PATCH_MISS`、多处报 `E_PATCH_AMBIGUOUS`，绝不猜改哪一处。
两个实操要点（装机取证踩过坑，写死在这）：
① **路径必须已存在于工作副本**——`source_patch` 不会创建文件，对不存在的路径一律 `E_PATCH_MISS`
（`source_write` 才会创建；当年"唯一整行也 MISS"的真因就是补丁目标 `src/index.css` 根本不在工作副本里，
与换行符无关——工作副本实测纯 LF。别拿仓库里存在但工作副本没有的文件当补丁目标，先用 `source_list` 核对）；
② **oldText 从同一次 `source_read` 的返回里逐字取**，不要凭对源码的记忆手写（格式化/版本漂移都会让锚点对不上）。

> **当前状态：这三条已交付，并在装机上取到可核对的证据**（`web_apply` / `web_backups` / `web_rollback`）。
>
> **前端怎么被加载**：应用**自己注册**一条 URI 协议 `rockcore`（`register_uri_scheme_protocol`），
> 窗口用 `WebviewUrl::CustomProtocol` 指向它，`web/` 里的产物由这条协议按请求读盘返回
> （路径校验只有一个入口：拒 `..` 与反斜杠、目录回落 `index.html`、只允许普通文件；
> 响应统一带 `no-store`，保证"新前端是否生效、回滚是否退干净"在文件系统层面可核对）。
> **原先手搓的 TCP 静态 HTTP 服务已删除**——它把窗口变成 `WebviewUrl::External(127.0.0.1:端口)`，
> 那条路在 Tauri 2 里必然是远程来源，且多开一个本机端口毫无必要。
> 注意：**上面那条"只绑 127.0.0.1 随机端口"说的是 MCP 控制桥**（`mcp-bridge.json`），与前端加载无关，仍然保留。
>
> **能力表**：热更前端所在 origin 仍是**非 app origin**（Tauri 只认自己的 `http://tauri.localhost`），
> 所以要显式授权，这一步是刻意的、不是遗漏。授权被做成**收窄 + 精确固定**：
> `remote.urls` 从 `http://127.0.0.1:*`（端口通配，且是给已删除的那个静态服务留的、后来无主）
> 改为 `http://rockcore.localhost/*` 与 `rockcore://localhost/*`；
> 命令授权只经一条**逐条枚举、不用通配**的应用权限 `hotupdate-frontend`
> （定义在 `app/src-tauri/permissions/hotupdate-frontend.toml`，内容 = 出厂前端本来就在调用的那些命令，
> 目的是让热更前端与出厂前端能力等同）。CSP、窗口配置、`local` 字段未改。
> **MCP 侧的权限档（`mcp-policy.json`，由人在软件侧配置）不受此影响，agent 无法自行提权。**
>
> **装机取证口径**（`node .pairforge/hotupdate-report-check.mjs`，12 项）：改源码 → `guard_run` 四步 →
> `build_frontend` → `web_apply`（返回 `backupId`）→ 在装机 `web/assets/index-*.js` 里读到**纯 ASCII 且有副作用**的标记 →
> 再上线一个**不同**标记（B）→ `web_rollback({backupId})` → 产物**回到 A 且不再含 B**、实例仍可应答。
> 反例（`guard-negative-check`）：改判定、伪造产物、构建失败三种情况都被拒且无副作用。
>
> **随包带前端种子（2026-12-24 起恢复）**：出包时把**本次构建**的 `app/dist` 种进
> `evolve-runtime/source/initial-web`，全新安装首次启动即播种到可写 `web/` 并从那里加载，
> 与热更后的加载路径完全一致（带种子包 337.67 MiB；`prepare-evolve-runtime.mjs` 里另有两道防呆：
> `dist` 缺 `index.html`/`assets/` 直接失败；源码比 `dist` 新也直接失败——绝不用上一轮产物充当出厂前端）。
>
> **代价与补偿（这条必须写在接口文档里）**：出厂前端因此是磁盘上可读写的文件。所以加载前有一道
> **完整性自证（fail closed）**：`web/web-manifest.json` 记录每个文件的 SHA-256，加载前**双向**核对
> （清单登记的必须读得到且哈希一致；磁盘上也不许出现清单未登记的文件）。对不上就**不加载磁盘这份、
> 回退内置 dist**，原因写 `logs/web-integrity.log`。清单在**播种 / 上线 / 回滚成功之后当场按实际落盘内容生成**，
> 不靠出包时记的旧账。要它的边界说清：这是**完整性自证**（防半截热更、误删、被换掉的文件被无声加载），
> **不是防篡改**——能写安装目录的人同样能改清单，真正防恶意替换靠安装包签名，不在这套机制范围内。
>
> 反例（判据有牙，实测）：把装机 `web/assets/index-*.js` 改动 **1 个字节**后重启，
> 日志判「完整性自证未通过 —— 哈希不符：assets/index-…​.js」并回退内置 dist，软件仍可正常应答。
>
> **前端必须与程序版本对齐（2026-12-24 起）**：清单里除了每个文件的哈希，还登记 `appVersion`
> （= 生成这份清单时正在运行的程序版本）。每次加载 `web/` 之前会拿它与当前 exe 的版本比对：
> **缺字段（老包遗留）或不相等** → 视为"磁盘上这份前端已经落后于程序"，于是**用随包种子重铺 `web/`**
> 并按实际落盘内容重建清单；随包种子也不可用时**回退内置 dist**，绝不继续加载版本落后的那份。
> 两条后果必须知道：
> ① **重铺会覆盖热更换上去的前端**——程序升级后，上一版热更的内容会被当前版本的出厂前端顶掉，
> 想保留改动必须在新版本上重新走一遍 `web_apply`（备份仍在 `web-backups/`，可按 id 查）；
> ② **同版本内的回滚不受影响**——`web_rollback` 退回的备份带着它自己的 `appVersion`，只要与当前程序
> 版本相同就会一直被使用；只有"升级程序后再回滚到旧版前端"会在下次启动被重铺顶掉，这是有意的
> fail-safe（宁可跑新版本出厂前端，也不要跑一个与新程序不匹配的前端）。
> 装机实证：首装清单 `appVersion=0.0.1`、不发生重铺；把清单版本人为改成 `9.9.9` 后重启，日志出现
> 「web/ 前端版本 Some("9.9.9") 与程序版本 0.0.1 不一致 → 用随包种子重铺」「已重铺为程序版本 0.0.1 的随包前端」，
> 且 `web/` 全部 16 个文件哈希与随包种子逐项一致；再把随包种子改名让重铺不可能，日志出现
> 「重铺失败（随包种子不可用）→ 回退内置 dist」，界面仍能正常应答。判读脚本 `.pairforge/web-version-check.mjs`
> （本地判读脚本，不入库；跑 `.build/tmp/web-version-evidence.mjs` 出证据后调用它）。
>
> 另一条容易踩的语义：首次 `web_apply` 之前 `web/` 里若只有种子，备份的是**种子那份**；
> 而在更早的"不带种子"包上首次上线没有上一版可退，`web_rollback` 会如实报"这个备份不完整"。
> 这是语义而非缺陷：要有得退，必须先成功上线过一次。

剖面：`section_select`、`section_save`；
导出与外观：`stats_export_excel`、`stats_export_csv`、`report_export_excel`、
`column_chart_export_svg`、`column_chart_export_png`、
`section_export_dxf`、`section_export_svg`、`section_export_png`、
`borehole3d_export_dxf`、`borehole3d_export_png`、`settings_font_scale`；
删除（高危，全部 `data` 档 + 需已成功备份，且**必须回传与库里一致的名称做二次核对**，
对不上直接中止；id 找不到时报"先刷新再试"）：`project_delete`、`borehole_delete`、
`section_line_delete`、`section_boundary_delete`；
刷新补充：`section_boundaries_refresh`；
备份：`backup_list`（默认列 `<库同级>/mcp-backups`，与 `backup_now` 的默认落点一致）、
`backup_restore`（**排队为下次启动生效**，不是立即覆盖：先只读校验 + 健康门槛，不合格直接拒；
自动给当前库留底，返回里写明 `safetyPath` 与"需重启"）；
界面偏好：`prefs_update`（只认三个键：`reportRowsPerPage` / `sectionRadius` / `statsHintHoles`，
按界面同款解析函数校验后才写库，按写类对待：需 `data` 档且已有成功备份）。

柱状图两条比较特殊：它导出的是**屏幕上正在渲染的那几页**（所见即所导出，不在别处重画一份），
所以要先 `ui_navigate` 到 `chart`（柱状图页签）并 `borehole_select`，等图真的画出来再调；
拿不到页面时会明确报错，不会给你一个空文件。
页签名有个容易搞反的地方，写在这里免得踩坑：**`column` 是三维模型/平面，`chart` 才是柱状图**。
`ui_navigate` 现在会校验取值，传错名字直接报 `未知视图`，不会安静地什么都不切。
剖面图三条同理：`section_export_svg` / `section_export_png` 取的是屏幕上那张剖面（要先在剖面界面里），
`section_export_dxf` 是按模型重新装配给 CAD 的矢量实体，但也要求剖面已经在界面上打开，避免拿到与屏幕不符的半成品。

调用后请用 `ui_state` 或对应的刷新工具**回读确认生效**，不要只凭"没报错"认为改到位了。

### 6.3 永远不会有的工具（红线）

- 判定阈值、判级表 F.0.4、F0.2 定名规则**只有读出口**（`thresholds_get` / `classification_table_get` / `f02_rules_get`），任何档都改不动；
- 界面上"应用规格配置"那个动作（store 里的 `applyConfig`）会把**含阈值的整套配置**写库，
  因此它**永远不会**成为 MCP 工具；`prefs_update` 用白名单实现，白名单外的键（包括任何阈值/判级表/规则类设置）
  一律返回 `E_READONLY_SETTING`，且有回归用例逐个键试一遍；
- **权限档切换**不进工具表——agent 不得自我提权，也不得把自己接进来；
  （旧设置页的"自动检测客户端 / 一键写配置 / 接入自检"整条链路已于 2026-12-26 按用户裁定**删除**——
  识别不准且自检起子进程会卡界面；接入改为纯说明书引导，`detect_clients`/`mcp_selftest`/
  `install_client_config`/`uninstall_client_config` 四个 IPC 命令已从 Rust 侧不存在，别按旧文档找它们。）
- 需要人点系统对话框的动作（打印、带确认框的删除/恢复）不注册：那类动作必须由人在界面上做。

### 6.4 还没接的部分（透明记录，不是遗漏不报）

注册表现有 **50 条**控制类工具，**每一条都有 vitest 真跑 `run()` 的通过证据**
（判据 C2 逐条对账，coverage 必须恒为 1，缺一条证据就红）。
另有 **6 个工具名**已在注解清单里登记但尚未注册（下面逐条实名与说明原因）。
对账基准始终是 **N=165 条界面动作全部有解释**（做成工具、并入别的工具、或写明剔除理由，三选一）：
导出类已全部接完（成果表、成果报表、柱状图、剖面图、三维模型）；
备份两条也接上了——走的是**既有 IPC**（`list_files_in_dir` / `verify_backup` / `stage_restore`），
**没有为它新增任何 Rust**（先核实再动手，少改一处运行时就多一分把握）。

**清单核定项已全部收口**：`batch_import_issues_export` 也接上了，而且**没有新增任何实现**——
核对后发现两处"埋在组件里"的担心是多余的：问题行由引擎 `buildIssueList(preview)` 产出、
清单字节由引擎 `buildIssueWorkbook(rows)` 产出（界面用的就是这两个），
MCP 只是把"逐文件预览 → 引擎产清单 → 写到指定路径"串起来，因此不存在第二份口径。
单文件版仍在：`import_issues_export`（把一个表的解析结果导成 JSON，不写库）。

**5 个工具名按证据改判为"并入"**（注解里逐条写明证据与原验证口径，不是删掉不算）：
- `section_reload` / `stats_reload` / `report_refresh` → 并入 `segments_refresh`：
  Rust 侧每个数据工具都自己开连接再 `SELECT`，agent 每次读到的都是最新库内容；
  这三个动作只让**人眼看到的画面**重取数据，对 agent 无意义，注册它们等于塞无用工具
- `segment_patch` → 并入 `segment_save_edits`：单段改若干字段（含把完整性从人工覆盖改回自动判级）
  就是 `writes` 长度为 1 的形式，字段与验证口径一致
- `segment_batch_apply` → 并入 `segment_save_edits`：界面对话框「应用」= 把同一组字段展开成多条 writes。
  差异如实记录：对话框的 `dryRun`（先看不写）在 MCP 侧的等价做法是先用只读工具读回这些段再比对决定
- 三个"重载"：`report_refresh`、`section_reload`、`stats_reload` —— 目前由各自视图的 effect 自己取数，
  没有可复用的 store 动作；硬注册就会在 MCP 侧再写一套取数，正是本计划要杜绝的漂移。
  正确顺序是先补 store 动作、界面与 MCP 同时复用，再接工具
- 分段编辑细分 2 条：`segment_batch_apply`、`segment_patch` —— 现由 `segment_save_edits` 一个入口承担，
  是否值得拆细待定（拆细会让工具表更长，但语义更贴近界面上的两个按钮）
- 导入向导内部 2 条：`integrity_apply_all`、`integrity_discard` —— 埋在 `ImportView` 的"体检→应用"流程里，
  要按"取场景槽"的方式接（同柱状图/剖面/三维的做法），不能另写一份

（注：48 + 10 = 58 > 50，是因为清单里若干"同一动作的多个入口"在核对时已合并为一条工具，
 这里按**注解里的工具名**逐条比对；对账口径始终是 N=165 条界面动作全解释。）

这 13 条会继续做，不会悄悄少做；每接一条都会同时补 vitest 契约用例，C2 的 coverage 必须始终是 1。

**永远不会注册**的动作（不是漏做，是有意不做，清单里已改判为「剔除：需人工确认对话框」）：
报表打印与柱状图打印——必须有人在界面上点系统打印对话框，让 agent 代劳等于替你做"要出纸"的决定。
纸质交付请先用导出工具出文件，再在系统里打印。

关于恢复与删除的口径变化（原先这里写"恢复永不注册"，现已按你的批准调整，说清以免误读）：
`backup_restore` 不再依赖文件对话框，但**安全性没有降低**：它仍要先通过只读校验与健康门槛，
不合格直接拒绝；合格也只是**排队到下次启动换身**，并自动给当前库留底（返回 `safetyPath`），
换身前还会再自检一次、不合格自动回滚。删除类同理：免确认入口只省掉"弹窗"，
权限档（`data`）、备份前置、审计、只针对明确选中的对象这几道一道不减。

命名对照（清单文档里的名字与注册表实名的对应，避免你以为少了能力）：
`report_export`＝`report_export_excel`；`chart_export_svg`/`chart_export_png`＝`column_chart_export_svg`/
`column_chart_export_png`；`section_export_*` 与 `stats_export_*` 同名。

另记两条**既有只读工具**的描述线索不足（本轮未改其文案，留待决定）：
「备份一下数据库」更该一眼命中 `backup_now`（其描述未出现"数据库"）、
「库里现在有多少段数据」更该命中 `db_health`（其描述未提分段/回次计数）。
