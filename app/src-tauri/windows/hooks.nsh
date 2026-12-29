; RockCore · Tauri NSIS 安装/卸载钩子
; 由 app/src-tauri/tauri.conf.json → bundle.windows.nsis.installerHooks 引入。
; 编码 UTF-8（tauri bundler 以 -INPUTCHARSET UTF8 调 makensis）。
;
; 口径（用户 2026-12-28 裁定）：安装目录由用户自选，数据根跟随安装目录。
; 本文件只做三件事：
;   1) 装完在安装目录写 .rc-installed 标记——运行期据此认定"装机版"，数据就落本目录
;      （没有标记的 exe 视为开发态，数据走 %APPDATA% 兜底，不会把数据写进构建缓存）；
;   2) 卸载前提醒备份，升级（$UpdateMode=1）时一律不清理；
;   3) 卸载后清掉**运行期写出来、不在安装清单里**的自家产物，目录只剩空壳时才删目录——
;      用户选了既有目录时，别人的文件绝不误伤。

!macro NSIS_HOOK_POSTINSTALL
  ; 装机标记（与 src-tauri/src/data.rs 的 INSTALL_MARK 同名同义）
  FileOpen $0 "$INSTDIR\.rc-installed" w
  FileWrite $0 "installed$\r$\n"
  FileClose $0

  ; DSH 配置包里的 exe 路径只有安装那一刻才知道：按真实安装目录重写随包模板。
  ; 行内容与 resources/mcp-dsh-bundle/cordis.patch.yml 逐行对应（唯一差异是 $INSTDIR
  ; 顶替模板里的 <安装目录> 占位）；uiTheme.test.ts 有用例锁死这个对应关系，防漂移。
  FileOpen $0 "$INSTDIR\resources\mcp-dsh-bundle\cordis.patch.yml" w
  FileWrite $0 "# RockCore MCP bundle for DSH —— 与 docs/AI接入说明书.md 的 DSH 段一致：$\r$\n"
  FileWrite $0 "# transport=stdio, command=$INSTDIR\rockcore.exe, args=mcp --stdio$\r$\n"
  FileWrite $0 "# 安装时安装器（hooks.nsh）会把本文件重写为真实安装目录；手动拷贝本文件夹时请把 command 换成实际路径。$\r$\n"
  FileWrite $0 "# 回滚：在 DSH「插件」页移除本条目即恢复原样。$\r$\n"
  FileWrite $0 "- insert:$\r$\n"
  FileWrite $0 "    - id: rockcore-mcp$\r$\n"
  FileWrite $0 "      name: '@deepseek-ai/dsh-mcp-client'$\r$\n"
  FileWrite $0 "      config:$\r$\n"
  FileWrite $0 "        serverName: rockcore$\r$\n"
  FileWrite $0 "        transport: stdio$\r$\n"
  FileWrite $0 "        command: $INSTDIR\rockcore.exe$\r$\n"
  FileWrite $0 "        args:$\r$\n"
  FileWrite $0 "          - mcp$\r$\n"
  FileWrite $0 "          - --stdio$\r$\n"
  FileWrite $0 "        failOnStartupError: true$\r$\n"
  FileClose $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; 先结束所有自家镜像进程（GUI + DSH 等客户端拉起的 mcp --stdio 子进程都会
  ; 占住 exe/db，不停进程删不干净——用户实测的卸载残留与"正在运行"提示的根因）
  nsExec::ExecToLog 'taskkill /IM RockCore.exe /F'
  Sleep 800
  ${If} $UpdateMode <> 1
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "卸载前请先备份数据：打开 RockCore → 菜单「文件 → 备份数据库…」另存一份。$\r$\n$\r$\n继续卸载会删除本软件安装目录（$INSTDIR）内本软件的全部程序与数据，删除后无法恢复。$\r$\n$\r$\n确定继续卸载吗？" /SD IDYES IDYES rockcore_uninstall_go IDNO rockcore_uninstall_stop
    rockcore_uninstall_stop:
      Abort
    rockcore_uninstall_go:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; (a) 安装目录：只删自家已知产物；目录被别的东西占着就留着（空才删）
    Delete "$INSTDIR\rockcore.db*"
    Delete "$INSTDIR\.rockcore-write-test"
    Delete "$INSTDIR\.rc-installed"
    Delete "$INSTDIR\mcp-bridge.json"
    Delete "$INSTDIR\mcp-policy.json"
    Delete "$INSTDIR\mcp-audit.jsonl"
    RMDir /r "$INSTDIR\web"
    RMDir /r "$INSTDIR\web-backups"
    RMDir /r "$INSTDIR\logs"
    RMDir /r "$INSTDIR\code-snapshots"
    RMDir /r "$INSTDIR\mcp-backups"
    RMDir /r "$INSTDIR\mcp-snapshots"
    RMDir /r "$INSTDIR\evolve-runtime"
    RMDir "$INSTDIR"

    ; (b) 开发态/兜底数据与 WebView2 缓存（%APPDATA% 系自家目录）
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
