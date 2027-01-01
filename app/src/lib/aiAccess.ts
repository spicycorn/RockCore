/**
 * 「接入 AI」的前端接线：随包插件包状态、软件侧只读自检、审计——三件事，全是轻 IPC。
 *
 * 这里刻意不做的事：不扫盘猜你装了哪些 AI 工具、不替你写别人家软件的配置、不起 MCP 子进程
 * 自检（那条路实测会把设置界面卡住）。DSH 里装没装、开没开是 DSH 自己 profile 里的事，
 * 本软件看不见，所以界面上也绝不假装知道。
 */
import { invoke } from '@tauri-apps/api/core';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../store/app';

export type BundleView = { dir: string; readme: string; files: string[]; ready: boolean };
export type AuditRow = { at: number | null; tool: string | null; outcome: string | null; ms: number | null };
export type AuditView = { path: string; items: AuditRow[] };
/** 只读自检的回执：数字直接来自库，走的是与界面同一条 SQL 通道 */
export type ReadProbe = { sqlite: string; tables: number; holes: number; segments: number };

/** 写死的只读语句，不接受任何外部拼接：证明"读得通、读到的是真数" */
const PROBE_SQL =
  'SELECT sqlite_version() AS "sqlite", ' +
  "(SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS \"tables\", " +
  '(SELECT count(*) FROM boreholes) AS "holes", ' +
  '(SELECT count(*) FROM segments) AS "segments"';

export function useAiAccess() {
  const [bundle, setBundle] = useState<BundleView | null>(null);
  const [audit, setAudit] = useState<AuditView | null>(null);
  const [probe, setProbe] = useState<ReadProbe | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async (): Promise<void> => {
    const [b, a] = await Promise.allSettled([
      invoke<BundleView>('dsh_bundle_status'),
      invoke<AuditView>('audit_tail', { lines: 20 }),
    ]);
    if (b.status === 'fulfilled') setBundle(b.value);
    else setError(String(b.reason));
    if (a.status === 'fulfilled') setAudit(a.value);
    else setError(String(a.reason));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** 一键验证：在本进程里跑一次真实只读查询（不代表 DSH 已连上，界面上也这么写） */
  const verify = useCallback(async (): Promise<void> => {
    const db = useApp.getState().db;
    if (db == null) {
      setError('E_NO_DB｜库还没打开：先在「项目」里新建或打开一个项目');
      return;
    }
    setBusy('verify');
    try {
      const rows = await db.select<ReadProbe>(PROBE_SQL);
      setProbe(rows[0] ?? null);
      setError('');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }, []);

  /** 定位到随包插件包所在的文件夹（DSH「添加插件」要选的就是它） */
  const openBundle = useCallback(async (): Promise<void> => {
    if (!bundle?.ready) {
      setError('随包插件包读不到，没有可打开的文件夹');
      return;
    }
    try {
      await revealItemInDir(bundle.readme);
    } catch (e) {
      setError(String(e));
    }
  }, [bundle]);

  return { bundle, audit, probe, busy, error, refresh, verify, openBundle };
}
