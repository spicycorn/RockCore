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

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "卸载前请先备份数据：打开 RockCore → 菜单「文件 → 备份数据库…」另存一份。$\r$\n$\r$\n继续卸载会删除本软件的全部程序与数据（安装目录里的 rockcore.db、应用数据目录与 WebView2 缓存），删除后无法恢复。$\r$\n$\r$\n确定继续卸载吗？" /SD IDYES IDYES rockcore_uninstall_go IDNO rockcore_uninstall_stop
    rockcore_uninstall_stop:
      Abort
    rockcore_uninstall_go:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; (a) 安装目录里运行期留下的数据文件（数据库 + WAL/SHM + 恢复过程留下的 pending/pre-restore/bak）
    Delete "$INSTDIR\rockcore.db*"
    Delete "$INSTDIR\.rockcore-write-test"
    RMDir "$INSTDIR"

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
