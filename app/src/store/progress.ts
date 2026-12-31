// 长任务进度表：导入、批量挂接这类可取消的任务在这里登记与推进。

import type { StateCreator } from 'zustand';
import { dropTask, newTask, stepTask } from '../engine/perfUtils';
import type { AppState } from './types';

/** 长任务编号（状态栏进度条用它认任务） */
export let taskSeq = 1;
export const progressSlice: StateCreator<
  AppState,
  [],
  [],
  Pick<AppState, 'progressStart' | 'progressStep' | 'progressEnd' | 'progressCancel' | 'taskCancelled'>
> = (set, get, _store) => ({
  progressStart(label, total, cancellable = true) {
    const id = taskSeq++;
    set((s) => ({ tasks: [...s.tasks, newTask(id, label, total, cancellable)] }));
    return id;
  },

  progressStep(id, patch) {
    set((s) => ({ tasks: stepTask(s.tasks, id, patch) }));
  },

  progressEnd(id) {
    set((s) => ({ tasks: dropTask(s.tasks, id) }));
  },

  progressCancel(id) {
    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === id ? { ...t, cancelRequested: true, phase: '正在取消…（等当前这一步安全结束）' } : t,
      ),
    }));
  },

  taskCancelled(id) {
    return get().tasks.find((t) => t.id === id)?.cancelRequested ?? false;
  },
});
