/**
 * 控制类 MCP 的**操作注册表**。
 *
 * 铁律：每条 `run()` 只调用**界面已经在用的同一个 store action 或 lib 函数**，
 * 绝不复制业务逻辑——否则 MCP 与界面会出现两套口径，那是最危险的漂移。
 *
 * 故意**不注册**的东西（红线，别加回来）：
 * - 判定阈值、判级表 F.0.4、F0.2 定名规则的任何写入口（判定口径只读）；
 * - 权限档切换、MCP 接入/撤销/自检（AI 不得自我提权、不得自我接入）；
 * - 会弹系统对话框/确认框的动作（如带确认的删除、备份、恢复）——要先有免对话框入口才能注册。
 *
 * 本文件只做三件事：装配工具表、分发一次调用、挂/摘事件桥。
 * 具体工具按域放在同目录的 ops*.ts 里，共用助手在 support.ts / input.ts / gates.ts。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ATTACHMENT_OPS } from './opsAttachments';
import { DATA_OPS } from './opsData';
import { EXPORT_OPS } from './opsExport';
import { SECTION_OPS } from './opsSection';
import { SEGMENT_OPS } from './opsSegments';
import { SELF_EVOLVE_OPS } from './opsSelfEvolve';
import { UI_OPS } from './opsUi';
import type { ControlOp, ControlSpec } from './types';

export const CONTROL_OPS: ControlOp[] = [
  ...UI_OPS,
  ...DATA_OPS,
  ...SEGMENT_OPS,
  ...SECTION_OPS,
  ...EXPORT_OPS,
  ...ATTACHMENT_OPS,
  ...SELF_EVOLVE_OPS,
];

export function controlToolList(): ControlSpec[] {
  return CONTROL_OPS.map(({ name, description, inputSchema, requiredMode, requiresBackup }) => ({
    name,
    description,
    inputSchema,
    requiredMode,
    requiresBackup: requiresBackup === true,
  }));
}

export type ControlInvoke = { id: number; tool: string; args: Record<string, unknown> };

/** 一次 `mcp:invoke` 的完整处理：查表 → 执行 → 回 mcp_resolve。异常也回错误，不吞。 */
export async function handleControlInvoke(e: { payload: ControlInvoke }): Promise<void> {
  const { id, tool, args } = e.payload;
  const reply = (ok: boolean, result: unknown, error: unknown) =>
    invoke('mcp_resolve', { id, ok, result: result ?? null, error: error ?? null }).catch(() => undefined);
  if (tool === '__list__') {
    await reply(true, controlToolList(), null);
    return;
  }
  const op = CONTROL_OPS.find((o) => o.name === tool);
  if (op == null) {
    await reply(false, null, { code: 'E_UNKNOWN_CONTROL', message: `未注册的控制类工具：${tool}` });
    return;
  }
  try {
    await reply(true, await op.run(args || {}), null);
  } catch (ex) {
    await reply(false, null, { code: 'E_CONTROL_FAILED', message: ex instanceof Error ? ex.message : String(ex) });
  }
}

/**
 * 挂到回环桥上：GUI 收到 Rust 转来的 `mcp:invoke` 就在这里执行，结果经 `mcp_resolve` 回传。
 * 只应在桌面版（Tauri）挂载；浏览器开发模式没有这个事件源，直接返回空清理函数。
 */
export async function mountMcpBridge(): Promise<() => void> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return () => {};
  return listen<ControlInvoke>('mcp:invoke', (e) => {
    void handleControlInvoke(e);
  });
}
