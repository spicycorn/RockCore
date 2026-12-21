/**
 * 「接入 AI」设置块的前端接线。
 *
 * 这里的每个函数都只做一件事：把 Rust 侧的 IPC 结果包成界面能直接用的数据。
 * **不在前端做权限判断**——权限真相在服务端（`mcp.rs` 读 `mcp-policy.json`），前端只显示与提交人的选择。
 */
import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useState } from 'react';

export type ClientInfo = {
  id: string;
  name: string;
  found: boolean;
  path: string;
  installed: boolean;
  autoWritable: boolean;
  note: string;
};

export type InstallReport = {
  ok: boolean;
  path: string;
  backupPath: string;
  message: string;
};

export type SelfTest = {
  ok: boolean;
  toolCount: number;
  mode: string;
  error: string;
  elapsedMs: number;
};

export type PolicyView = { mode: 'read' | 'data' | 'code'; path: string; note: string };
export type AuditView = { path: string; items: AuditRow[] };
export type AuditRow = {
  at: number | null;
  tool: string | null;
  outcome: string | null;
  ms: number | null;
  mode: string | null;
};

/** Rust 侧结构体字段是 snake_case（除 backupPath 外），这里统一转成前端用的驼峰。 */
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

export function useAiAccess() {
  const [clients, setClients] = useState<ClientInfo[]>([]);
  const [policy, setPolicy] = useState<PolicyView | null>(null);
  const [audit, setAudit] = useState<AuditView | null>(null);
  const [test, setTest] = useState<SelfTest | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState<string>('');

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [c, p, a] = await Promise.all([
        invoke<unknown[]>('detect_clients'),
        invoke<unknown>('policy_get'),
        invoke<unknown>('audit_tail', { lines: 20 }),
      ]);
      setClients(
        c.map((x) =>
          pick<ClientInfo>(x, {
            id: 'id',
            name: 'name',
            found: 'found',
            path: 'path',
            installed: 'installed',
            autoWritable: 'auto_writable',
            note: 'note',
          }),
        ),
      );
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

  const install = useCallback(
    async (id: string): Promise<void> => {
      setBusy(`install:${id}`);
      try {
        const r = pick<InstallReport>(await invoke<unknown>('install_client_config', { id }), {
          ok: 'ok',
          path: 'path',
          backupPath: 'backupPath',
          message: 'message',
        });
        setTest(null);
        setError(r.ok ? '' : `接入失败：${r.message}`);
        if (!r.ok) return;
        await runSelftest();
      } finally {
        setBusy('');
        void refresh();
      }
    },
    // runSelftest 在下面定义；用函数引用避免循环依赖警告
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refresh],
  );

  const uninstall = useCallback(
    async (id: string): Promise<void> => {
      setBusy(`uninstall:${id}`);
      try {
        const r = pick<InstallReport>(await invoke<unknown>('uninstall_client_config', { id }), {
          ok: 'ok',
          path: 'path',
          backupPath: 'backupPath',
          message: 'message',
        });
        setError(r.ok ? '' : `撤销失败：${r.message}`);
      } finally {
        setBusy('');
        void refresh();
      }
    },
    [refresh],
  );

  const runSelftest = useCallback(async (): Promise<void> => {
    setBusy('selftest');
    try {
      const t = pick<SelfTest>(await invoke<unknown>('mcp_selftest'), {
        ok: 'ok',
        toolCount: 'tool_count',
        mode: 'mode',
        error: 'error',
        elapsedMs: 'elapsed_ms',
      });
      setTest(t);
      if (!t.ok) setError(`自检失败：${t.error || '未知原因'}`);
    } catch (e) {
      setTest({ ok: false, toolCount: 0, mode: '', error: String(e), elapsedMs: 0 });
      setError(String(e));
    } finally {
      setBusy('');
    }
  }, []);

  const setMode = useCallback(
    async (mode: PolicyView['mode']): Promise<void> => {
      setBusy(`mode:${mode}`);
      try {
        await invoke('policy_set', { mode });
        await runSelftest();
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy('');
        void refresh();
      }
    },
    [refresh, runSelftest],
  );

  return { clients, policy, audit, test, busy, error, refresh, install, uninstall, runSelftest, setMode };
}
