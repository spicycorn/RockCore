// 提示条队列：入队带自增 id 与自动消失，出队按 id 摘除。

import type { StateCreator } from 'zustand';
import type { AppState } from './types';

export let toastSeq = 1;
export const toastSlice: StateCreator<AppState, [], [], Pick<AppState, 'toast' | 'dismissToast'>> = (
  set,
  get,
  _store,
) => ({
  toast(kind, text) {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    window.setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000);
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
});
