// 深度与像素的换算：主刻度选取、分页切分、幅面像素、深度文本——所有「多少米换算多少毫米」都在这里。

import type { ChartPage, DepthTick, SegmentFacts } from './types';
import { round } from '../parse';

/** 1 m 深度在纸面上的毫米数：真实 1000 mm ÷ 比例尺分母 */
export function mmPerM(scale: number): number {
  return 1000 / scale;
}

/**
 * 深度主刻度间隔（m）：挑出"图面上至少 targetMm 宽"的最小档位。
 * 档位表覆盖 0.2m 到 50m，比例尺再小也不会算不出刻度。
 */
const TICK_CANDIDATES_M = [0.2, 0.5, 1, 2, 5, 10, 20, 50] as const;
export function pickMajorTickM(scale: number, targetMm = 9): number {
  const perM = mmPerM(scale);
  for (const t of TICK_CANDIDATES_M) {
    if (t * perM >= targetMm) return t;
  }
  return TICK_CANDIDATES_M[TICK_CANDIDATES_M.length - 1] ?? 50;
}
export function fmtDepth(m: number): string {
  return m.toFixed(2);
}

/** 分页：页界优先落在段界；单段高过一页才切开该段 */
export function paginate(
  bands: Array<{ kind: 'segment' | 'gap'; depthStart: number; depthEnd: number; seg: SegmentFacts | null }>,
  plotHeightMm: number,
  perM: number,
  eps = 0.01,
): ChartPage[] {
  const pages: ChartPage[] = [];
  let current: ChartPage['bands'] = [];
  let usedMm = 0;

  const flush = (toM: number): void => {
    pages.push({
      index: pages.length,
      total: 0,
      // 本页起始深度就落在本页第一个带上（两处 flush 调用都保证 current 非空）
      fromM: current[0]!.depthStart,
      toM,
      plotTopMm: 0,
      plotHeightMm,
      bands: current,
      ticks: [],
      rqdRuns: [],
      notes: [],
      continuationLabel: null,
    });
    current = [];
    usedMm = 0;
  };

  for (const b of bands) {
    const full = (b.depthEnd - b.depthStart) * perM;
    // 先问"放得下吗"：放不下就换页（当前页已画到的底深作为本页结束深度）
    if (current.length > 0 && usedMm + full > plotHeightMm + eps) {
      flush(b.depthStart);
    }
    let remaining = full;
    let partStart = b.depthStart;
    let firstPart = true;
    while (remaining > plotHeightMm + eps) {
      // 单段（或未记录带）自身高过一整页：物理上无法不切，只能切开并两页各留续页标注。
      // 能走到这里说明 usedMm 必为 0（上面那次"放不下就换页"已经先 flush 过了），
      // 所以整页高度都是可用的。
      const slice = plotHeightMm;
      current.push({
        kind: b.kind,
        depthStart: partStart,
        depthEnd: partStart + slice / perM,
        yMm: 0,
        heightMm: slice,
        seg: b.seg,
        continuedFrom: !firstPart,
        continuedTo: true,
      });
      usedMm += slice;
      partStart += slice / perM;
      remaining -= slice;
      firstPart = false;
      flush(partStart);
    }
    current.push({
      kind: b.kind,
      depthStart: partStart,
      depthEnd: b.depthEnd,
      yMm: usedMm,
      heightMm: remaining,
      seg: b.seg,
      continuedFrom: !firstPart,
      continuedTo: false,
    });
    usedMm += remaining;
  }
  const lastEnd = bands.length > 0 ? bands[bands.length - 1]!.depthEnd : 0;
  if (current.length > 0) flush(lastEnd);
  for (const p of pages) p.total = pages.length;
  return pages;
}

/** 深度刻度：主刻度带标注，副刻度只画短划 */
export function buildTicks(page: ChartPage, perM: number, majorM: number): DepthTick[] {
  const ticks: DepthTick[] = [];
  const minorM = majorM >= 1 ? majorM / 5 : majorM / 2;
  const start = Math.ceil(page.fromM / minorM - 1e-6) * minorM;
  for (let d = start; d <= page.toM + 1e-6; d += minorM) {
    const isMajor = Math.abs(d / majorM - Math.round(d / majorM)) < 1e-6;
    const yMm = (d - page.fromM) * perM;
    if (yMm < -0.01 || yMm > page.plotHeightMm + 0.01) continue;
    ticks.push({
      depthM: round(d, 3),
      yMm: round(yMm, 2),
      major: isMajor,
      label: isMajor ? fmtDepth(round(d, 2)) : null,
    });
  }
  return ticks;
}

/** PNG 目标像素：按纸面 mm 与指定 dpi 换算（300 dpi 是打印常用密度，界面上可改） */
export function paperPixelSize(wMm: number, hMm: number, dpi: number): { w: number; h: number } {
  const px = (mm: number): number => Math.max(1, Math.round((mm / 25.4) * dpi));
  return { w: px(wMm), h: px(hMm) };
}
