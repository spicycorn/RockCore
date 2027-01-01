/**
 * 「接入 AI」设置块的前端接线。
 *
 * 只剩两样：**审计、接入说明书数据**。
 * 刻意不做「自动检测客户端 / 一键写配置 / 接入自检」：扫盘认不准本机的 AI 智能体，
 * 自检还得起子进程、会把设置界面卡住。接入由**用户照说明书自己贴配置**。
 * 因此本文件有一条硬约束：**不做任何扫盘、起进程或慢 IPC**——`refresh` 只有一个读文件的
 * 轻命令（audit_tail）；配置片段是纯字符串生成，装没装客户端都渲染得出来。
 */
import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../store/app';

export type AuditView = { path: string; items: AuditRow[] };
export type AuditRow = {
  at: number | null;
  tool: string | null;
  outcome: string | null;
  ms: number | null;
};

/** Rust 侧结构体字段是 snake_case，这里统一转成前端用的驼峰。 */
function pick<T extends Record<string, unknown>>(raw: unknown, map: Record<string, string>): T {
  const src = (raw ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [to, from] of Object.entries(map)) out[to] = src[from] ?? src[to];
  return out as T;
}

// ───────────────────────── 说明书数据（纯静态，不检测） ─────────────────────────

/** 拿不到库路径时卡片显示的 exe 占位：安装目录由用户自选，本机猜不出来，宁可如实提示也别编个假路径。 */
export const EXE_PLACEHOLDER = '<安装目录>\\rockcore.exe';

/**
 * 由数据库路径推导 rockcore.exe 的绝对路径。
 * 依据既有口径：装机态库与 exe 同目录（数据根跟随安装目录，见 docs/MCP对接说明.md），
 * 所以 dirname(dbPath) 就是安装目录。库路径拿不到时退回占位符并让界面提示用户核对。
 */
export function rockcoreExePath(dbPath: string | null | undefined): string {
  const p = (dbPath ?? '').trim();
  const m = /^(.*)[\\/](?:rockcore\.db|rockcore-copy\.db)$/i.exec(p);
  if (m && m[1]) return `${m[1]}\\rockcore.exe`;
  return EXE_PLACEHOLDER;
}

export type ManualClient = {
  id: string;
  name: string;
  /** 设置入口在哪（人话，不依赖检测） */
  where: string;
  /** 给该客户端的配置片段（exe 为绝对路径） */
  snippet: (exe: string) => string;
  /** 额外提醒 */
  note?: string;
};

const jsonSnippet = (exe: string) =>
  JSON.stringify({ mcpServers: { rockcore: { command: exe, args: ['mcp', '--stdio'] } } }, null, 2);

export const MANUAL_CLIENTS: ManualClient[] = [
  {
    id: 'claude',
    name: 'Claude 桌面版',
    where: '菜单「File → Settings → Developer → Edit Config」打开配置文件，整段贴进去。',
    snippet: jsonSnippet,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    where: '设置搜「MCP」→「Add New Global MCP Server」，或直接把下面片段并入你的 .cursor/mcp.json。',
    snippet: jsonSnippet,
  },
  {
    id: 'opencode',
    name: 'opencode',
    where: '配置文件 ~/.config/opencode/opencode.json，贴到顶层 "mcp" 下。',
    snippet: (exe) =>
      JSON.stringify(
        { mcp: { rockcore: { type: 'local', command: [exe, 'mcp', '--stdio'], enabled: true } } },
        null,
        2,
      ),
  },
  {
    id: 'goose',
    name: 'goose',
    where: '配置文件 %APPDATA%\\goose\\config.yaml（YAML 格式，软件绝不自动改它，请手动加一段）。',
    snippet: (exe) =>
      `# goose 的 MCP 段（加到配置里即可；路径里的反斜杠按 YAML 原样写）\nmcpServers:\n  rockcore:\n    command: "${exe}"\n    args: ["mcp", "--stdio"]\n`,
  },
  {
    id: 'dsh',
    name: 'DSH（DeepSeek Harness）',
    where: '在 DSH 的「设置 → MCP 服务」里新增一个 stdio 服务：命令与参数如下。',
    snippet: (exe) => `命令：${exe}\n参数：mcp --stdio\n`,
    note: 'DSH 配置形态如有出入，以它的 MCP 设置界面提示为准；命令与参数这两项是不变的。',
  },
];

// ───────────────────────── 审计（唯一的轻 IPC） ─────────────────────────

export function useAiAccess() {
  const [audit, setAudit] = useState<AuditView | null>(null);
  const [error, setError] = useState<string>('');

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const a = await invoke<unknown>('audit_tail', { lines: 20 });
      const av = pick<{ path: string; items: unknown[] }>(a, { path: 'path', items: 'items' });
      setAudit({
        path: av.path,
        items: (av.items || []).map((x) => pick<AuditRow>(x, { at: 'at', tool: 'tool', outcome: 'outcome', ms: 'ms' })),
      });
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** 装机态 exe 路径：跟着库路径走（同目录口径），库没开就用默认安装位。 */
  const dbPath = useApp((s) => s.dbStatus?.dbPath);
  const exePath = rockcoreExePath(dbPath);

  return { audit, error, refresh, exePath };
}
