/**
 * 改软件状态面板（阶段 5，原名"自进化面板"）：看状态（随包版本 / 生效前端 / 源码工作副本）、跑门禁、看源码改动摘要、
 * 备份列表与一键回滚。打开方式：AI 工作台切到「修改软件」档后点「改软件状态」（openAiEvolvePanel()）；不再挂顶栏，也不会自动弹出。
 * 回滚是危险操作（软件内确认框）；应用自进化由 AI 的 apply_evolution 工具走确认框完成。
 */

import { useCallback, useEffect, useState } from 'react';
import { AppDialog, Button, askConfirmAsync } from './ui';
import { useApp } from '../store/app';
import { getEvolveRuntime } from '../lib/evolveRuntime';
import { diagnosticsSnapshot } from '../lib/frontDiagnostics';
import type { GuardReport, SourceDiff } from '../../../evolve/src/index';
import type { EvolveBackupEntry, EvolveEnv, EvolveMeta } from '../lib/evolveRuntime';

let openListener: (() => void) | null = null;

/** 供 App（顶栏按钮）打开自进化面板 */
export function openAiEvolvePanel(): void {
  openListener?.();
}

function shortPath(p: string): string {
  const parts = p.split(/[\\/]/).filter((x) => x !== '');
  return parts.length <= 2 ? p : `…\\${parts.slice(-2).join('\\')}`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function diffKindLabel(kind: 'added' | 'removed' | 'modified'): string {
  if (kind === 'added') return '增';
  if (kind === 'removed') return '删';
  return '改';
}

export function AiEvolvePanel() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [backups, setBackups] = useState<EvolveBackupEntry[]>([]);
  const [env, setEnv] = useState<EvolveEnv | null>(null);
  const [meta, setMeta] = useState<EvolveMeta | null>(null);
  const [diff, setDiff] = useState<SourceDiff | null>(null);
  const [changedProtected, setChangedProtected] = useState<string[]>([]);
  const [report, setReport] = useState<GuardReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useApp((s) => s.toast);

  useEffect(() => {
    openListener = (): void => setOpen(true);
    return (): void => {
      openListener = null;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const rt = getEvolveRuntime();
      const [envNow, metaNow, backupsNow, diffNow] = await Promise.all([
        rt.env(),
        rt.readMeta(),
        rt.backups(),
        rt.sourceDiff(),
      ]);
      setEnv(envNow);
      setMeta(metaNow);
      setBackups(backupsNow);
      setDiff(diffNow.diff);
      setChangedProtected(diffNow.changedProtected);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex));
    }
  }, []);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  async function runGuard(): Promise<void> {
    setBusy(true);
    setReport(null);
    setError(null);
    try {
      const { report: r } = await getEvolveRuntime().guard();
      setReport(r);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  }

  async function rollback(id: string): Promise<void> {
    const ok = await askConfirmAsync({
      title: `回滚前端到备份 ${id}`,
      detail: '会把当前生效的 web/ 换回这个备份并重新载入界面，未保存的界面状态会丢失。',
      confirmText: '回滚并重新载入',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const rt = getEvolveRuntime();
      await rt.restore(id);
      await rt.reload();
      toast('success', `已回滚到备份 ${id} 并重新载入`);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  }

  const files = diff?.files ?? [];
  const shownFiles = files.slice(0, 10);

  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) setOpen(o);
      }}
      title="自进化（前端热更）"
      wide
      footer={
        <>
          <Button className="mr-auto" disabled={busy} onClick={() => void refresh()}>
            刷新
          </Button>
          <Button onClick={() => setOpen(false)}>关闭</Button>
        </>
      }
    >
      <div className="space-y-3 text-[0.8125rem]">
        <div className="rounded border border-line bg-surface p-2.5 text-xs leading-5 text-slate-600">
          <div>
            随包版本：<span className="text-slate-700">{meta?.nodeVersion ?? '—'}</span>
            {meta?.generatedAt != null && <> · 构建于 {meta.generatedAt.slice(0, 19).replace('T', ' ')}</>}
          </div>
          <div title={env?.web_dir ?? ''}>生效前端：{env != null ? shortPath(env.web_dir) : '—'}</div>
          <div title={env?.app_dir ?? ''}>源码工作副本：{env != null ? shortPath(env.app_dir) : '—'}</div>
          <div className="mt-1 text-slate-500">
            AI 用 read_source / write_source 改工作副本，用 run_guard 跑门禁，用 apply_evolution 应用（确认 → 备份 →
            替换 web/ → 重新载入）；每次应用前都会弹确认，失败不生效。 备份保留最近 3 份，可随时回滚。
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button
              className="h-6 px-2 text-xs"
              onClick={() => {
                const text = [
                  `RockCore 诊断信息 · ${new Date().toISOString()}`,
                  `随包版本 ${meta?.nodeVersion ?? '—'} · 生效前端 ${env?.web_dir ?? '—'}`,
                  diagnosticsSnapshot(),
                ].join('\n');
                void navigator.clipboard.writeText(text).then(
                  () => toast('success', '诊断信息已复制，直接贴给 AI（已脱敏，不含孔号与数值）'),
                  () => toast('error', '复制失败：请改用 F12 控制台看错误'),
                );
              }}
            >
              复制诊断信息
            </Button>
            <span className="text-xs text-slate-500">界面出问题时点它，把最近的前端错误交给 AI 定位</span>
          </div>
        </div>

        {error != null && <div className="rc-notice rc-notice-warn text-xs leading-5">{error}</div>}

        <div className="rounded border border-line bg-surface p-2.5">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-700">源码改动（对照随包基线）</span>
            {diff != null && (
              <span className="text-xs text-slate-500">
                增 {diff.added} · 删 {diff.removed} · 改 {diff.modified} · 行数 {diff.deltaLines >= 0 ? '+' : ''}
                {diff.deltaLines}
              </span>
            )}
          </div>
          {changedProtected.length > 0 && (
            <div className="mt-1 text-xs text-red-600 leading-5">
              受保护文件被改动（默认拦截，需显式解锁）：{changedProtected.join('，')}
            </div>
          )}
          {files.length === 0 ? (
            <div className="mt-1 text-xs text-slate-400">工作副本与随包基线一致。</div>
          ) : (
            <div className="mt-1 space-y-0.5 text-xs text-slate-600">
              {shownFiles.map((f) => (
                <div key={f.path} className="truncate" title={f.path}>
                  {diffKindLabel(f.kind)} {f.path}
                  {f.kind === 'modified' && (
                    <span className="text-slate-400">
                      （{f.oldLines}→{f.newLines} 行，{f.deltaLines != null && f.deltaLines >= 0 ? '+' : ''}
                      {f.deltaLines}）
                    </span>
                  )}
                  {f.kind === 'added' && <span className="text-slate-400">（+{f.newLines} 行）</span>}
                  {f.kind === 'removed' && <span className="text-slate-400">（删 {f.oldLines} 行）</span>}
                </div>
              ))}
              {files.length > shownFiles.length && (
                <div className="text-slate-400">…还有 {files.length - shownFiles.length} 个文件</div>
              )}
            </div>
          )}
        </div>

        <div className="rounded border border-line bg-surface p-2.5">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-700">门禁</span>
            <Button className="ml-auto h-6 px-2 text-xs" disabled={busy} onClick={() => void runGuard()}>
              跑门禁
            </Button>
          </div>
          {report == null ? (
            <div className="mt-1 text-xs text-slate-400">受保护文件 → tsc → 黄金哈希 → 构建；任何一步失败即停。</div>
          ) : (
            <div className="mt-1 space-y-0.5 text-xs">
              {report.steps.map((s) => (
                <div key={s.id} className={s.ok ? 'text-slate-600' : 'text-red-600'}>
                  {s.ok ? '✓' : '✗'} {s.title}：{s.detail}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded border border-line bg-surface p-2.5">
          <div className="font-medium text-slate-700">备份（回滚点）</div>
          {backups.length === 0 ? (
            <div className="mt-1 text-xs text-slate-400">
              还没有备份（第一次应用自进化时，会把当前生效的前端备份下来）。
            </div>
          ) : (
            <div className="mt-1 space-y-1 text-xs">
              {backups.map((b) => (
                <div key={b.id} className="flex items-center gap-2">
                  <span className="text-slate-600">{b.id}</span>
                  <span className="text-slate-400">
                    {b.files} 个文件 · {formatBytes(b.bytes)}
                  </span>
                  <Button className="ml-auto h-6 px-2 text-xs" disabled={busy} onClick={() => void rollback(b.id)}>
                    回滚
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </AppDialog>
  );
}
