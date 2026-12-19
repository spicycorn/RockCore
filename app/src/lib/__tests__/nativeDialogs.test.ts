/**
 * 界面弹窗守卫用例（计划 13·S2 的验收依据）。
 *
 * 用户定的硬规则：删除一类的系统原生弹窗一律换成软件内对话框。
 * 这种约定最容易"悄悄改回去"——某处顺手写一个 window.confirm 照样能用，
 * 测试也不会因此变红。所以把它写成用例：
 * ① 源码里不许再出现 window.confirm / alert / prompt；
 * ② ConfirmHost 必须挂在应用外壳里——否则 askConfirm 会静默失败，删除按钮点了没反应，
 *    那比弹窗更难查；
 * ③ 删除类入口确实走 askConfirm。
 *
 * 读源码用 Vite 的 import.meta.glob（?raw），因为这个项目没装 @types/node，
 * 用 node:fs 会把 tsc 弄红；glob 是构建期展开的，vitest 直接可用。
 */

import { describe, expect, it } from 'vitest';

/** 相对本文件向上两级到 src/，把所有源码与用例都读成原文 */
const sources = import.meta.glob('../../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

function pick(suffix: string): string {
  const key = Object.keys(sources).find((k) => k.endsWith(suffix));
  expect(key, `找不到源码文件 ${suffix}`).toBeTruthy();
  return sources[key as string];
}

describe('弹窗约定（不用系统原生弹窗）', () => {
  it('用例确实读到了源码原文（防止 glob 写错变成假绿）', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(30);
    expect(pick('/App.tsx')).toContain('ContextMenuHost');
  });

  it('源码里不出现 window.confirm / window.alert / window.prompt', () => {
    // 注：本文件自己不算——它只是提到规则，真正的调用写法会被下面的正则抓到
    const offenders: string[] = [];
    for (const [key, text] of Object.entries(sources)) {
      if (key.endsWith('nativeDialogs.test.ts')) continue;
      const hit = text.match(/window\s*\.\s*(confirm|alert|prompt)\s*\(/g);
      if (hit != null) offenders.push(`${key}：${hit.length} 处`);
    }
    expect(offenders).toEqual([]);
  });

  it('确认框宿主挂在应用外壳里（否则 askConfirm 会静默失效）', () => {
    const app = pick('/App.tsx');
    expect(app).toContain('ConfirmHost');
    expect(app).toMatch(/<ConfirmHost\s*\/>/);
  });

  it('删除类入口都改走 askConfirm（侧栏删项目/删孔、附件删除）', () => {
    expect(pick('/components/Sidebar.tsx')).toContain('askConfirm(');
    expect(pick('/components/AttachmentDialog.tsx')).toContain('askConfirm(');
  });
});
