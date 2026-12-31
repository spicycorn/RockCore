/**
 * 平面窗比例换算的用例。
 *
 * 这套换算同时喂给「画」和「点」：孔位铺在窗里的哪，鼠标点回来就得算回哪个坐标。
 * 盯三件最容易坏的事：
 * ① 画与点必须共用同一组原点（minX/minY/pad），否则画一笔就跳一格；
 * ② y 轴要取反（屏幕上方是北），弄反了平面图就是南北倒过来的；
 * ③ 缺孔口坐标的孔不参与外接框，也不能让它把整窗算成 NaN。
 */

import { describe, expect, it } from 'vitest';
import { buildPlanLayout, type PlanLayout } from '../section/planLayout';
import { PLAN_H, PLAN_W } from '../section/constants';
import type { BoreholeRow, ProfilePoint } from '../../db';

const hole = (id: number, number: string, x: number | null, y: number | null): BoreholeRow =>
  ({ id, number, orifice_x: x, orifice_y: y }) as unknown as BoreholeRow;
const pt = (x: number, y: number): ProfilePoint => ({ x, y });

/** 反算：把窗内像素还原成真实坐标，正是 onPlanClick 里那两行 */
const undo = (l: PlanLayout, px: number, py: number) => ({
  x: (px - l.pad) / l.scale + l.minX,
  y: (PLAN_H - l.pad - py) / l.scale + l.minY,
});

describe('buildPlanLayout：孔位与剖面线铺进固定大小的窗', () => {
  it('一条孔口坐标都没有，且没有剖面线时返回 null（宁可明说画不出来，也不画空图）', () => {
    expect(buildPlanLayout([hole(1, 'ZK1', null, null)], [])).toBeNull();
    expect(buildPlanLayout([], [])).toBeNull();
  });

  it('孔还没补坐标，但已经在画剖面线：窗要画得出来，否则线无处可点', () => {
    const l = buildPlanLayout([hole(1, 'ZK1', null, 100)], [pt(0, 0), pt(50, 20)]);
    expect(l).not.toBeNull();
    expect(l!.pts).toHaveLength(0);
    expect(Number.isFinite(l!.scale)).toBe(true);
  });

  it('屏幕上方是北：北边的孔像素 y 更小', () => {
    const l = buildPlanLayout([hole(1, 'ZK1', 0, 0), hole(2, 'ZK2', 0, 100)], [])!;
    expect(l.fy(100)).toBeLessThan(l.fy(0));
  });

  it('画出去再点回来必须落在原坐标上（同一组原点）', () => {
    const l = buildPlanLayout([hole(1, 'ZK1', 12.5, -8), hole(2, 'ZK2', 130, 44)], [pt(70, 20)])!;
    for (const [x, y] of [
      [12.5, -8],
      [130, 44],
      [70, 20],
    ]) {
      const back = undo(l, l.fx(x), l.fy(y));
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.y).toBeCloseTo(y, 6);
    }
  });

  it('铺在窗内且留出边距；单孔与同一水平线上的孔都不会炸', () => {
    const one = buildPlanLayout([hole(1, 'ZK1', 5, 5)], [])!;
    expect(one.fx(5)).toBeCloseTo(one.pad, 6);
    expect(one.fx(5)).toBeGreaterThanOrEqual(one.pad);
    expect(one.fy(5)).toBeLessThanOrEqual(PLAN_H - one.pad);

    const flat = buildPlanLayout([hole(1, 'ZK1', 0, 7), hole(2, 'ZK2', 200, 7)], [])!;
    expect(Number.isFinite(flat.scale)).toBe(true);
    for (const x of [0, 200]) expect(flat.fx(x)).toBeGreaterThanOrEqual(flat.pad);
    expect(flat.fx(200)).toBeLessThanOrEqual(PLAN_W - flat.pad);
  });

  it('按长边等比缩放，两个方向共用同一个 scale（不许拉伸变形）', () => {
    const l = buildPlanLayout([hole(1, 'ZK1', 0, 0), hole(2, 'ZK2', 400, 10)], [])!;
    expect(l.scale).toBeCloseTo((PLAN_W - l.pad * 2) / 400, 6);
    expect(l.scale).toBeLessThanOrEqual((PLAN_H - l.pad * 2) / 10);
  });
});
