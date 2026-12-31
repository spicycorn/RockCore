// 剖面页的画布常量：像素换算、边距、平面窗尺寸、三个比例偏好键与绘图模式标签。

/** 毫米 → 屏幕像素（96dpi）。纸面毫米是唯一尺度，屏幕只是预览 */
export const MM_PX = 96 / 25.4;

export const KEY_MM_PER_M = 'section.mmPerM';

export const KEY_VMM_PER_M = 'section.vMmPerM';

export const KEY_PNG_DPI = 'section.pngDpi';

export const DEFAULT_MM_PER_M = 2;
// 1m 实地画 2mm ≈ 1:500
export const DEFAULT_VMM_PER_M = 2;

export const DEFAULT_PNG_DPI = 150;

export const MARGIN = { l: 56, t: 28, r: 24, b: 40 };

export const BAND_MM = 4;
// 一条孔带的纸面宽度
export const PLAN_W = 300;

export const PLAN_H = 300;

export type DrawMode = 'none' | 'line' | 'boundary' | 'polygon';

export const num = (raw: string | null | undefined, fallback: number): number => {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback; // 只挡误输入，不设上限
};

/** 纸面毫米 → 像素 */
export const mm = (v: number): number => v * MM_PX;

export const MODE_LABEL: Record<DrawMode, string> = {
  none: '不画',
  line: '画剖面线',
  boundary: '画分界折线',
  polygon: '圈定范围',
};
