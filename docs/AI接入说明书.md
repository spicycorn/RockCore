# RockCore · AI 接入说明书

给**不懂 MCP 的普通用户**：两分钟把你电脑上的 AI 工具接到 RockCore，让它帮你查数据、
导数据、改软件。也是软件内「设置 → 接入 AI」卡片文字的完整版。

> **先说清楚软件不做什么**：RockCore 里没有 AI，也不会去"检测你装了哪个 AI"——
> 猜不准反而误事（旧版的自动检测与自检已因此于 2026-12-26 移除，它还可能把设置界面卡住）。
> 接不接、接哪个、给多大权限，全部由你亲手定。

---

## 你需要准备的

- 一个已装好的、支持 MCP 的 AI 工具（下面表里任何一个都行）；
- RockCore 已安装（装在哪由你安装时自己选；程序是安装目录里的 `rockcore.exe`）。

## 三步接上

### 第一步 · 找到你那个 AI 工具的「MCP 设置」入口

| AI 工具 | 在哪加 MCP 服务 |
|---|---|
| Claude 桌面版 | 菜单「File → Settings → Developer → Edit Config」 |
| Cursor | 设置搜「MCP」→ Add New Global MCP Server（或直接改 `C:\Users\你的用户名\.cursor\mcp.json`） |
| opencode | 编辑 `C:\Users\你的用户名\.config\opencode\opencode.json` |
| goose | 编辑 `C:\Users\你的用户名\AppData\Roaming\goose\config.yaml`（YAML，手动加） |
| DSH | 它的「设置 → MCP 服务」里新增一个 stdio 服务 |

### 第二步 · 把这段配置贴进去

下面的 `<安装目录>` 换成你的实际安装位置再贴（软件「设置 → 接入 AI」卡片里显示的就是真实路径，照抄最稳）。

Claude / Cursor（JSON）：

```json
{
  "mcpServers": {
    "rockcore": {
      "command": "<安装目录>\\rockcore.exe",
      "args": ["mcp", "--stdio"]
    }
  }
}
```

opencode（JSON，贴到顶层 `mcp` 下）：

```json
{
  "mcp": {
    "rockcore": { "type": "local", "command": ["<安装目录>\\rockcore.exe", "mcp", "--stdio"], "enabled": true }
  }
}
```

goose（YAML）：

```yaml
mcpServers:
  rockcore:
    command: "<安装目录>\\rockcore.exe"
    args: ["mcp", "--stdio"]
```

DSH：命令填 `<安装目录>\rockcore.exe`，参数填 `mcp --stdio`。

> **DSH 用户更省事的路**：软件安装目录里已经随包带了现成的配置包
> `<安装目录>\resources\mcp-dsh-bundle\`（内含 README，一步一步写好了）——
> 在 DSH 的「插件」页选「添加插件」指到这个文件夹即可，不用手打命令参数。
> 卸载软件前请先在 DSH 插件页把它移除（目录随卸载一起删，DSH 里的条目留着会报错）。

软件内的「设置 → 接入 AI」卡片会**按你本机安装位置自动填好路径**，直接点「复制」更省事。
配置只加一个 `rockcore` 条目，你在同一文件里的其它工具条目互不影响。

### 第三步 · 重启 AI 工具，验证接上了

配置只在客户端启动时读取，**务必先退出再打开**。然后对 AI 说一句：

> 列出你可用的 MCP 工具里跟 rockcore 有关的。

能报出一串 `project_list`、`hole_list` 之类的名字，就接上了。

## 接不上？按这三条查

1. **路径不对**：`rockcore.exe` 是否真在你填的位置？打开资源管理器到安装目录看一眼。
2. **没重启客户端**：多数客户端不热加载 MCP 配置，彻底退出（别只关窗口）再开。
3. **档不对/软件没开**：查数据不需要开软件（MCP 直接读库文件）；
   要 AI **操作正在运行的软件界面**（切页、打开某个孔），才需要 RockCore 开着
   ——它启动后会在数据目录写 `mcp-bridge.json`，控制类调用走这个本机回环桥。
   还不行就看数据目录的 `logs\`，或被安全软件拦了启动——把 `rockcore.exe` 加白名单。

## 权限档：你能让它干什么（只有你能改）

在软件「设置 → 接入 AI」里切，档位存在数据目录 `mcp-policy.json`。**改档立即生效**——AI 那边不用重连、
不用重启，下一次调用就是新档。**AI 没有任何改档的工具**，
它只能读到自己当前是什么档：

| 档 | 能干什么 |
|---|---|
| 只读 read（默认） | 查数据、出计划、做备份。想干别的会被拒绝并说明原因 |
| 可改数据 data | 加：提交导入、改分段、批量应用、重算、导出——且**每次写之前必须先成功备份** |
| 可改软件 code | 再加：改前端源码工作副本 + 热更上线（受四步门禁与受保护文件清单约束；判定口径任何档都改不动） |

每次调用都记在数据目录 `mcp-audit.jsonl`，界面上能直接看「AI 刚才做了什么」。

## 数据都在哪（全在一处，好找好清）

**程序和它的全部数据都在你选的安装目录里**（下面用 `<安装目录>` 代指）：

```
<安装目录>\
├─ rockcore.exe            程序（双击或 AI 都用它）
├─ rockcore.db             工程数据库（唯一一份）
├─ mcp-policy.json         权限档（你在界面改）
├─ mcp-audit.jsonl         AI 调用审计
├─ mcp-bridge.json         运行期的本机接口文件（软件开着才有，关掉可删）
├─ logs\                   运行日志（含前端完整性、崩溃记录）
├─ web\ / web-backups\     界面程序与它的上线备份（热更用）
├─ code-snapshots\         AI 改源码前的原文件快照
├─ mcp-backups\            AI 通道写操作前的强制备份（与库同目录；界面「立即备份」的存放位置以你当时选的为准）
└─ resources\              随包资源（含 DSH 配置包 mcp-dsh-bundle\）
```

**卸载即清空**：控制面板卸载 RockCore 会删掉上面这些本软件的文件，目录空了连目录一起删
（卸载前有备份提醒，选「否」可随时中止）。你若把其它东西也放在安装目录里，它们不会被碰。
不想丢数据就先在软件里「文件 → 备份数据库…」。

## 更多技术细节

工具全清单、参数格式、返回结构与错误码：见 `docs/MCP对接说明.md`（给 AI 工程师看的）。
