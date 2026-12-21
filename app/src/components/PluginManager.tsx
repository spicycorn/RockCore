/**
 * 插件管理面板（阶段 4，热插拔）：列出插件 → 启用 / 停用 / 删除 / 跑插件命令。
 * 打开方式：AI 工作台抽屉里的「插件」按钮（openPluginManager()）；顶栏不再有独立插件入口。
 * 规则：启用插件本身不弹确认（它只加载代码；插件要用工具/改数据仍走可操作开关 + 确认 + 审计）；
 *      删除是危险操作（软件内确认框）。
 */

import { useCallback, useEffect, useState } from 'react';
import { AppDialog, Button, askConfirmAsync } from './ui';
import { useApp } from '../store/app';
import { getAiMode, aiModeLabel } from '../lib/aiMode';
import { getPluginRuntime } from '../lib/evolvePlugins';
import type { PluginRecord } from '../../../evolve/src/index';

let openListener: (() => void) | null = null;

/** 供 App（顶栏按钮）打开插件面板 */
export function openPluginManager(): void {
  openListener?.();
}

const STATUS_LABEL: Record<PluginRecord['status'], string> = {
  enabled: '启用中',
  disabled: '已停用',
  failed: '启用失败',
  invalid: '清单不合法',
};

export function PluginManager() {
  const [open, setOpen] = useState(false);
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useApp((s) => s.toast);

  useEffect(() => {
    openListener = (): void => setOpen(true);
    return (): void => {
      openListener = null;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setPlugins(await getPluginRuntime().list());
    } catch (ex) {
      toast('error', `读取插件失败：${ex instanceof Error ? ex.message : String(ex)}`);
    }
  }, [toast]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  /**
   * 插件管理类动作（启用 / 停用 / 删除 = 加载或移除本机代码）只在「修改软件」档允许。
   * 被拒时直接返回、绝不触碰 runtime，并给出可读原因（当前是哪一档、该切去哪一档）。
   * 列表浏览与「跑插件命令」不受此限制——命令能不能改数据，由它调用的宿主工具自己的闸门决定。
   */
  function canManagePlugins(action: string): boolean {
    const mode = getAiMode();
    if (mode === 'modify') return true;
    toast(
      'error',
      `当前是「${aiModeLabel(mode)}」：不能${action}插件。启用等于把一段代码加载进本机、删除等于移除代码，属"改软件"范畴——要管理插件请手动切到「修改软件」档。`,
    );
    return false;
  }

  async function toggle(rec: PluginRecord): Promise<void> {
    if (!canManagePlugins(rec.status === 'enabled' ? '停用' : '启用')) return;
    setBusy(true);
    try {
      if (rec.status === 'enabled') {
        await getPluginRuntime().disable(rec.id);
        toast('info', `插件「${rec.manifest?.name ?? rec.id}」已停用`);
      } else {
        const after = await getPluginRuntime().enable(rec.id);
        if (after.status === 'failed') {
          toast('error', `插件「${rec.id}」启用失败：${after.error ?? '未知错误'}`);
        } else {
          toast('success', `插件「${rec.manifest?.name ?? rec.id}」已启用`);
        }
      }
    } catch (ex) {
      toast('error', `操作失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function remove(rec: PluginRecord): Promise<void> {
    // 先判权限再弹确认框：不该让用户确认完了才被拒
    if (!canManagePlugins('删除')) return;
    const ok = await askConfirmAsync({
      title: `删除插件「${rec.manifest?.name ?? rec.id}」`,
      detail: '删除后插件代码从本机移除，不可恢复。',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await getPluginRuntime().remove(rec.id);
      toast('success', '插件已删除');
    } catch (ex) {
      toast('error', `删除失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function runCommand(pluginId: string, commandId: string, title: string): Promise<void> {
    setBusy(true);
    try {
      const ok = await getPluginRuntime().runCommand(pluginId, commandId);
      if (!ok) toast('warn', `命令不存在：${title}`);
    } catch (ex) {
      toast('error', `命令执行失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) setOpen(o);
      }}
      title="插件（热插拔）"
      wide
      footer={
        <>
          <Button className="mr-auto" onClick={() => void refresh()} disabled={busy}>
            刷新
          </Button>
          <Button onClick={() => setOpen(false)}>关闭</Button>
        </>
      }
    >
      <div className="space-y-3 text-[0.8125rem]">
        <p className="text-xs text-slate-500 leading-5">
          插件只能调用软件的工具（可操作开关、软件内确认、审计照常生效），没有文件系统 / shell 权限。 AI 可以通过
          write_plugin 写一个插件，然后你在这里点「启用」；停用 / 删除随时可做，不需要重启软件。
        </p>
        {plugins.length === 0 ? (
          <div className="rounded border border-dashed border-line p-4 text-center text-xs text-slate-400 leading-6">
            还没有插件。可以让 AI 用 write_plugin 写一个，或在对话里让它给出 plugin.json 与 main.js。
          </div>
        ) : (
          <div className="space-y-2">
            {plugins.map((rec) => {
              const label = rec.manifest?.name ?? rec.id;
              return (
                <div key={rec.id} className="rounded border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-700">{label}</span>
                    <span className="text-xs text-slate-400">{rec.id}</span>
                    {rec.manifest != null && <span className="text-xs text-slate-400">v{rec.manifest.version}</span>}
                    <span
                      className={
                        rec.status === 'enabled'
                          ? 'text-xs text-emerald-700'
                          : rec.status === 'failed' || rec.status === 'invalid'
                            ? 'text-xs text-red-600'
                            : 'text-xs text-slate-500'
                      }
                    >
                      {STATUS_LABEL[rec.status]}
                    </span>
                    <Button
                      className="ml-auto h-6 px-2 text-xs"
                      disabled={busy || rec.status === 'invalid'}
                      onClick={() => void toggle(rec)}
                    >
                      {rec.status === 'enabled' ? '停用' : '启用'}
                    </Button>
                    <Button className="h-6 px-2 text-xs" disabled={busy} onClick={() => void remove(rec)}>
                      删除
                    </Button>
                  </div>
                  {rec.manifest?.description != null && rec.manifest.description !== '' && (
                    <div className="mt-1 text-xs text-slate-500">{rec.manifest.description}</div>
                  )}
                  {rec.error != null && <div className="mt-1 text-xs text-red-600">原因：{rec.error}</div>}
                  {rec.commands.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {rec.commands.map((cmd) => (
                        <Button
                          key={cmd.id}
                          className="h-6 px-2 text-xs"
                          disabled={busy}
                          onClick={() => void runCommand(rec.id, cmd.id, cmd.title)}
                        >
                          {cmd.title}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppDialog>
  );
}
