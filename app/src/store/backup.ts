// 立即备份与恢复：备份写到数据根的 backups/，恢复走「暂存 → 下次启动应用」两步。

import type { StateCreator } from 'zustand';
import { askConfirmAsync } from '../components/ui';
import {
  backupStamp,
  formatBytes,
  healthBlocker,
  healthSummary,
  recordBackup,
  restoreDoneText,
  suggestBackupName,
} from '../lib/backup';
import { backupDatabase, isTauri, stageRestore, verifyBackup } from '../lib/tauri';
import { pickBackupFile, saveFileAs } from '../lib/dialogs';
import type { AppState } from './types';

export const backupSlice: StateCreator<AppState, [], [], Pick<AppState, 'backupNow' | 'restoreFromBackup'>> = (
  _set,
  get,
  _store,
) => ({
  async backupNow() {
    const { db, toast, progressStart, progressStep, progressEnd } = get();
    if (!isTauri()) {
      toast('warn', '备份要桌面版：浏览器开发模式访问不了本机文件。');
      return;
    }
    const dest = await saveFileAs(suggestBackupName(Date.now()), ['db']);
    if (dest == null) return; // 取消就不产生任何文件
    const taskId = progressStart('备份数据库', 0, false);
    progressStep(taskId, { phase: '正在把库（含未落盘的 WAL 写入）写成单文件…' });
    try {
      const info = await backupDatabase(dest);
      await recordBackup(db, Date.now());
      await get().refreshDbStatus();
      toast(
        'success',
        `已备份到 ${dest}（${formatBytes(info.size_bytes)} · ${info.table_count} 张表 · 完整性 ${info.integrity}）`,
      );
    } catch (ex) {
      toast('error', `备份失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      progressEnd(taskId);
    }
  },

  async restoreFromBackup() {
    const { toast, progressStart, progressStep, progressEnd } = get();
    if (!isTauri()) {
      toast('warn', '恢复要桌面版：浏览器开发模式访问不了本机文件。');
      return;
    }
    const src = await pickBackupFile();
    if (src == null) return;
    const taskId = progressStart('准备从备份恢复', 0, false);
    try {
      progressStep(taskId, { phase: '第 1 步：只读校验备份文件…' });
      let info;
      try {
        info = await verifyBackup(src);
      } catch (ex) {
        toast('error', `这个文件打不开：${ex instanceof Error ? ex.message : String(ex)}`);
        return;
      }
      const blocker = healthBlocker(info);
      if (blocker != null) {
        toast('error', `不能用于恢复：${blocker}`);
        return;
      }
      // 二次确认：把要覆盖什么、留底在哪、什么时候生效写清楚，不是一句"确定吗"
      const go = await askConfirmAsync({
        title: '用这个备份覆盖当前数据？',
        detail:
          `备份文件：${src}\n${healthSummary(info)}\n\n当前库里的全部项目、钻孔、回次、分段与附件都会被它替换。` +
          '软件会先把当前库自动留一份底，再在下次启动最开始换身；换身前还会再自检一次，不合格会自动回滚。',
        confirmText: '覆盖，并在下次启动生效',
        danger: true,
      });
      if (!go) {
        toast('info', '已取消，当前库一个字节都没动。');
        return;
      }
      progressStep(taskId, { phase: '第 2 步：给当前库留自动留底，并把新库排队到下次启动…' });
      const plan = await stageRestore(src, backupStamp(Date.now()));
      const done = await askConfirmAsync({
        title: '恢复已排队，需要重启生效',
        detail: restoreDoneText(plan.safetyPath),
        confirmText: '立即退出',
        cancelText: '我稍后自己退',
        danger: false,
      });
      if (done) {
        void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().close());
      }
    } catch (ex) {
      toast('error', `恢复没有完成：${ex instanceof Error ? ex.message : String(ex)}（当前库照常使用）`);
    } finally {
      progressEnd(taskId);
    }
  },
});
