/**
 * 内置说明书的内容守卫：防「墙字」（界面说明红线）与结构漂移。
 */
import { describe, expect, it } from 'vitest';
import { MANUAL, MANUAL_SEEN_KEY, MANUAL_SEEN_MARK } from '../manual';
import { VIEW_TABS } from '../../lib/views';

describe('内置说明书内容守卫（重测需求 4）', () => {
  it('章节键非空不撞车、章章有内容，AI 接入章必须在（docs 已删、这里是唯一去处）', () => {
    const keys = MANUAL.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const need of ['start', 'import', 'grade', 'deliverables', 'data', 'ai', 'faq']) {
      expect(keys, `缺章节 ${need}`).toContain(need);
    }
    for (const c of MANUAL) {
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.sections.length).toBeGreaterThan(0);
    }
  });

  it('防墙字：每节 ≤8 行、每行 ≤120 字且非空', () => {
    for (const c of MANUAL) {
      for (const s of c.sections) {
        const where = `${c.title}／${s.title}`;
        expect(s.lines.length, `${where} 行数超标`).toBeLessThanOrEqual(8);
        for (const l of s.lines) {
          expect(l.trim().length, `${where} 有空行`).toBeGreaterThan(0);
          expect(l.length, `${where} 单行过长：${l.slice(0, 16)}…`).toBeLessThanOrEqual(120);
        }
      }
    }
  });

  it('节标题章内不重复；首启标记是版本号形状（升级后再自动打开一次）', () => {
    for (const c of MANUAL) {
      const t = c.sections.map((s) => s.title);
      expect(new Set(t).size, `${c.title} 节标题重复`).toBe(t.length);
    }
    expect(MANUAL_SEEN_KEY).toBe('ui.manualSeen');
    expect(MANUAL_SEEN_MARK).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('说明书写的 Ctrl+数字 必须对上真实页签顺序（页签一改快捷键就漂移的老病，这里钉死）', () => {
    for (const c of MANUAL) {
      for (const s of c.sections) {
        const m = /（Ctrl\+([1-9])）/.exec(s.title);
        if (m == null) continue;
        const v = VIEW_TABS[Number(m[1]) - 1];
        expect(v, `${s.title}：没有第 ${m[1]} 个视图`).toBeTruthy();
        expect(s.title, `Ctrl+${m[1]} 实际是「${v?.label}」，与节标题「${s.title}」对不上`).toContain(v!.label);
      }
    }
  });
});
