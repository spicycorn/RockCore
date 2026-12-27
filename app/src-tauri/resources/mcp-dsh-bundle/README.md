# 给 DSH 一键接入 RockCore（配置包）

这是 RockCore 随软件发布的 DSH MCP 配置包：装上它，DSH 里就会出现 RockCore 的全部工具
（查数据、导数据、控制界面、改软件——具体能干什么由 RockCore「设置 → 接入 AI」里的权限档决定，
AI 自己改不了档）。

## 安装（约一分钟）

1. 打开 DSH → 侧栏「插件」→「添加插件」；
2. 选择文件夹：`C:\software\RockCore\resources\mcp-dsh-bundle`（就是本文件夹）；
3. 装完新开一个会话，问 AI：「列出你可用的 rockcore 工具」——能报出 `project_list`、`ui_state`
   之类名字就接上了。

## 常见问题

- **列表里没有工具**：RockCore 的控制类工具需要**软件正在运行**（数据读取类不需要）；
- **卸载 RockCore 之前**：请先在 DSH「插件」页移除本条目——本文件夹会随卸载一起删除，
  DSH 里留着失效条目会在启动时报警；
- **权限**：默认只读档。要放开到"可改数据/可改软件"，由人在 RockCore 设置页里改，AI 无法自行提权。

详细说明书见软件仓库 `docs/AI接入说明书.md` 与 `docs/MCP对接说明.md`。
