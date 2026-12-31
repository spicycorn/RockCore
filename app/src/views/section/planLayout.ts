// 平面窗的比例换算：把孔口坐标与剖面线铺进固定大小的窗里，并给出正算/反算两个方向。
// 画点与点击取点必须用同一组原点（minX/minY/pad），所以这套数一起算、一起交出去。
import type { BoreholeRow, ProfilePoint } from '../../db';
import { PLAN_H, PLAN_W } from './constants';

const PAD = 22;

export interface PlanLayout {
  pts: { x: number; y: number; n: string }[];
  scale: number;
  fx: (x: number) => number;
  fy: (y: number) => number;
  minX: number;
  minY: number;
  pad: number;
}

/** 没有一条孔口坐标就返回 null（平面窗要显式说「画不出来」，不能画一张空图骗人）。 */
export function buildPlanLayout(
  boreholes: readonly BoreholeRow[],
  linePoints: readonly ProfilePoint[],
): PlanLayout | null {
  const pts = boreholes
    .filter((b) => b.orifice_x != null && b.orifice_y != null)
    .map((b) => ({ x: b.orifice_x as number, y: b.orifice_y as number, n: b.number }));
  const all = [...pts, ...linePoints];
  if (all.length === 0) return null;
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((PLAN_W - PAD * 2) / spanX, (PLAN_H - PAD * 2) / spanY);
  // 屏幕上方 = 北（y 大），所以 y 取反
  const fx = (x: number): number => PAD + (x - minX) * scale;
  const fy = (y: number): number => PLAN_H - PAD - (y - minY) * scale;
  return { pts, scale, fx, fy, minX, minY, pad: PAD };
}
