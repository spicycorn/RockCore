/**
 * 界面口径的单一来源（计划 12·S1/S5）。
 *
 * 这里只放"判据与档位"，不放样式值本身（样式值在 styles.css 的 @theme 令牌里）。
 * 为什么要在 TS 里再写一遍语义：字号档位要能被设置页与图表共用、状态色要能让
 * 徽标 / 表格行 / 图例 / 测试都指向同一个词，避免"测试绿、界面另一套颜色"。
 */

/** 字号档位的 settings 键（用户值存 settings 表，代码只留默认与合法性校验） */
export const FONT_SCALE_KEY = 'ui.fontScale';
/** 出厂默认：标准档 */
export const DEFAULT_FONT_SCALE = 1;
/** 只挡明显误输入的下限/上限（比如手滑打成 30），不是业务限制：想更大照样能填 */
export const FONT_SCALE_MIN = 0.5;
export const FONT_SCALE_MAX = 3;

/** 设置页上的快捷档位（值本身是连续可调的数字，档位只是常用落点） */
export const FONT_SCALE_PRESETS: { label: string; ratio: number; hint: string }[] = [
  { label: '精密', ratio: 0.9, hint: '一屏多看几段，适合 2K/4K 高分屏' },
  { label: '标准', ratio: 1.0, hint: '出厂默认，13px 基准' },
  { label: '偏大', ratio: 1.15, hint: '常规办公距离看起来更省力' },
  { label: '大字', ratio: 1.3, hint: '现场或远距离看屏' },
  { label: '特大', ratio: 1.45, hint: '投影演示、视力不便' },
];

/**
 * 解析设置里的字号比例。
 * 空串/非数字/越界一律回落默认（Number('')===0 会把"没填"变成"零号字"，必须挡住）。
 * 允许范围内任意值（含档位之外的 1.08 这类手填值）——不设业务上限。
 */
export function parseFontScale(raw: string | null | undefined): number {
  const text = (raw ?? '').toString().trim();
  if (text === '') return DEFAULT_FONT_SCALE;
  const n = Number(text);
  if (!Number.isFinite(n) || n < FONT_SCALE_MIN || n > FONT_SCALE_MAX) return DEFAULT_FONT_SCALE;
  return Math.round(n * 100) / 100;
}

/** 离用户填的值最近的档位（只用于高亮按钮，不改变实际值） */
export function nearestFontScalePreset(ratio: number): string {
  let best = FONT_SCALE_PRESETS[0];
  for (const p of FONT_SCALE_PRESETS) {
    if (Math.abs(p.ratio - ratio) < Math.abs(best.ratio - ratio)) best = p;
  }
  return best.label;
}

/** 状态栏/设置页显示用 */
export function fontScaleLabel(ratio: number): string {
  const preset = FONT_SCALE_PRESETS.find((p) => p.ratio === ratio);
  return preset != null ? `${preset.label}（${ratio.toFixed(2)}）` : `自定义（${ratio.toFixed(2)}）`;
}

/**
 * 字号比例落到 CSS 的变量（App 把它写到 :root，整棵树随 rem 一起缩放）。
 * 单独抽成纯函数是为了能在 node 里断言——"改了设置真的会作用到样式"这件事不该靠肉眼。
 */
export function fontScaleVars(ratio: number): Record<string, string> {
  return { '--rc-font-scale': String(parseFontScale(String(ratio))) };
}

/** 高分屏缩放的官方建议值（Windows 125%/150%）：用于提示用户"你现在可能该调哪档" */
export function suggestFontScaleForDevicePixelRatio(dpr: number): number {
  if (!Number.isFinite(dpr) || dpr < 1) return DEFAULT_FONT_SCALE;
  if (dpr >= 1.9) return 1.15;
  if (dpr >= 1.4) return 1.0;
  return 1.0;
}

// ---------------------------------------------------------------------------
// 状态色语义（与 styles.css 里的 --color-state-* 一一对应）
// ---------------------------------------------------------------------------

export type StatusTone = 'idle' | 'info' | 'ok' | 'warn' | 'block';

export const STATUS_TONE_LABEL: Record<StatusTone, string> = {
  idle: '未开始',
  info: '进行中',
  ok: '正常',
  warn: '需留意',
  block: '待处理',
};

/** CSS 变量名（图表、SVG 场景要用真颜色值时用这个，不要在组件里写 hex） */
export function statusToneVar(tone: StatusTone): string {
  return `var(--color-state-${tone})`;
}

/** 导入/体检的"阻断 / 警告"两级 → 状态色（与问题清单导出口径同一份） */
export function toneForIssueLevel(level: string): StatusTone {
  const t = level.trim();
  if (t.includes('阻断') || t.toLowerCase().includes('error')) return 'block';
  if (t.includes('警告') || t.toLowerCase().includes('warn')) return 'warn';
  return 'info';
}

/** 分段行：缺项数 → 状态色（0 项=正常；有缺项=需留意；缺到算不出类别=待处理） */
export function toneForMissingFields(missingCount: number, blocking = false): StatusTone {
  if (blocking) return 'block';
  if (missingCount <= 0) return 'ok';
  return 'warn';
}

/** 标签页状态：没选钻孔 / 正在取数 / 正常 */
export function toneForTab(args: { hasBorehole: boolean; loading: boolean }): StatusTone {
  if (args.loading) return 'info';
  if (!args.hasBorehole) return 'idle';
  return 'ok';
}
