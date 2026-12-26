/**
 * 「接入 AI」设置块的前端接线（PLAN-my49wqw0 起）。
 *
 * 只剩三样：**权限档、审计、说明书数据**。
 * 2026-12-26 用户裁定删掉「自动检测客户端 / 一键写配置 / 接入自检」：扫盘识别不准本机
 * AI 智能体，自检还起子进程把设置界面卡住。接入改为**用户照说明书自己贴配置**。
 * 因此本文件有一条硬约束：**不做任何扫盘、起进程或慢 IPC**——`refresh` 只有两个
 * 读文件的轻命令（policy_get / audit_tail）；配置片段是纯字符串生成，装没装客户端都渲染得出来。
 */
import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../store/app';

export type PolicyView = { mode: 'read' | 'data' | 'code'; path: string; note: string };
export type AuditView = { path: string; items: AuditRow[] };
export type AuditRow = {
  at: number | null;
  tool: string | null;
  outcome: string | null;
  ms: number | null;
  mode: string | null;
};

/** Rust 侧结构体字段是 snake_case，这里统一转成前端用的驼峰。 */
function pick<T extends Record<string, unknown>>(raw: unknown, map: Record<string, string>): T {
  const src = (raw ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [to, from] of Object.entries(map)) out[to] = src[from] ?? src[to];
  return out as T;
}

export const MODE_HINT: Record<PolicyView['mode'], string> = {
  read: '只读：AI 只能查数据、出计划、做备份。默认，也是现场推荐档。',
  data: '可改工程数据：提交导入、改分段、批量应用、重算、导出成果表都要先备份才放行。',
  code: '可改前端源码：仍受四步门禁与受保护文件清单约束，判定口径任何档都改不动。',
};

// ───────────────────────── 说明书数据（纯静态，不检测） ─────────────────────────

/** 装机态 exe 的默认位（用户裁定：软件与数据统一 C:\software\RockCore）。 */
export const DEFAULT_EXE = 'C:\\software\\RockCore\\rockcore.exe';

/**
 * 由数据库路径推导 rockcore.exe 的绝对路径。
 * 依据既有口径：装机态 `resolve_db_path` 优先把库放在 **exe 同目录**（见 docs/MCP对接说明.md），
 * 所以 dirname(dbPath) 就是安装目录。库路径拿不到时退回默认安装位——
 * 这是"猜默认值"，但界面同时显示推导来源，用户能核对（比检测本机 AI 客户端可靠得多）。
 */
export function rockcoreExePath(dbPath: string | null | undefined): string {
  const p = (dbPath ?? '').trim();
  const m = /^(.*)[\\/](?:rockcore\.db|rockcore-copy\.db)$/i.exec(p);
  if (m && m[1]) return `${m[1]}\\rockcore.exe`;
  return DEFAULT_EXE;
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

// ───────────────────────── 权限档 + 审计（只这两个轻 IPC） ─────────────────────────

export function useAiAccess() {
  const [policy, setPolicy] = useState<PolicyView | null>(null);
  const [audit, setAudit] = useState<AuditView | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState<string>('');

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [p, a] = await Promise.all([invoke<unknown>('policy_get'), invoke<unknown>('audit_tail', { lines: 20 })]);
      setPolicy(pick<PolicyView>(p, { mode: 'mode', path: 'path', note: 'note' }));
      const av = pick<{ path: string; items: unknown[] }>(a, { path: 'path', items: 'items' });
      setAudit({
        path: av.path,
        items: (av.items || []).map((x) =>
          pick<AuditRow>(x, { at: 'at', tool: 'tool', outcome: 'outcome', ms: 'ms', mode: 'mode' }),
        ),
      });
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setMode = useCallback(
    async (mode: PolicyView['mode']): Promise<void> => {
      setBusy(`mode:${mode}`);
      try {
        await invoke('policy_set', { mode });
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy('');
        void refresh();
      }
    },
    [refresh],
  );

  /** 装机态 exe 路径：跟着库路径走（同目录口径），库没开就用默认安装位。 */
  const dbPath = useApp((s) => s.dbStatus?.dbPath);
  const exePath = rockcoreExePath(dbPath);

  return { policy, audit, busy, error, refresh, setMode, exePath };
}
