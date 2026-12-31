// 出图选项：比例尺、幅面（含自定义尺寸的边界校验）与设置页存法的互转，非法值在这里归一，不留到绘制时。

import type { ChartSettingKind, ChartSettings } from './types';

// ---------------------------------------------------------------------------
// 出图参数（纸张 / 比例尺 / 页边距 / 分栏宽度 —— 全部可设置，这里只有出厂默认与合法性校验）
// ---------------------------------------------------------------------------

export type PaperKey = 'A4' | 'A3';

/** ISO 216 幅面短边×长边（mm）。纸张不设业务上限，只认这两档常用幅面 + 自定义尺寸。 */
export const PAPER_SIZES_MM: Record<PaperKey, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
};

/** 比例尺常用档；界面另外允许手填任意 1:N（见 normalizeColumnOptions） */
export const SCALE_PRESETS = [25, 50, 100, 200, 500] as const;
export interface ColumnOptions {
  /** 比例尺分母 N（1:N）。100 → 1 m 深度画 10 mm。 */
  scale: number;
  paper: PaperKey;
  landscape: boolean;
  /** 自定义纸张尺寸（mm）；给了就覆盖 paper，用于非标准幅面 */
  customPaperMm?: { w: number; h: number } | null;
  marginMm: number;
  /** 首页图头高（mm）；续页改用 continuationMm 的窄条 */
  headerMm: number;
  continuationMm: number;
  /** 页脚高（mm）：每页都印图例条（围岩五色 + 完整程度五档 + 未记录 + 人工覆盖 + 口径一句话） */
  footerMm: number;
  /** 分栏宽度（mm）。说明栏自动吃掉剩余宽度，所以 A3 上不用手改。 */
  columns: {
    depthAxisMm: number;
    coreMm: number;
    classMm: number;
    integrityMm: number;
    rqdMm: number;
    /** 右侧说明栏最小宽度；实际宽度 = max(此值, 剩余宽度) */
    noteMinMm: number;
  };
  /** 说明文字字号（mm 字高）。默认 2.5mm ≈ 7pt，1:100 图面上够用。 */
  textHeightMm: number;
}
export const DEFAULT_COLUMN_OPTIONS: ColumnOptions = {
  scale: 100,
  paper: 'A4',
  landscape: false,
  customPaperMm: null,
  marginMm: 10,
  headerMm: 30,
  continuationMm: 12,
  footerMm: 16,
  columns: {
    depthAxisMm: 14,
    coreMm: 18,
    classMm: 12,
    integrityMm: 12,
    rqdMm: 20,
    noteMinMm: 42,
  },
  textHeightMm: 2.5,
};
export interface NormalizedColumnOptions extends ColumnOptions {
  /** 归一化过程中被纠正的项目，界面要如实显示，不要静默改用户的输入 */
  corrections: string[];
}
const MIN_SCALE = 1;
const MAX_SCALE = 100000;
const MIN_PAPER_MM = 60;
const MAX_PAPER_MM = 5000;
function finiteOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * 只挡误输入，不设业务上限：纸张可以自定义到任意合理幅面（60–5000mm），
 * 比例尺 1:1–1:100000，页边距与栏宽给到"画不出东西"为止。每次纠正都记一条。
 */
export function normalizeColumnOptions(raw: Partial<ColumnOptions> | null | undefined): NormalizedColumnOptions {
  const d = DEFAULT_COLUMN_OPTIONS;
  const src = raw ?? {};
  const corrections: string[] = [];
  const note = (msg: string): void => {
    corrections.push(msg);
  };

  const scale = clampNum(Math.round(finiteOr(src.scale, d.scale)), MIN_SCALE, MAX_SCALE);
  if (!Number.isFinite(Number(src.scale)) || Number(src.scale) !== scale) {
    note(`比例尺取整并限制在 1:${MIN_SCALE}–1:${MAX_SCALE}，实际按 1:${scale}`);
  }

  const paperKey: PaperKey = src.paper === 'A3' ? 'A3' : 'A4';
  if (src.paper != null && src.paper !== 'A3' && src.paper !== 'A4') note('纸张不认识，按 A4');

  const base =
    src.customPaperMm != null
      ? {
          w: clampNum(finiteOr(src.customPaperMm.w, PAPER_SIZES_MM[paperKey].w), MIN_PAPER_MM, MAX_PAPER_MM),
          h: clampNum(finiteOr(src.customPaperMm.h, PAPER_SIZES_MM[paperKey].h), MIN_PAPER_MM, MAX_PAPER_MM),
        }
      : PAPER_SIZES_MM[paperKey];

  const marginMm = clampNum(finiteOr(src.marginMm, d.marginMm), 0, 60);
  const headerMm = clampNum(finiteOr(src.headerMm, d.headerMm), 0, 200);
  const continuationMm = clampNum(finiteOr(src.continuationMm, d.continuationMm), 0, 100);
  const footerMm = clampNum(finiteOr(src.footerMm, d.footerMm), 0, 100);
  const textHeightMm = clampNum(finiteOr(src.textHeightMm, d.textHeightMm), 1, 12);

  const c = src.columns ?? d.columns;
  const columns = {
    depthAxisMm: clampNum(finiteOr(c.depthAxisMm, d.columns.depthAxisMm), 4, 200),
    coreMm: clampNum(finiteOr(c.coreMm, d.columns.coreMm), 4, 300),
    classMm: clampNum(finiteOr(c.classMm, d.columns.classMm), 3, 200),
    integrityMm: clampNum(finiteOr(c.integrityMm, d.columns.integrityMm), 3, 200),
    rqdMm: clampNum(finiteOr(c.rqdMm, d.columns.rqdMm), 6, 300),
    noteMinMm: clampNum(finiteOr(c.noteMinMm, d.columns.noteMinMm), 10, 600),
  };

  return {
    scale,
    paper: paperKey,
    landscape: src.landscape === true,
    customPaperMm: src.customPaperMm != null ? base : null,
    marginMm,
    headerMm,
    continuationMm,
    footerMm,
    columns,
    textHeightMm,
    corrections,
  };
}
const D = DEFAULT_COLUMN_OPTIONS;
export const CHART_SETTING_DEFAULTS: ChartSettings = {
  scale: D.scale,
  paper: D.paper,
  landscape: D.landscape,
  marginMm: D.marginMm,
  headerMm: D.headerMm,
  continuationMm: D.continuationMm,
  footerMm: D.footerMm,
  textHeightMm: D.textHeightMm,
  depthAxisMm: D.columns.depthAxisMm,
  coreMm: D.columns.coreMm,
  classMm: D.columns.classMm,
  integrityMm: D.columns.integrityMm,
  rqdMm: D.columns.rqdMm,
  noteMinMm: D.columns.noteMinMm,
  customPaperW: 0,
  customPaperH: 0,
  exportDpi: 300,
};

/** 键名一律 chart. 前缀（与备份、附件等模块的键不撞） */
export const CHART_SETTING_KEYS: Array<{ key: string; field: keyof ChartSettings; kind: ChartSettingKind }> = [
  { key: 'chart.scale', field: 'scale', kind: 'num' },
  { key: 'chart.paper', field: 'paper', kind: 'paper' },
  { key: 'chart.landscape', field: 'landscape', kind: 'bool' },
  { key: 'chart.marginMm', field: 'marginMm', kind: 'num' },
  { key: 'chart.headerMm', field: 'headerMm', kind: 'num' },
  { key: 'chart.continuationMm', field: 'continuationMm', kind: 'num' },
  { key: 'chart.footerMm', field: 'footerMm', kind: 'num' },
  { key: 'chart.textHeightMm', field: 'textHeightMm', kind: 'num' },
  { key: 'chart.colDepthMm', field: 'depthAxisMm', kind: 'num' },
  { key: 'chart.colCoreMm', field: 'coreMm', kind: 'num' },
  { key: 'chart.colClassMm', field: 'classMm', kind: 'num' },
  { key: 'chart.colIntegrityMm', field: 'integrityMm', kind: 'num' },
  { key: 'chart.colRqdMm', field: 'rqdMm', kind: 'num' },
  { key: 'chart.colNoteMm', field: 'noteMinMm', kind: 'num' },
  { key: 'chart.paperW', field: 'customPaperW', kind: 'num' },
  { key: 'chart.paperH', field: 'customPaperH', kind: 'num' },
  { key: 'chart.exportDpi', field: 'exportDpi', kind: 'num' },
];

/**
 * settings 原文 → 强类型。空串、缺键、手滑写错（"abc"）都回落默认，
 * 绝不让一次误输入毁掉整张图的排版（真正的合法性夹取在 normalizeColumnOptions 里做）。
 */
export function parseChartSettings(raw: Record<string, string | null | undefined>): ChartSettings {
  const out: Record<string, unknown> = { ...CHART_SETTING_DEFAULTS };
  for (const item of CHART_SETTING_KEYS) {
    const v = raw[item.key];
    if (v == null || v === '') continue;
    if (item.kind === 'bool') {
      out[item.field] = v === '1' || v === 'true';
    } else if (item.kind === 'num') {
      const n = Number(v);
      if (Number.isFinite(n)) out[item.field] = n;
    } else {
      out[item.field] = v === 'A3' ? 'A3' : 'A4';
    }
  }
  return out as unknown as ChartSettings;
}

/** 强类型 → 出图参数。自定义幅面要两个值都 >0 才生效（只填一个当没填，避免画出一条纸） */
export function chartSettingsToOptions(s: ChartSettings): ColumnOptions {
  return {
    scale: s.scale,
    paper: s.paper,
    landscape: s.landscape,
    customPaperMm: s.customPaperW > 0 && s.customPaperH > 0 ? { w: s.customPaperW, h: s.customPaperH } : null,
    marginMm: s.marginMm,
    headerMm: s.headerMm,
    continuationMm: s.continuationMm,
    footerMm: s.footerMm,
    columns: {
      depthAxisMm: s.depthAxisMm,
      coreMm: s.coreMm,
      classMm: s.classMm,
      integrityMm: s.integrityMm,
      rqdMm: s.rqdMm,
      noteMinMm: s.noteMinMm,
    },
    textHeightMm: s.textHeightMm,
  };
}
