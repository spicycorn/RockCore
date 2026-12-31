# 控制软件类 MCP 全量清单（对账基准 N=163）

> 生成方式：`app/scripts/control-inventory.mjs` 从真实界面代码机械抽取全部事件入口
> （247 条原始入口 → 按「文件 + 被调函数」聚为 163 条候选动作）。
> 这份文件是「有没有漏」的**唯一对账依据**：判据脚本会重跑抽取脚本，要求
> 「已列工具条目数 + 已写明理由的剔除数 = N」，少一条就红。
>
> 七项字段：工具名 / 中文语义 / 2 条用户口语说法 / 入参 / 所需权限档 / 副作用 / 验证方式。
> 状态标记：「待填」（还没写语义）、「已填」、「剔除：理由」（纯展示交互或同一动作的重复入口）。
> 关于 「prefs_update」：它的实际口径**收窄为三个界面偏好键**（reportRowsPerPage / sectionRadius / statsHintHoles）。凡下方引用 「prefs_update」 的剔除项，若其设置键不在该白名单内，则属**当前未注册**（需扩展白名单并另行申请）——这是有意收窄，因为开放的任意 key 写入会给"改判定阈值"开后门（store 的 applyConfig 会连阈值整套写库），不是遗漏不报。



## views/SectionView.tsx（15 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 1 | 去导入 | views/SectionView.tsx:408#onClick、views/SectionView.tsx:626#onClick | startImport | — | — | — | — | — | — | 剔除：去导入（空态按钮）。打开的是**系统文件选择对话框**，agent 没有也不该有文件对话框；导入意图由 import_preview(filePath) 直接承担（与旧导入页按钮同一口径；页签改按钮后视图切换由 ui_navigate 承担，import 是其兼容别名）。剖面图空态的引导按钮（两处同动作）。 |
| 2 | 沿线半径 m | views/SectionView.tsx:427#onChange | selectProfileLine | section_select | 把当前剖面切换为指定剖面线（后续预览/导出都以它为准）；「看第二条剖面」；「切到 K12 那条剖面」 | lineId:number 必填 | read | 只改界面当前上下文 | ui_state 回读 currentSectionLineId 相等 | 已填 |
| 3 | 沿线半径 m | views/SectionView.tsx:439#onChange、views/SectionView.tsx:453#onChange、views/SectionView.tsx:467#onChange、views/SectionView.tsx:481#onChange | patchSetting | — | — | — | — | — | — | 剔除：剖面出图参数输入（沿线半径、高程基准、图面比例等 4 处入口），并入 prefs_update 的 section.* 键。 |
| 4 | 高程基准 m | views/SectionView.tsx:494#onChange | setDatumInput | — | — | — | — | — | — | 剔除：高程基准输入框，并入 section_save 的 datumElev 或 prefs_update 的 section.datumElev 键。 |
| 5 |  | views/SectionView.tsx:504#onClick | doExportDxf | section_export_dxf | 把当前剖面图导出 DXF（可在 CAD 打开继续画）；「剖面图出 dxf」；「把这条剖面导成 CAD 图」 | lineId?:number（不传＝当前选中剖面）；destDir?:string；radiusM?:number | read | 只写导出文件 | 文件非空且可解析出 ENTITIES 段；包含的钻孔数与 model.holes 数一致 | 已填 |
| 6 |  | views/SectionView.tsx:512#onClick | doExportSvg | section_export_svg | 把当前剖面图导出成矢量 SVG；「剖面要矢量图」；「导 svg」 | lineId?:number；destDir?:string | read | 只写导出文件 | 可被 XML 解析、根节点为 svg 且元素数>0 | 已填 |
| 7 |  | views/SectionView.tsx:520#onClick | doExportPng | section_export_png | 把当前剖面图导出成位图；「剖面存个 png」；「剖面图给我图片」 | lineId?:number；destDir?:string；width?:number；height?:number | read | 只写导出文件 | 文件非空、像素方差>0 | 已填 |
| 8 | 刷新 | views/SectionView.tsx:528#onClick | loadSegments | — | — | — | — | — | — | 剔除：并入 segments_refresh（MCP 不需要）。证据：Rust 侧每个数据工具都自己 open 连接再 SELECT（见 mcp.rs 的 open_rw/select_all），agent 每次读到的都是最新库内容；"重载剖面"只是让**人眼看到的画面**重取分段。原验证口径（改分段后边界要变）由 section_preview 一族的 Rust 读取天然满足。 |
| 9 | 绘制 | views/SectionView.tsx:543#onClick | if,startNewLine,setMode,setDraft,setEditingBoundaryId,startBoundary | — | — | — | — | — | — | 剔除：工具条的模式切换（画剖面线 / 圈界线 / 浏览），只是选择草稿类型；MCP 侧由 section_save 的 kind 参数直接表达。 |
| 10 | 撤销上一点 | views/SectionView.tsx:569#onClick | setDraft | — | — | — | — | — | — | 剔除：画线过程中的折点草稿（未保存的中间态），MCP 侧无中间态：points 一次给全。 |
| 11 | 清空 | views/SectionView.tsx:573#onClick | setDraft,setEditingBoundaryId | — | — | — | — | — | — | 剔除：编辑既有界线时的草稿载入，属中间态，由 section_save 的 lineId 表达。 |
| 12 |  | views/SectionView.tsx:588#onChange | setBoundaryNote | — | — | — | — | — | — | 剔除：界线备注输入框，并入 section_save(kind:'boundary') 的 note 入参。 |
| 13 |  | views/SectionView.tsx:594#onClick | doSave | section_save | 保存当前编辑成果：新建/修改剖面线（折点序列），或保存圈定的地质界线。折点不足 2 个、界线未闭合时直接拒绝并说明原因；「把这条剖面线存下来，折点是这些坐标」；「刚圈的那条界线保存」 | kind:'line'&#124;'boundary' 必填；lineId?:number（改现有）；points:[[number,number]] 必填；name?:string；note?:string；datumElev?:number | data | 写剖面线/界线表并影响出图；需先 backup_now | 保存后 section_list 出现该线且点数一致；点数<2 时必须被拒且不写库 | 已填 |
| 14 | 去导入 | views/SectionView.tsx:620#onClick | <inline:去导入> | — | — | — | — | — | — | 剔除：「画剖面线」按钮只是进入画线草稿态，实际成果由 section_line_save 表达。 |
| 15 | 剖面（横=里程，纵=高程；界线为人工圈定） | views/SectionView.tsx:651#onClick | <inline:剖面（横=里程，纵=高程；界线为人工圈定）> | — | — | — | — | — | — | 剔除：把 `onCanvasClick` 交给分件 `SectionCanvas` 的 props 传参行，与 `views/section/SectionCanvas.tsx:39#onClick` 的画布点击是同一个动作（抽取按 `onX={` 文本匹配，JSX 拆件后传参处也会被抽到一次） |

## components/F02RulesEditor.tsx（13 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 16 |  | components/F02RulesEditor.tsx:133#onChange | patch,max,trunc | — | — | — | — | — | — | 剔除：规则数值字段的钳位编辑。判定口径禁改。 |
| 17 | 加缺项检查 | components/F02RulesEditor.tsx:187#onClick、components/F02RulesEditor.tsx:194#onClick、components/F02RulesEditor.tsx:244#onClick、components/F02RulesEditor.tsx:251#onClick、components/F02RulesEditor.tsx:256#onClick、components/F02RulesEditor.tsx:141#onChange、components/F02RulesEditor.tsx:149#onChange、components/F02RulesEditor.tsx:157#onChange、components/F02RulesEditor.tsx:170#onChange、components/F02RulesEditor.tsx:181#onChange、components/F02RulesEditor.tsx:271#onChange | patch | — | — | — | — | — | — | 剔除：规则单元格编辑（岩性、RQD 区间等）。判定口径禁改。 |
| 18 | ( | components/F02RulesEditor.tsx:210#onChange、components/F02RulesEditor.tsx:216#onChange、components/F02RulesEditor.tsx:222#onChange、components/F02RulesEditor.tsx:228#onChange | patchBranch,setBranchWhen | — | — | — | — | — | — | 剔除：规则分支适用条件编辑。判定口径禁改。 |
| 19 |  | components/F02RulesEditor.tsx:234#onChange、components/F02RulesEditor.tsx:239#onChange | patchBranch | — | — | — | — | — | — | 剔除：规则分支条件编辑。判定口径禁改。 |
| 20 | 取消 | components/F02RulesEditor.tsx:277#onClick | <inline:取消> | — | — | — | — | — | — | 剔除：F0.2 定名规则编辑对话框的取消。规则集属**判定口径**，任何档都不许 AI 改动，写入口一律不暴露。 |
| 21 | 确定 | components/F02RulesEditor.tsx:278#onClick | onSave | — | — | — | — | — | — | 剔除：规则编辑对话框的「确定」提交。判定口径禁改，这是本条红线上最重要的一处不暴露。 |
| 22 |  | components/F02RulesEditor.tsx:358#onChange | if,onRules,cloneF02RuleSet | — | — | — | — | — | — | 剔除：切换规则方案（profile）下拉。判定口径只读，切换会改变后续判级结果，禁止 agent 触发；只保留 f02_rules_get 查询当前生效方案。 |
| 23 | 重命名… | components/F02RulesEditor.tsx:366#onClick、components/F02RulesEditor.tsx:372#onClick、components/F02RulesEditor.tsx:376#onClick、components/F02RulesEditor.tsx:381#onClick、components/F02RulesEditor.tsx:427#onClick、components/F02RulesEditor.tsx:433#onClick、components/F02RulesEditor.tsx:445#onClick、components/F02RulesEditor.tsx:511#onClick、components/F02RulesEditor.tsx:539#onClick、components/F02RulesEditor.tsx:583#onClick、components/F02RulesEditor.tsx:616#onClick、components/F02RulesEditor.tsx:570#onChange | setDialog | — | — | — | — | — | — | 剔除：打开新增/删除/另存等子对话框，全部服务于判定口径写入，随上述条目一并不暴露。 |
| 24 | 0 && ( | components/F02RulesEditor.tsx:421#onClick、components/F02RulesEditor.tsx:424#onClick | move | — | — | — | — | — | — | 剔除：规则行上移/下移（优先级排序，2 处入口）。规则顺序直接决定判级结果，属判定口径，禁改。 |
| 25 | 取消 | components/F02RulesEditor.tsx:514#onClick | if,onRules,setDialog,toast | — | — | — | — | — | — | 剔除：删除某条定名规则。判定口径禁改。 |
| 26 | 取消 | components/F02RulesEditor.tsx:542#onClick | if,toast,cloneF02RuleSet,upsertProfile,onProfiles,onRules,setDialog | — | — | — | — | — | — | 剔除：另存/重命名规则方案。判定口径禁改。 |
| 27 | 取消 | components/F02RulesEditor.tsx:586#onClick | if,removeProfile,toast,onProfiles,onRules,builtinF02RuleSet,setDialog | — | — | — | — | — | — | 剔除：删除整个规则方案。判定口径禁改。 |
| 28 | 取消 | components/F02RulesEditor.tsx:619#onClick | onRules,builtinF02RuleSet,setDialog,toast | — | — | — | — | — | — | 剔除：「恢复内置规则」。改的是判定口径，禁改。 |

## components/ImportFlow.tsx（11 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 29 | 取消 | components/ImportFlow.tsx:195#onClick | setOpen | — | — | — | — | — | — | 剔除：预览对话框的「取消」（关闭预览）。MCP 无对话框，不写库即等效取消。 |
| 30 | 取消 | components/ImportFlow.tsx:198#onClick | void,async,buildIssueList,pop,saveIssueWorkbook,if,toast | import_issues_export | 把当前预览里的问题行与阻断项导出成 xlsx 清单，便于交给现场人员核对后回填；「把有问题的行导出来」；「给我一份导入错误清单」 | previewId?:string 或 filePath:string + startDepth:number；destDir?:string | read | 只写一个导出文件，不碰数据库 | 导出行数等于 import_preview 返回的 issues 数；文件可被 xlsx 解析且表头与既有 saveIssueWorkbook 口径一致 | 已填 |
| 31 |  | components/ImportFlow.tsx:226#onClick | void,async,if,setWorking,getState,createBoreholeFromTemplate,Error,commitImport,pop,applyTemplateParams,setOpen,toast | import_commit | 把已解析的预览真正写库：陌生孔号可先按模板建孔再写入；勾选时随表写入孔参数（空项不覆盖）；**导入是整体替换该孔原有回次与分段**；「确认导入这个表」；「按表里的孔号建孔并写入，参数也一起写」；「把刚才预览的导进去」 | filePath:string 必填；startDepth:number 默认 0；boreholeId?:number；createNewHole:boolean 默认 false；writeParams:boolean 默认 false；confirmBatch:boolean 默认 false（文件数超阈值时必须显式 true） | data | 整体替换目标孔的回次与分段并触发重算；可能新建钻孔行；需先 backup_now，否则返回 E_BACKUP_REQUIRED | commit 前后分别 segments_get / run_stats 读数：目标孔回次与分段数等于 preview 统计、其它孔不变；未备份时调用必须返回 E_BACKUP_REQUIRED；超阈值且 confirmBatch=false 时必须被拒 | 已填 |
| 32 |  | components/ImportFlow.tsx:283#onChange | setStartDepth | — | — | — | — | — | — | 剔除：起始深度输入框的受控 onChange，本身无业务动作；值由 import_preview / import_commit 的 startDepth 入参承载。 |
| 33 |  | components/ImportFlow.tsx:284#onBlur | reparse | import_preview | 解析一个 Excel 成导入预览（孔号匹配、回次与分段归并、问题行与阻断项统计），**不写库**；改起始深度后重算也是它；「先解析这个表让我看看有没有问题」；「预览一下 D:\a.xlsx，起始深度从 0.5 开始」 | filePath:string 必填；startDepth:number 默认 0；boreholeId?:number 指定目标孔 | read | 无写库；只在审计日志留一行 | 返回 preview 的行数/问题数与随后 import_commit 实际写入数一致；连续两次同参调用结果稳定 | 已填 |
| 34 |  | components/ImportFlow.tsx:287#onKeyDown | if,reparse | — | — | — | — | — | — | 剔除：起始深度输入框回车触发 reparse，与 reparse（import_preview）是同一动作的键盘入口，不重复立工具。 |
| 35 |  | components/ImportFlow.tsx:293#onChange | setOnlyProblems | — | — | — | — | — | — | 剔除：「只看问题行」是预览表格的筛选开关；MCP 侧 import_preview 会同时返回全部行与 issues 列表，无需筛选态。 |
| 36 |  | components/ImportFlow.tsx:332#onChange | setCreateNewHole | — | — | — | — | — | — | 剔除：「按该孔号新建钻孔」复选框，并入 import_commit 的 createNewHole 参数（默认 false：不勾选时陌生孔号不可导入，防止把数据静默写进别的孔）。 |
| 37 | 0 && ( | components/ImportFlow.tsx:346#onChange | setWriteParams | — | — | — | — | — | — | 剔除：「随表写入孔参数」复选框，并入 import_commit 的 writeParams 参数（模板空项不覆盖库里已有值这条规则由既有 applyTemplateParams 保证，不重写）。 |
| 38 |  | components/ImportFlow.tsx:418#onClick | setPendingBatch | — | — | — | — | — | — | 剔除：批量数量提醒对话框的「取消」，等于放弃本次提交；import_commit 不调用即为取消。 |
| 39 |  | components/ImportFlow.tsx:423#onClick | setPendingBatch,setBatchPaths | — | — | — | — | — | — | 剔除：「继续导入 N 个文件」是**超阈值批量导入的确认闸**，且此处明确写着导入是**整体替换**该孔原有回次与分段。安全语义不藏进按钮：并入 import_commit 的 confirmBatch 参数（默认 false；未显式确认时超阈值直接拒绝并返回当前阈值与文件数），确保 agent 不可能误触发整体替换。 |

## components/BatchImportDialog.tsx（10 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 40 |  | components/BatchImportDialog.tsx:276#onClick | exportIssues | batch_import_issues_export | 导出批量导入体检结果里的问题行清单（xlsx），便于现场核对后回填；「把这批里没对上的导出来」；「给我一份批量导入问题清单」 | files:string[] 必填；destDir?:string | read | 只写导出文件 | 导出行数等于 batch_import_preview 返回的 issueRows 数 | 已填 |
| 41 |  | components/BatchImportDialog.tsx:289#onClick | submit | import_batch_commit | 一次提交多个 Excel：逐孔体检后写库；存在孔号冲突（批次内重复）或阻断项时整批禁止提交；写入库同样是整体替换该孔回次与分段；「把这个文件夹里的表一次全导入」；「批量导入，有问题的先别写」 | files:string[] 必填；scope:'eligible'&#124;'picked' 默认 eligible；allowCreateFor:string[] 默认 []；writeParams:boolean 默认 false；confirmBatch:boolean 默认 false | data | 多孔整体替换回次与分段并重算；需先 backup_now；冲突未清时返回 E_CONFLICT | commit 前 batch_import_preview 的 eligible 数与实际写入库的孔数一致；conflictKeys 非空时必须被拒；其它孔读数不变 | 已填 |
| 42 | 关闭 | components/BatchImportDialog.tsx:301#onClick | <inline:关闭> | — | — | — | — | — | — | 剔除：关闭批量导入对话框，无业务动作；MCP 侧不调用即为取消。 |
| 43 | 全部勾选 | components/BatchImportDialog.tsx:329#onClick、components/BatchImportDialog.tsx:332#onClick、components/BatchImportDialog.tsx:333#onClick | pickAll | — | — | — | — | — | — | 剔除：「只选无问题的」批量勾选。MCP 侧由 import_batch_commit 的 scope:'eligible' 参数表达，不需要勾选态。 |
| 44 |  | components/BatchImportDialog.tsx:341#onChange | setCheckOnly | — | — | — | — | — | — | 剔除：「只体检不入库」复选框，并入 batch_import_preview / import_batch_commit 的 dryRun 语义（体检即 preview，入库才是 commit）。 |
| 45 |  | components/BatchImportDialog.tsx:355#onChange | setWriteParams | — | — | — | — | — | — | 剔除：「随表写入孔参数」复选框，并入 import_batch_commit 的 writeParams 参数。 |
| 46 |  | components/BatchImportDialog.tsx:368#onChange | changeThreshold | — | — | — | — | — | — | 剔除：「N 个文件先确认」阈值的输入框。属设置项，统一由 prefs_update 工具承担（见 SettingsView 批次），不在导入工具里塞 setter。 |
| 47 |  | components/BatchImportDialog.tsx:404#onChange | toggle | — | — | — | — | — | — | 剔除：勾选单个文件，MCP 侧由 files 入参直接表达。 |
| 48 |  | components/BatchImportDialog.tsx:454#onChange | setCreateOk,Set,if,add,delete | — | — | — | — | — | — | 剔除：逐文件勾选「允许为该孔号新建钻孔」，并入 import_batch_commit 的 allowCreateFor:string[]（默认空数组＝陌生孔号一律拒绝）。 |
| 49 |  | components/BatchImportDialog.tsx:474#onClick | setExpanded | — | — | — | — | — | — | 剔除：展开/收起某个文件的预览明细，纯界面折叠。 |

## views/ColumnChartView.tsx（10 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 50 | 去导入 | views/ColumnChartView.tsx:245#onClick | startImport | — | — | — | — | — | — | 剔除：去导入（空态按钮）。打开的是**系统文件选择对话框**，agent 没有也不该有文件对话框；导入意图由 import_preview(filePath) 直接承担（与旧导入页按钮同一口径；页签改按钮后视图切换由 ui_navigate 承担，import 是其兼容别名）。柱状图空态的引导按钮。 |
| 51 | 出图参数… | views/ColumnChartView.tsx:276#onClick、views/ColumnChartView.tsx:265#onChange、views/ColumnChartView.tsx:274#onChange | patch | — | — | — | — | — | — | 剔除：横排/纵排等开关的直接点击（3 处入口），并入 chart_params_update 的 fields 入参。 |
| 52 | 出图参数… | views/ColumnChartView.tsx:279#onClick | setParamsOpen | — | — | — | — | — | — | 剔除：「出图参数…」只是打开对话框；实际动作是 chart_params_update。 |
| 53 | 缩小 | views/ColumnChartView.tsx:289#onClick | setZoom,max,toFixed | — | — | — | — | — | — | 剔除：缩放到上限的按钮（钳到 max），同一 zoom 参数，不重复立工具。 |
| 54 | 放大 | views/ColumnChartView.tsx:293#onClick | setZoom,min,toFixed | — | — | — | — | — | — | 剔除：缩放到下限的按钮（钳到 min），同一 zoom 参数。 |
| 55 | 1:1 纸面 | views/ColumnChartView.tsx:296#onClick | setZoom | — | — | — | — | — | — | 剔除：图面缩放（+/- 按钮与输入框共 4 处入口中的直接点击项），并入 chart_render / 导出的 zoom 参数。 |
| 56 | 适应宽度 | views/ColumnChartView.tsx:299#onClick | setZoom,toFixed | — | — | — | — | — | — | 剔除：缩放百分比显示区的点击复位，同一 zoom 参数。 |
| 57 | 打印… | views/ColumnChartView.tsx:303#onClick | askPrint | — | — | — | — | — | — | 剔除：打印必须有人点系统打印对话框：agent 无法代劳，也不该替人确认「出纸」。要纸质版请人在界面上打印，或用 column_chart_export_svg / column_chart_export_png 导出后在系统里打印。 |
| 58 | 适应宽度 | views/ColumnChartView.tsx:306#onClick | exportSvg | column_chart_export_svg | 导出柱状图矢量图（可在浏览器/CAD 里继续编辑）；「柱状图要矢量图」；「导 svg 给做图册的」 | boreholeId?:number；destDir?:string | read | 只写导出文件 | 文件可被 XML 解析且含 svg 根节点；元素数>0 | 已填 |
| 59 | 打印… | views/ColumnChartView.tsx:311#onClick | exportPng | column_chart_export_png | 按导出密度把柱状图转成位图（多页自动加页码）；「柱状图存成 png」；「出个图片版的柱状图」 | boreholeId?:number；destDir?:string；dpi?:number；multiPage?:boolean | read | 只写导出文件 | 文件存在非空、像素方差>0；页数与图面分栏设置一致 | 已填 |

## components/BatchAttachDialog.tsx（9 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 60 | 关闭 | components/BatchAttachDialog.tsx:284#onClick | <inline:关闭> | — | — | — | — | — | — | 剔除：关闭批量挂接对话框，无业务动作。 |
| 61 | 关闭 | components/BatchAttachDialog.tsx:285#onClick | run | batch_attach_commit | 把一批文件按文件名里的孔号自动匹配挂接到对应钻孔（附件存本机数据库、可预览）；未匹配的要么人工指定孔号、要么显式跳过；「把这个文件夹的照片按孔号挂到各孔上」；「这些岩心照片批量关联到对应钻孔」 | dir?:string 或 files?:string[] 二选一必填；depth:number 默认取设置值；maxFiles?:number；manualMap?:{[文件路径]:boreholeId}；skipUnmatched:boolean 默认 false | data | 写 attachments 表并落盘文件；需先 backup_now；未匹配且未 skip 时返回 E_UNMATCHED 并列出清单 | commit 前后 attachment_list 计数增量等于本次挂接数；unmatched 清单在 skipUnmatched=false 时必须阻断写入 | 已填 |
| 62 | 选择文件夹… | components/BatchAttachDialog.tsx:305#onClick | chooseFolder | — | — | — | — | — | — | 剔除：选择整个文件夹（含拖拽入口）。由 dir + depth 入参承担；拖拽只是同一入口的另一种触发方式。 |
| 63 | 选若干文件… | components/BatchAttachDialog.tsx:312#onClick | chooseFiles | — | — | — | — | — | — | 剔除：文件选择器（挑其中几个）。由 batch_attach_preview / batch_attach_commit 的 files 入参承担。 |
| 64 | 清空列表 | components/BatchAttachDialog.tsx:318#onClick | <inline:清空列表> | — | — | — | — | — | — | 剔除：「未匹配的全部跳过」是提交前的范围选择，并入 batch_attach_commit 的 skipUnmatched:boolean（默认 false：有未匹配就要求人工指定或显式跳过）。 |
| 65 | 清空列表 | components/BatchAttachDialog.tsx:321#onClick | setRows | — | — | — | — | — | — | 剔除：「清空列表」清空待处理列表，纯会话状态，无持久副作用。 |
| 66 | 递归深度 | components/BatchAttachDialog.tsx:337#onChange | parseScanDepth,setScan,if,setSetting | — | — | — | — | — | — | 剔除：递归扫描深度的输入框，并入 batch_attach_* 的 depth 入参；其默认值持久化属设置项，由 prefs_update 承担。 |
| 67 | 扫描上限 | components/BatchAttachDialog.tsx:356#onChange | parseScanFiles,setScan,if,setSetting | — | — | — | — | — | — | 剔除：最多扫描文件数的输入框，并入 batch_attach_* 的 maxFiles 入参；默认值同上由 prefs_update 承担。 |
| 68 | 没配上 | components/BatchAttachDialog.tsx:406#onChange | setManual | — | — | — | — | — | — | 剔除：为单个文件人工指定目标孔的下拉框，并入 batch_attach_commit 的 manualMap 入参。 |

## components/Sidebar.tsx（7 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 69 | ＋ 项目 | components/Sidebar.tsx:123#onClick、components/Sidebar.tsx:145#onClick、components/Sidebar.tsx:158#onDoubleClick | setProjectDialog | — | — | — | — | — | — | 剔除：「＋ 项目」与双击项目名同理，只是打开对话框；实际动作由 EntityDialogs 批次的 project_create / project_update 承担。 |
| 70 | ＋ 项目 | components/Sidebar.tsx:134#onClick | startImport | — | — | — | — | — | — | — | 剔除：左栏顶部「导入 Excel 数据」主按钮（重测 Q1=A：导入页签改按钮后的常驻入口）。打开的是**系统文件选择对话框**，agent 没有也不该有文件对话框；导入意图由 import_preview(filePath) 直接承担（与旧导入页按钮同一口径；页签改按钮后视图切换由 ui_navigate 承担，import 是其兼容别名）。菜单「文件→导入」与 Ctrl+I 同为此动作的重复入口。 |
| 71 | ( | components/Sidebar.tsx:157#onClick | selectProject | project_select | 切换当前项目（等价于在左栏点这个项目）；「换到今天开的那个工点」；「切项目到 K12+300」 | projectId:number 必填 | read | 只改界面当前上下文 | 调用后 ui_state 回读 currentProjectId 相等 | 已填 |
| 72 |  | components/Sidebar.tsx:159#onContextMenu | selectProject,projectMenu | — | — | — | — | — | — | 剔除：左栏项目右键菜单容器；动作由 project_save 与 project_delete 承担（同属「补充工具」，无独立按钮）。 |
| 73 |  | components/Sidebar.tsx:180#onClick | selectBorehole | borehole_select | 把当前工作钻孔切换为指定孔（后续各页都以它为目标；等价于在左栏点这个孔）；「切到 ZK5 这个孔」；「把当前孔换成编号 12 的」 | boreholeId:number 必填 | read | 只改界面当前上下文，不改数据 | 调用后 ui_state 回读 currentBoreholeId 相等 | 已填 |
| 74 |  | components/Sidebar.tsx:182#onContextMenu | selectBorehole,boreholeMenu | — | — | — | — | — | — | 剔除：左栏钻孔右键菜单容器；其动作（重命名/改参数、删除）由 borehole_save 与 borehole_delete 承担（两者在「补充工具」清单里登记，因为它们没有独立按钮、只有菜单项）。 |
| 75 | 拖入 .xlsx 即可导入 | components/Sidebar.tsx:206#onClick、components/Sidebar.tsx:181#onDoubleClick | setBoreholeDialog | — | — | — | — | — | — | 剔除：「＋ 新建钻孔」与双击孔名都只是打开新建/编辑对话框；实际动作由 EntityDialogs 批次的 borehole_create / borehole_update 承担，避免出现『打开对话框』这种无后果工具。 |

## views/Borehole3DView.tsx（7 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 76 | 三维模型 | views/Borehole3DView.tsx:498#onClick、views/Borehole3DView.tsx:501#onClick | setMode | — | — | — | — | — | — | 剔除：「三维模型 / 其它模式」切换是视图内部模式选择，已由 ui_navigate 与 borehole3d_* 的 mode 参数覆盖，不单独立工具。 |
| 77 | ( | views/Borehole3DView.tsx:508#onChange | setFocusId | — | — | — | — | — | — | 剔除：三维视图「聚焦哪个孔/全部」的下拉，并入 borehole3d_* 工具的 focus 参数（all 或 boreholeId）。 |
| 78 |  | views/Borehole3DView.tsx:530#onChange | parsePerfHintThreshold,setPerfHint,if,setSetting | — | — | — | — | — | — | 剔除：「性能提示阈值」输入的持久化，属设置项，并入 prefs_update。 |
| 79 |  | views/Borehole3DView.tsx:550#onChange | parseChunkSize,setLoadChunk,if,setSetting | — | — | — | — | — | — | 剔除：「分批加载块大小」输入的持久化，属设置项，并入 prefs_update。 |
| 80 |  | views/Borehole3DView.tsx:590#onClick | exportPng | borehole3d_export_png | 把当前三维视图截图导出成 PNG（所见即所得，含当前旋转视角）；「把这个三维图存成图片」；「截个三维的 png」 | boreholeId?:number；destDir?:string；width?:number；height?:number | read | 只写导出文件 | 文件尺寸与请求一致且非纯白（像素方差>0） | 已填 |
| 81 |  | views/Borehole3DView.tsx:593#onClick | exportDxf | borehole3d_export_dxf | 把当前三维模型导出为 DXF 图纸（可在 CAD 里打开）；「三维的导一份 dxf 给设计院」；「把柱状模型出成 CAD 图」 | boreholeId?:number（不传＝当前孔）；destDir?:string；layers?:string[] | read | 只写导出文件 | 文件存在且非空、可被 DXF 解析器读到 ENTITIES 段；图层数与界面出图参数一致 | 已填 |
| 82 |  | views/Borehole3DView.tsx:614#onClick | if,getState,progressCancel | — | — | — | — | — | — | 剔除：三维加载进度条上的「取消」，只中止一次前台加载任务，无数据副作用；MCP 侧长任务由工具自身超时返回，不做跨进程取消。 |

## views/ReportView.tsx（7 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 83 | 去导入 | views/ReportView.tsx:218#onClick | startImport | — | — | — | — | — | — | 剔除：去导入（空态按钮）。打开的是**系统文件选择对话框**，agent 没有也不该有文件对话框；导入意图由 import_preview(filePath) 直接承担（与旧导入页按钮同一口径；页签改按钮后视图切换由 ui_navigate 承担，import 是其兼容别名）。成果报表空态的引导按钮。 |
| 84 | 每页段数 | views/ReportView.tsx:246#onChange | setSignMode | — | — | — | — | — | — | 剔除：表尾签字栏模式（打印抬头人名 / 全部留空手签）是导出参数，并入 report_export_excel 的 signMode。 |
| 85 | 每页段数 | views/ReportView.tsx:258#onChange | patchRows | — | — | — | — | — | — | 剔除：「每页行数」出图参数的输入框，并入 report_export_excel 的 rowsPerPage 参数（属出图参数，不是独立动作）。 |
| 86 | 刷新 | views/ReportView.tsx:269#onClick | reload | — | — | — | — | — | — | 剔除：并入 segments_refresh（MCP 不需要）。证据同上：report_preview / report_export_excel 每次都重新读分段并重算模型，报表不会读到旧数。 |
| 87 | 打印… | views/ReportView.tsx:273#onClick | askPrint | — | — | — | — | — | — | 剔除：打印必须有人点系统打印对话框（askConfirmAsync + window.print()）：agent 无法代劳，也不该替人确认「出纸」这件事。纸质交付请人在界面上点打印，或用 report_export_excel 导出后在系统里打印。 |
| 88 | 刷新 | views/ReportView.tsx:282#onClick | doExport | report_export_excel | 导出**三工作表正式成果表**（含封面、分段表、签字栏），与统计页那张分布表不是同一个东西；「出正式成果表」；「把报告导出成 Excel 交付」 | scope:'hole'&#124;'project' 必填；boreholeId?:number；destDir?:string；signMode?:'printed'&#124;'blank' 默认 printed | read | 只写导出文件 | 导出文件解析后必须含 3 个工作表，且分段行数与 report_preview 返回一致 | 已填 |
| 89 | 改用本项目范围 | views/ReportView.tsx:301#onClick、views/ReportView.tsx:237#onChange | setScope | — | — | — | — | — | — | 剔除：空态里「改用本项目范围」是报表范围选择，并入 report_preview / report_export_excel 的 scope 参数。 |

## views/settings/cards.tsx（7 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 90 | 比例 | views/settings/cards.tsx:100#onChange | setDraft | — | — | — | — | — | — | 剔除：报表页眉文本输入框，并入 prefs_update 的 report.header 键。 |
| 91 | 比例 | views/settings/cards.tsx:101#onBlur | <inline:比例> | — | — | — | — | — | — | 剔除：报表比例输入框的失焦提交，并入 prefs_update 的 report.scale 键。 |
| 92 | 比例 | views/settings/cards.tsx:102#onKeyDown | if,commit | — | — | — | — | — | — | 剔除：同一个设置输入框的回车提交入口，与失焦提交是同一动作，并入 prefs_update。 |
| 93 | 立即备份… | views/settings/cards.tsx:288#onClick | backup | — | — | — | — | — | — | 剔除：「立即备份…」＝既有工具 backup_now（VACUUM INTO 出一份一致性副本），不重复立工具；写类工具的前置备份也用它。 |
| 94 | 从备份恢复… | views/settings/cards.tsx:291#onClick | restore | backup_restore | 用指定备份整体替换当前工程库（界面「从备份恢复…」），是唯一的整库回滚手段；「回滚到今天早上那个备份」；「用备份把库恢复回去」 | backupPath:string 必填；confirm:string 必填（必须原样传该备份的文件名，防误恢复） | data | 覆盖当前库，当前未备份的改动全部丢失；恢复前后各自动出一份应急备份 | 恢复后 db_health 与 project_list 读数等于该备份时间点；confirm 不符时必须被拒且不改动库文件 | 已填 |
| 95 | 刷新 | views/settings/cards.tsx:292#onClick | refresh | backup_list | 列出本机可用备份（文件名、时间、大小、校验状态）并回读当前库路径；「看看现在有哪些备份」；「最近一次备份是什么时候」 | 无 | read | 无 | backup_now 之后 backup_list 必须多出一条且大小>0 | 已填 |
| 96 | ( | views/settings/cards.tsx:82#onClick、views/settings/cards.tsx:113#onClick | setFontScale | — | — | — | — | — | — | 剔除：界面字号档位切换（2 处入口）。属设置项，并入 prefs_update 的 ui.fontScale 键（agent 改它没意义，但为覆盖完整所以登记）。 |

## components/AttachmentDialog.tsx（6 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 97 | 关闭 | components/AttachmentDialog.tsx:298#onClick | addMany | attachment_add | 给指定钻孔添加一个或多个附件文件（岩心照片、扫描图等），存入本机数据库并可预览；「给这个孔加两张照片」；「把这几张岩心照片传到 ZK3 上」 | boreholeId:number 必填；files:string[] 必填（≥1）；kind?:string 默认按扩展名推断 | data | 写 attachments 表与本机文件副本；需先 backup_now | add 后 attachment_list(boreholeId) 条数增加且新记录的 size/哈希与源文件一致 | 已填 |
| 98 | 关闭 | components/AttachmentDialog.tsx:301#onClick | <inline:关闭> | — | — | — | — | — | — | 剔除：关闭附件对话框，无业务动作。 |
| 99 | 操作 | components/AttachmentDialog.tsx:337#onContextMenu | rowMenu | — | — | — | — | — | — | 剔除：行右键菜单本身只是入口容器，其动作已由 attachment_read / attachment_remove 承担，双击行同理。 |
| 100 | 操作 | components/AttachmentDialog.tsx:351#onClick、components/AttachmentDialog.tsx:338#onDoubleClick | openPreview | attachment_read | 取回某条附件的原始数据或图片预览（对应界面点附件名 / 双击行）；「看看这张照片」；「把那个附件原文件给我」 | attachmentId:number 必填；asDataUrl?:boolean 默认 true | read | 无 | 返回字节哈希与 attachment_list 中记录的 size/hash 一致 | 已填 |
| 101 | 加载中… | components/AttachmentDialog.tsx:358#onClick | removeOne | attachment_remove | 删除一条附件记录及其本机文件副本（对应界面行内「删除」）；「把这张照片删掉」；「这个附件不要了」 | attachmentId:number 必填 | data | 不可逆删除；需先 backup_now（回滚只能靠备份恢复） | remove 后 attachment_list 不再包含该 id；未备份时必须返回 E_BACKUP_REQUIRED | 已填 |
| 102 | 加载中… | components/AttachmentDialog.tsx:373#onClick | setPreview | — | — | — | — | — | — | 剔除：点大图遮罩关闭预览（setPreview(null)），纯界面状态。 |

## components/EntityDialogs.tsx（6 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 103 |  | components/EntityDialogs.tsx:106#onChange | setDraft,num | — | — | — | — | — | — | 剔除：项目表单里数值型字段（如洞轴线方位角）的数字解析输入，同样并入 project_save 的 fields。 |
| 104 | 保存 | components/EntityDialogs.tsx:207#onClick | submit | borehole_save | 新建钻孔或修改已有钻孔（孔号、孔口高程、坐标、方位/倾角、孔径等）。校验不过（孔号缺失或重复）直接拒绝并说明原因；「新建一个孔号 ZK12，孔口高程 358.6」；「把 ZK3 的倾角改成 90 度」 | projectId:number 必填；boreholeId?:number（不传＝新建）；fields:{number:string, collarElev?:number, x?,y?,azimuth?,dip?,diameter?,...} 至少 number | data | 写 boreholes 表；新建会让后续统计/报表范围变化；需先 backup_now | 保存后 borehole_list(projectId) 出现新孔或字段更新；孔号重复时必须返回结构化拒绝 | 已填 |
| 105 | 取消 | components/EntityDialogs.tsx:215#onChange、components/EntityDialogs.tsx:218#onChange、components/EntityDialogs.tsx:226#onChange、components/EntityDialogs.tsx:231#onChange、components/EntityDialogs.tsx:234#onChange、components/EntityDialogs.tsx:237#onChange、components/EntityDialogs.tsx:240#onChange、components/EntityDialogs.tsx:243#onChange、components/EntityDialogs.tsx:246#onChange、components/EntityDialogs.tsx:249#onChange | set | — | — | — | — | — | — | 剔除：钻孔表单各字段输入框的受控 onChange（10 处入口：孔号、孔口高程、坐标、方位、倾角、孔径等）。值由 borehole_save 的 fields 入参承载，输入过程本身不是动作。 |
| 106 | 取消 | components/EntityDialogs.tsx:63#onClick、components/EntityDialogs.tsx:206#onClick | <inline:取消> | — | — | — | — | — | — | 剔除：项目/钻孔对话框的「取消」，只关窗不落库；MCP 侧不调用即等效。 |
| 107 | 取消 | components/EntityDialogs.tsx:67#onClick | void,async,saveProject,toast,onClose | project_save | 新建项目或修改项目名称/编号/地点/施工单位/洞轴线方位等项目属性（对应对话框「保存」；写库失败必须显式报错，不许静默）；「新建一个叫 K12+300 工点的项目」；「把项目名改成大桥左岸」 | projectId?:number（不传＝新建）；fields:{name:string, code?, location?, contractor?, cave_axis_azimuth?, ...} 至少 name | data | 写 projects 表；改名不影响已有钻孔归属；需先 backup_now | 保存后 project_list 回读字段一致；name 为空时必须被拒且不改库 | 已填 |
| 108 | 保存 | components/EntityDialogs.tsx:88#onChange、components/EntityDialogs.tsx:93#onChange、components/EntityDialogs.tsx:97#onChange、components/EntityDialogs.tsx:111#onChange、components/EntityDialogs.tsx:114#onChange、components/EntityDialogs.tsx:117#onChange | setDraft | — | — | — | — | — | — | 剔除：项目表单字段输入框（名称、编号、地点、施工单位、洞轴线方位等 6 处入口）。值由 project_save 的 fields 入参承载。 |

## components/ui.tsx（6 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 109 |  | components/ui.tsx:236#onClick | close | — | — | — | — | — | — | 剔除：通用确认弹窗的「取消」按钮（close(false)），本身无业务动作；MCP 侧不调用工具即为取消。 |
| 110 |  | components/ui.tsx:239#onClick | close,onConfirm | — | — | — | — | — | — | 剔除：通用确认弹窗的「确定」按钮，只是把布尔结果回传给调用方；真正的动作由各业务工具自己承担，立成工具会出现空洞的 confirm。 |
| 111 |  | components/ui.tsx:322#onClick | setState | — | — | — | — | — | — | 剔除：按钮内部 pending 状态收尾并执行传入的 action，属组件实现细节，不是独立动作。 |
| 112 |  | components/ui.tsx:361#onClick | onChange | — | — | — | — | — | — | 剔除：通用 Tab 组件的页签切换（各页内部页签），语义已由各视图自己的工具参数或 ui_navigate 覆盖，通用组件不单独对外暴露。 |
| 113 | ( | components/ui.tsx:475#onClick | dismiss | — | — | — | — | — | — | 剔除：关闭一条 toast 提示，纯界面反馈，无副作用。 |
| 114 | 清零 | components/ui.tsx:530#onClick | resetRenderCounter,setN | — | — | — | — | — | — | 剔除：开发期的渲染计数器重置（DevRenderCounter），只在开发构建出现，不是用户功能，不对外。 |

## views/SegmentsView.tsx（6 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 115 | 去导入 | views/SegmentsView.tsx:376#onClick | startImport | — | — | — | — | — | — | 剔除：去导入（空态按钮）。打开的是**系统文件选择对话框**，agent 没有也不该有文件对话框；导入意图由 import_preview(filePath) 直接承担（与旧导入页按钮同一口径；页签改按钮后视图切换由 ui_navigate 承担，import 是其兼容别名）。分段页空态的引导按钮。 |
| 116 | 去导入 | views/SegmentsView.tsx:387#onClick | save | segment_save_edits | 提交当前分段编辑（等价界面「保存」/Ctrl+S）：把待保存的分段改动写库并重算所属孔；「把刚才改的分段保存」；「提交这些修改并重算」 | changes:{segments:[{id,fields}]} 必填；note?:string | data | 写库 + 重算 + 审计；需先 backup_now | 写后 segments_get 回读断言字段生效；logs_read 出现对应审计行 | 已填 |
| 117 |  | views/SegmentsView.tsx:393#onClick | setBatchOpen | — | — | — | — | — | — | 剔除：只负责打开「批量应用」对话框（界面状态）。MCP 直接调用 segment_batch_apply 即完成同一意图，无需先『打开对话框』。 |
| 118 |  | views/SegmentsView.tsx:401#onClick | mergeSelected | segment_merge | 把相邻的多个分段并成一段，只改分段边界，原始回次数据不动（对应界面「合并勾选」）；「把这两段合成一段」；「这几段别分开了，并起来」 | segmentIds:number[] 必填（≥2 且必须相邻） | data | 删除多余分段行、保留段边界外扩；触发所属孔重算；需先 backup_now | segments_get 断言合并后段数减 N-1、深度区间覆盖不变；原始回次表行数不变 | 已填 |
| 119 | 只看未分类 | views/SegmentsView.tsx:406#onChange | setOnlyMissing | — | — | — | — | — | — | 剔除：「只看未分类」是个筛选开关，并入既有只读工具 segments_get 的 onlyMissing 参数，不再单独开一个工具（否则会出现两个语义几乎相同的工具让 agent 挑错）。 |
| 120 |  | views/SegmentsView.tsx:446#onChange | setSelected,Set,selectAllFilteredIds | — | — | — | — | — | — | 剔除：表格勾选/全选的状态设置。MCP 侧没有『勾选』这个中间态——意图直接体现在工具的 segmentIds 入参里；保留成工具会让 agent 必须先『全选』再操作，反而更容易出错。 |

## views/StatsView.tsx（6 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 121 | ); return ( | views/StatsView.tsx:257#onContextMenu | preventDefault,showContextMenu,exportExcel,exportCsv | — | — | — | — | — | — | 剔除：统计表工具条的右键菜单容器，其两项动作就是 stats_export_excel 与 stats_export_csv，不单独立工具。 |
| 122 | 本孔 | views/StatsView.tsx:266#onClick、views/StatsView.tsx:269#onClick | switchTo | — | — | — | — | — | — | 剔除：「本孔 / 全项目」范围切换是查询条件，并入 stats_get / stats_export_* 的 scope 参数；保留成工具会出现『先切范围再导出』这种两步易错的用法。 |
| 123 |  | views/StatsView.tsx:286#onChange | parseHintHoles,setHintHoles,if,setSetting | — | — | — | — | — | — | 剔除：「提示孔数」输入的持久化，属设置项，统一并入 prefs_update（见 SettingsView 批次），不在统计工具里塞 setter。 |
| 124 | 导出 CSV | views/StatsView.tsx:294#onClick | loadProject | — | — | — | — | — | — | 剔除：并入 segments_refresh（MCP 不需要）。证据同上：统计数字由 Rust 数据工具直查 SQLite 得出，不受界面缓存影响；该动作只刷新统计页画面。 |
| 125 | 导出 CSV | views/StatsView.tsx:298#onClick | exportCsv | stats_export_csv | 把当前统计结果导出成 CSV（岩性/完整性/发育程度等分布）；「统计结果导个 csv」；「把这些分布数据导出成表格文件」 | scope:'hole'&#124;'project' 必填；boreholeId?:number（scope=hole 时必填）；destDir?:string | read | 只写导出文件 | 导出行数与 stats_get 同参数返回的分组数一致 | 已填 |
| 126 | 导出 CSV | views/StatsView.tsx:299#onClick | exportExcel | stats_export_excel | 导出**成果表 Excel**（正式交付用的那张表，含页眉与判定列）；「导出成果表」；「把成果表打成 Excel 给我」 | scope:'hole'&#124;'project' 必填；boreholeId?:number；destDir?:string；withCharts?:boolean 默认 false | read | 只写导出文件 | 生成的 xlsx 能被解析，且工作表名与列头与界面预览口径一致（复用既有导出函数，不重写） | 已填 |

## views/settings/JudgmentSections.tsx（5 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 127 | 组数（参与匹配） | views/settings/JudgmentSections.tsx:119#onContextMenu | rowMenu |  |  |  |  |  |  | 剔除：判级表行右键（上移/下移/删除）——判级表编辑同族红线；随组件化搬移，原 SettingsView::rowMenu 理由平移。 |
| 128 | 行右键：上移 / 下移 / 删除。 | views/settings/JudgmentSections.tsx:125#onChange、views/settings/JudgmentSections.tsx:133#onChange、views/settings/JudgmentSections.tsx:139#onChange、views/settings/JudgmentSections.tsx:145#onChange | patchCriterion |  |  |  |  |  |  | 剔除：表 F.0.4 单元格编辑——判定阈值/判级表只有读出口（thresholds_get / classification_table_get），写入永远只在界面由人做；随组件化搬移，理由平移。 |
| 129 | 判定阈值 | views/settings/JudgmentSections.tsx:45#onChange、views/settings/JudgmentSections.tsx:53#onChange、views/settings/JudgmentSections.tsx:61#onChange、views/settings/JudgmentSections.tsx:72#onChange、views/settings/JudgmentSections.tsx:80#onChange | patchThresholds |  |  |  |  |  |  | 剔除：判定阈值编辑——同上，判定口径文件任何档改不动（applyConfig 永不成工具，E_READONLY_SETTING 白名单守着）；随组件化搬移。 |
| 130 | 添加行 | views/settings/JudgmentSections.tsx:91#onClick | <inline:添加行> |  |  |  |  |  |  | 剔除：表 F.0.4 添加判级行——判定配置只读红线同族；随组件化搬入，原 SettingsView 同名入口的剔除理由平移。 |
| 131 | 恢复默认 | views/settings/JudgmentSections.tsx:94#onClick | <inline:恢复默认> |  |  |  |  |  |  | 剔除：表 F.0.4 整表恢复默认——判定配置任何档都不对 agent 开放写口（与阈值族同口径，见 6.3 红线）；随组件化从 SettingsView 搬入，沿用原剔除理由。 |

## components/AiAccessCard.tsx（4 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 132 | ( | components/AiAccessCard.tsx:112#onClick、components/AiAccessCard.tsx:139#onClick | setPending | — | — | — | — | — | — | 剔除：权限档二次确认弹窗的「取消」，随权限档切换一起排除在 MCP 之外。 |
| 133 |  | components/AiAccessCard.tsx:131#onClick | setPending,setMode | — | — | — | — | — | — | 剔除：**权限档切换（确定切换）**：整套设计里最关键的人类独占控制。任何情况下都不能成为 MCP 工具，否则等于 agent 可自我提权；tools/list 里出现 mode_set 类名字会被 C2 判据直接判红。 |
| 134 | ( | components/AiAccessCard.tsx:52#onClick | setClientId |  |  |  |  |  |  | 剔除：说明书客户端选择按钮——展示层页签状态（切换显示哪段配置文本），无业务副作用。 |
| 135 | 剪贴板不可用：请在上面文本框里手动全选复制 | components/AiAccessCard.tsx:74#onClick、components/AiAccessCard.tsx:81#onClick | copy |  |  |  |  |  |  | 剔除：说明书配置片段「复制到剪贴板」按钮——纯前端便捷；AI 侧本来就按 docs/AI接入说明书.md 自己写配置，不需要也不能由 agent 操作人机的剪贴板。 |

## views/segments/dialogs.tsx（4 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 136 | 应用 | views/segments/dialogs.tsx:171#onClick | <inline:应用> | — | — | — | — | — | — | 剔除：并入 segment_save_edits。证据：界面对话框的「应用」= 对一批 segmentIds 写同一组显式给了值的字段，等价于把同一组 fields 展开成多条 writes 交给 segment_save_edits。差异如实记录：对话框的 dryRun（先看不写）在 MCP 侧的等价做法是先用只读工具读回这些段、比对后再写，不再单开一条工具。 |
| 137 | 取消 | views/segments/dialogs.tsx:179#onChange、views/segments/dialogs.tsx:182#onChange、views/segments/dialogs.tsx:185#onChange、views/segments/dialogs.tsx:188#onChange、views/segments/dialogs.tsx:193#onChange、views/segments/dialogs.tsx:203#onChange | set | — | — | — | — | — | — | 剔除：批量应用对话框里各下拉框的字段选择器（6 处入口）。参数收集过程，不是动作；其语义由 segment_batch_apply 的 fields 入参承担。 |
| 138 | 取消 | views/segments/dialogs.tsx:75#onClick、views/segments/dialogs.tsx:78#onClick、views/segments/dialogs.tsx:170#onClick | <inline:取消> | — | — | — | — | — | — | 剔除：对话框「取消」按钮（拆分弹窗）。MCP 侧没有对话框，取消就等于不调用 segment_split；保留成工具只会让 agent 多点一次空操作。 |
| 139 | 拆分深度（m） | views/segments/dialogs.tsx:95#onChange | onDepthText | — | — | — | — | — | — | 剔除：拆分深度输入框的受控 onChange，本身不产生业务动作；其语义由 segment_split 的 depth 入参承担。 |

## components/SegmentEditRow.tsx（3 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 140 |  | components/SegmentEditRow.tsx:156#onContextMenu | preventDefault,showContextMenu,onApplyAll,onDiscard,onSplit,onMergeWithNext | — | — | — | — | — | — | 剔除：分段行右键菜单容器。四个真实动作分别由 integrity_apply_all（全部采用自动判级）、integrity_discard（丢弃人工改动）、segment_split（按指定深度拆段）、segment_merge（与下一段合并）承担，本条只登记入口不重复立工具。 |
| 141 |  | components/SegmentEditRow.tsx:188#onChange | onToggleSelect | — | — | — | — | — | — | 剔除：表格行勾选状态，MCP 侧由目标工具的 segmentIds 入参表达。 |
| 142 |  | components/SegmentEditRow.tsx:202#onChange、components/SegmentEditRow.tsx:225#onChange、components/SegmentEditRow.tsx:233#onChange、components/SegmentEditRow.tsx:241#onChange、components/SegmentEditRow.tsx:249#onChange、components/SegmentEditRow.tsx:257#onChange、components/SegmentEditRow.tsx:272#onChange | onPatch | — | — | — | — | — | — | 剔除：并入 segment_save_edits。证据：注册表 segment_save_edits 调 store.saveSegmentEdits(writes)，writes 为数组——单段改一个或多个字段（含把完整性从人工覆盖改回自动判级）就是长度为 1 的数组，字段与验证口径完全一致，不需要第二个入口。 |

## views/columnChart/ChartParamsDialog.tsx（3 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 143 | ); return ( | views/columnChart/ChartParamsDialog.tsx:32#onChange | onPatch | — | — | — | — | — | — | 剔除：出图参数对话框里的数值输入（字号、栏宽、边距等），并入 chart_params_update 的 fields 入参。 |
| 144 | 恢复默认 | views/columnChart/ChartParamsDialog.tsx:45#onClick | <inline:恢复默认> | — | — | — | — | — | — | 剔除：出图参数对话框的「恢复默认」，并入 chart_params_update 的 reset:true（出图参数不是判定口径，允许改，但不单开工具）。 |
| 145 | 完成 | views/columnChart/ChartParamsDialog.tsx:46#onClick | <inline:完成> | — | — | — | — | — | — | 剔除：出图参数对话框的「完成」只是关窗，参数已即时生效；MCP 侧 chart_params_update 直接写参数。 |

## views/section/PlanPane.tsx（3 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 146 | ( | views/section/PlanPane.tsx:45#onClick | <inline:(> | — | — | — | — | — | — | 剔除：平面图上的取点点击（画剖面线时逐个落点）。鼠标坐标不适合 MCP，已抽象为 section_line_save 的 points:[[x,y],...] 入参，agent 一次给全折点即可。 |
| 147 | 删除这条线 | views/section/PlanPane.tsx:71#onChange | onLineName | — | — | — | — | — | — | 剔除：剖面线命名输入框，并入 section_save 的 name 入参。 |
| 148 | 删除这条线 | views/section/PlanPane.tsx:74#onClick | <inline:删除这条线> | section_line_delete | 删除一条剖面线（及其关联界线引用）；「这条剖面不要了」；「删掉第二条剖面线」 | lineId:number 必填；confirm:string 必填（原样传剖面线名，防误删） | data | 连带影响其出图；需先 backup_now | confirm 不符必须被拒；删除后 section_list 不含该线 | 已填 |

## views/settings/fields.tsx（3 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 149 |  | views/settings/fields.tsx:29#onChange、views/settings/fields.tsx:69#onChange | setV | — | — | — | — | — | — | 剔除：通用数值输入框的受控 onChange（2 处入口），提交时才生效，提交语义已并入 prefs_update。 |
| 150 |  | views/settings/fields.tsx:30#onBlur、views/settings/fields.tsx:70#onBlur | onCommit | — | — | — | — | — | — | 剔除：数值型设置项失焦时的提交，并入 prefs_update（按 key 做类型与范围校验）。 |
| 151 |  | views/settings/fields.tsx:31#onKeyDown、views/settings/fields.tsx:71#onKeyDown | if,onCommit | — | — | — | — | — | — | 剔除：数值型设置项的回车提交入口，并入 prefs_update。 |

## views/SettingsView.tsx（3 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 152 |  | views/SettingsView.tsx:181#onContextMenu | preventDefault,showContextMenu,setDraft,defaultIntegrityCriteria,defaultThresholds | — | — | — | — | — | — | 剔除：设置页右键菜单里的「恢复默认判级表 / 恢复默认阈值」。恢复默认同样是改判定口径，属禁改范围，不暴露给 MCP。 |
| 153 | ( | views/SettingsView.tsx:208#onClick | setSection |  |  |  |  |  |  | 剔除：设置页四分区导航（显示/数据/AI 接入/判定）——纯展示层分组，agent 侧由 ui_navigate 的 settings 页级入口覆盖，分区不外开。 |
| 154 |  | views/SettingsView.tsx:247#onClick、views/SettingsView.tsx:251#onClick | <inline:onClick> |  |  |  |  |  |  | 剔除：设置页组内子标签条的切换按钮——与既有「切到某视图」同一动作（ui_navigate 已覆盖页级），子条只是页签合并后的呈现层，不新增界面动作。 |

## views/RunStatsView.tsx（2 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 155 | 载入中…（旧数据先留着显示，不闪白） | views/RunStatsView.tsx:57#onClick | setFilterRun | — | — | — | — | — | — | 剔除：「只看回次 N ✕」这个筛选标签的取消（置 null），并入 run_stats_get 的 runNo 参数（不传＝全部回次）。 |
| 156 |  | views/RunStatsView.tsx:88#onContextMenu | rowMenu | — | — | — | — | — | — | 剔除：回次行右键菜单本身只是入口，唯一动作是「只看该回次」，已由 run_stats_get 的 runNo 参数承担。 |

## views/section/BoundaryTable.tsx（2 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 157 |  | views/section/BoundaryTable.tsx:35#onClick | onEdit | — | — | — | — | — | — | 剔除：「改这条」进入既有界线的编辑态，编辑成果由 section_save(kind:'boundary', lineId) 表达，不单开编辑态工具。 |
| 158 |  | views/section/BoundaryTable.tsx:38#onClick | onRemove | section_boundary_delete | 删除一条人工圈定的地质界线；「这条界线删掉」；「刚才圈的界线不要了」 | boundaryId:number 必填 | data | 删除后剖面图随之变化；需先 backup_now | 删除后 section_list 不再包含该 id；其它界线点数不变 | 已填 |

## views/section/SectionCanvas.tsx（2 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 159 |  | views/section/SectionCanvas.tsx:108#onClick | stopPropagation,onPickBoundary | — | — | — | — | — | — | 剔除：图上界线标签处的编辑入口，与表格里「改这条」是同一动作（editBoundary），不重复立工具。 |
| 160 | ( | views/section/SectionCanvas.tsx:39#onClick | <inline:(> | — | — | — | — | — | — | 剔除：剖面图上的圈线取点（人工圈定地质界线）。同理并入 section_boundary_save 的 points 入参。 |

## views/settings/RegradePromptDialog.tsx（2 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 161 | 暂不重算 | views/settings/RegradePromptDialog.tsx:31#onClick | <inline:暂不重算> | — | — | — | — | — | — | 剔除：「改动影响判级，是否重算」对话框的「暂不重算」＝不调 recompute。recompute 工具本身带 scope 参数，无需保留这个取消入口。 |
| 162 | 重算本孔 | views/settings/RegradePromptDialog.tsx:32#onClick、views/settings/RegradePromptDialog.tsx:37#onClick | onPick | recompute | 按判定口径重算分段等级：可只重算本孔，也可重算整个项目（对应「重算本孔 / 重算本项目」）；「改完阈值口径了，整个项目重算一遍」；「只把这个孔的等级重算」 | scope:'hole'&#124;'project' 必填；boreholeId?:number（scope=hole 必填） | data | 批量改写 segments.level；需先 backup_now；重算期间界面只读 | 重算前后 stats_get 的等级分布必须变化，且变化值与引擎按当前判级表算出的结果一致（与黄金哈希同一口径，不新写判定逻辑） | 已填 |

## views/ManualView.tsx（1 条）

| #   | 就近文案 | 入口（文件:行#事件） | 被调函数 | 工具名 | 语义与口语说法 | 入参 | 档 | 副作用 | 验证方式 | 状态 |
| --- | -------- | -------------------- | -------- | ------ | -------------- | ---- | -- | ------ | -------- | ---- |
| 163 | ( | views/ManualView.tsx:22#onClick | setChapterKey | — | — | — | — | — | — | — | — | 剔除：内置说明书左侧章节目录的纯展示切换（选中态变更），读文档内容不是界面控制动作，MCP 侧无对应工具必要。 |

## 补充工具（无独立按钮，仅右键菜单或内部调用可达）

| 工具名               | 语义                                                                                                                                                                                                                                     | 口语说法                                                             | 入参                                                                                                                                   | 档   | 副作用                                                                                     | 验证方式                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| project_delete       | 删除整个项目及其下属钻孔、回次、分段、附件（左栏项目右键菜单，无独立按钮）                                                                                                                                                               | 「把这个工点删掉」；「删了刚才建的那个空项目」                       | projectId:number 必填；confirm:string 必填（必须原样传项目名，防误删）                                                                 | data | 级联删除且不可逆；需先 backup_now，回滚只能靠备份恢复                                      | 未带 confirm 或名称不符时必须被拒；删除后 project_list 不再包含该 id，其它项目读数不变                                                                    |
| borehole_delete      | 删除一个钻孔及其回次、分段、附件（左栏钻孔右键菜单）                                                                                                                                                                                     | 「ZK7 打错了，删掉」；「把这个废孔删了」                             | boreholeId:number 必填；confirm:string 必填（必须原样传孔号）                                                                          | data | 级联删除不可逆；需先 backup_now                                                            | 孔号不符必须被拒；删除后 borehole_list 不含该孔，同项目其它孔的分段计数不变                                                                               |
| integrity_apply_all  | 把当前孔所有分段的人工判级全部清掉，恢复按判定口径自动判级（分段行右键菜单「全部采用自动判级」）                                                                                                                                         | 「这孔别人工判了，全部恢复自动」；「把人工改的等级都撤销」           | boreholeId:number 必填                                                                                                                 | data | 批量清空 override 并重算；需先 backup_now                                                  | 调用后 segments_get 断言该孔 override 全为 null 且等级等于引擎判定值                                                                                      |
| integrity_discard    | 丢弃当前孔尚未保存的分段改动（分段行右键菜单「放弃修改」）                                                                                                                                                                               | 「刚才那些改动不要了」；「回滚到没改之前的样子」                     | boreholeId:number 必填                                                                                                                 | data | 只影响未提交（dirty）的内存改动，不写库；无需备份                                          | 先 segment_patch 不提交，再 integrity_discard，segments_get 必须仍是原值                                                                                  |
| segment_split        | 在指定深度把一段拆成两段（分段行右键菜单「拆分」，拆分点必须落在该段内）                                                                                                                                                                 | 「在 12.5 米这里把这段切开」；「这段太长了，中间拆一下」             | segmentId:number 必填；depth:number 必填（须在该段深度区间内）                                                                         | data | 新增一行分段并调整边界，触发所属孔重算；需先 backup_now                                    | 拆分后段数 +1、两段深度并集等于原段区间；depth 越界必须被拒                                                                                               |
| batch_import_preview | 对一批 Excel 逐孔体检（孔号匹配、阻断项、批次内孔号重复冲突），只出报告不写库                                                                                                                                                            | 「先看看这批表哪些有问题再决定导不导」；「批量体检一下这个文件夹」   | files:string[] 或 dir:string 二选一；depth?:number                                                                                     | read | 无写库                                                                                     | 返回的 eligible/blocked/conflict 计数与逐个 import_preview 结果一致                                                                                       |
| batch_attach_preview | 按目录与递归深度扫描待挂接文件并预演孔号匹配结果（哪个文件对上哪个孔、哪些未匹配）                                                                                                                                                       | 「先看看这个文件夹的照片能对上哪些孔」；「预演一下批量挂接，别真写」 | dir:string 必填；depth:number 默认取设置；maxFiles?:number                                                                             | read | 无写库                                                                                     | matched/unmatched 列表与随后 batch_attach_commit 实际挂接与跳过数一致                                                                                     |
| prefs_update         | 改**界面偏好**（实际实现比原设想收窄：只认 reportRowsPerPage / sectionRadius / statsHintHoles 三个键）。收窄是有意的——不做「任意 key 写入」，因为 store 里 applyConfig() 会把含判定阈值的整套规格配置写库，开放 key 等于开出改口径的后门 | 「报表每页改成 30 段」；「剖面里孔的显示半径改成 6 米」              | key:'reportRowsPerPage'&#124;'sectionRadius'&#124;'statsHintHoles' 必填；value:string&#124;number 必填（用界面同款解析函数校验后落库） | data | 写一条本地设置；需已成功备份；判定阈值、判级表 F.0.4、F0.2 定名规则一律 E_READONLY_SETTING | 写后 ui_state / prefs 回读一致；逐个试 threshold.rqd、classificationTable、f02Rules、config、applyConfig 必须全部被拒，且断言 setSetting 调用次数没有增加 |
| ui_state             | 读取界面当前状态（当前项目/当前钻孔/当前视图/是否有未保存改动/统计范围），供 agent 确认操作真的生效                                                                                                                                      | 「现在界面上停在哪个孔」；「刚才那步在界面上生效了吗」               | 无                                                                                                                                     | read | 无                                                                                         | 每个控制类工具的 verify 都依赖它回读；调用返回字段齐全且与实际界面一致                                                                                    |
