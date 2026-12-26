; RockCore · Tauri NSIS 安装/卸载钩子
; 由 app/src-tauri/tauri.conf.json → bundle.windows.nsis.installerHooks 引入。
; 编码 UTF-8（tauri bundler 以 -INPUTCHARSET UTF8 调 makensis）。
;
; 为什么需要它：
;   1) 数据库 rockcore.db 是运行期写进安装目录的，不在安装清单里 —— 默认卸载不会删它，
;      卸载后会留下数据与目录（不是纯净卸载）。
;   2) 默认模板只有勾选「删除应用数据」才清 %APPDATA% / %LOCALAPPDATA% 下的应用目录，
;      不勾就一直留着（含 WebView2 缓存）。
;   3) 卸载前必须先提醒用户备份数据（文件 → 备份数据库…），取消就中止卸载。
; 升级（安装器以 /UPDATE 调旧卸载器，$UpdateMode = 1）时一律不清理数据，避免升级丢数据。
;
; 4) 2026-12-26 用户裁定：软件与数据统一只落 **C:\software\RockCore**。
;    tauri 的 NSIS 模板把 `InstallDir` 写死在模板第 83 行（我们 include 的 hooks 在它**之前**，
;    directive"最后声明生效"轮不到我们；schema 也没有 installDir 配置项），页回调
;    MUI_PAGE_CUSTOMFUNCTION_PRE 也被模板逐页写死——所以用两个**运行时**钩子兜底：
;    `.onVerifyInstDir`（GUI 装：点[安装]离开目录页时纠正）+ `NSIS_HOOK_PREINSTALL`
;    （静默 /S 装：Section 内、写文件之前强制）。两条合起来：GUI 与静默的结果都必是 C:\software\RockCore。

!define RC_DATA_ROOT "C:\software\RockCore"

; 目录页确认时纠正默认值（NSIS 核心回调；模板未定义，无冲突；静默模式不走这里，见 PREINSTALL 兜底）
Function .onVerifyInstDir
  StrCpy $INSTDIR "${RC_DATA_ROOT}"
FunctionEnd

; 无论 GUI 还是静默、无论 /D 传了什么，主安装 Section 开头一律钉死到裁定位置。
; 注意：模板在 hook 之前有一行 SetOutPath $INSTDIR，这里改完必须重设一次，
; 不然前面的输出目录还指着模板默认值。
!macro NSIS_HOOK_PREINSTALL
  StrCpy $INSTDIR "${RC_DATA_ROOT}"
  SetOutPath "$INSTDIR"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "卸载前请先备份数据：打开 RockCore → 菜单「文件 → 备份数据库…」另存一份。$\r$\n$\r$\n继续卸载会删除本软件的全部程序与数据（C:\software\RockCore 整个目录：数据库、日志、热更运行时、WebView2 缓存），删除后无法恢复。$\r$\n$\r$\n确定继续卸载吗？" /SD IDYES IDYES rockcore_uninstall_go IDNO rockcore_uninstall_stop
    rockcore_uninstall_stop:
      Abort
    rockcore_uninstall_go:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; (a) 数据根清理：2026-12-26 起安装目录与数据根同为 C:\software\RockCore。
    ;     运行期写出来的 web\、logs\、code-snapshots\、mcp-backups\ 等**不在卸载清单里**，
    ;     旧写法 `RMDir`（仅空目录才删）正是残留出口——整目录 /r 删掉才是"卸载即清空"。
    ;     若有人用 /D 把程序装到别处：那目录只删运行期已知数据文件（保留他人其它文件的谨慎），
    ;     而数据根 C:\software\RockCore 无论装在哪都归本软件独占，永远整根删。
    Delete "$INSTDIR\rockcore.db*"
    Delete "$INSTDIR\.rockcore-write-test"
    ${If} "$INSTDIR" == "${RC_DATA_ROOT}"
      RMDir /r "${RC_DATA_ROOT}"
    ${Else}
      RMDir /r "${RC_DATA_ROOT}"
      Delete "$INSTDIR\mcp-bridge.json"
      Delete "$INSTDIR\mcp-policy.json"
      Delete "$INSTDIR\mcp-audit.jsonl"
      RMDir /r "$INSTDIR\web"
      RMDir /r "$INSTDIR\web-backups"
      RMDir /r "$INSTDIR\logs"
      RMDir "$INSTDIR"
    ${EndIf}

    ; (b) 应用数据目录：%APPDATA% 下的 app_config（设置 / 旧版库回退位置）
    ;     与 %LOCALAPPDATA% 下的 WebView2 缓存目录
    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"

    ; (c) 安装信息注册表（默认模板只在勾选"删除应用数据"时才清；这里统一清）
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ${EndIf}
!macroend
