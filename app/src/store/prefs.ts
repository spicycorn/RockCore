// 界面偏好：字号缩放、侧栏折叠、判定口径套用（偏好落库与 CSS 变量都只在这里做）。

import type { StateCreator } from 'zustand';
import { setSetting } from '../db';
import { saveConfig } from '../db/database';
import { FONT_SCALE_KEY, fontScaleVars, parseFontScale } from '../lib/theme';
import type { AppState } from './types';

/** 侧栏折叠是"界面偏好"不是工程数据，放 localStorage（不进库，免得多一台机器多一份迁移） */
export const SIDEBAR_KEY = 'rockcore.sidebarCollapsed';

export function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(v: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0');
  } catch {
    /* 隐私模式或无 localStorage：忽略，只是偏好 */
  }
}

/** 把字号比例写到 :root（整棵界面按 rem 缩放；纯判据在 lib/theme.ts 里，可测） */
export function applyFontScale(ratio: number): void {
  for (const [k, v] of Object.entries(fontScaleVars(ratio))) document.documentElement.style.setProperty(k, v);
}
export const prefsSlice: StateCreator<
  AppState,
  [],
  [],
  Pick<AppState, 'setFontScale' | 'toggleSidebar' | 'applyConfig'>
> = (set, get, _store) => ({
  async setFontScale(ratio) {
    const value = parseFontScale(String(ratio));
    set({ fontScale: value });
    applyFontScale(value);
    const db = get().db;
    if (db != null) await setSetting(db, FONT_SCALE_KEY, String(value));
  },

  toggleSidebar() {
    set((s) => {
      const next = !s.sidebarCollapsed;
      writeSidebarCollapsed(next);
      return { sidebarCollapsed: next };
    });
  },

  async applyConfig(config) {
    const db = get().db;
    if (!db) return;
    await saveConfig(db, config);
    set({ config });
  },
});
