/**
 * 标准钻孔柱状图（计划 5·S3 成图，S4 挂标签，S5 加参数条 / 打印 / 导出）。
 *
 * 三个不显然但重要的做法，改这个文件前先看：
 * 1. **SVG 用户单位就是纸面毫米**（viewBox 用 mm，width/height 用 mm×96/25.4 像素）。
 *    这样 1:100 就是「1 m 深度画 10 mm」，屏幕、打印、导出的 SVG 三者尺寸天然一致，
 *    不需要为打印做补偿缩放（Chromium 的毫米忠实度已实测：三页 A4 偏差 < 0.3 mm）。
 * 2. **图面所有颜色与文字都用属性写在 SVG 上**，不依赖 styles.css。
 *    导出的 SVG 拿到浏览器或 CAD 里打开仍然是同一张图，不会变成黑白无字。
 * 3. **本页画什么完全由 columnModel 决定**，视图不做任何数据推算（不在这里判级、
 *    不算间距、不补深度），否则图面会与分段页、三维、DXF 各说各话。
 *
 * 图面口径（用户已定）：不录入岩性，因此**没有岩性栏**，且这句话印在图例上。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../store/app';
import { getSetting, setSetting, type SegmentRow } from '../db/repos';
import {
  buildColumnChartModel,
  chartSettingsToOptions,
  columnChartFileName,
  columnChartPageFileName,
  mmPerM,
  paperPixelSize,
  parseChartSettings,
  CHART_SETTING_DEFAULTS,
  CHART_SETTING_KEYS,
  SCALE_PRESETS,
  type ChartBand,
  type ChartPage,
  type ChartSettings,
  type ColumnChartModel,
} from '../engine/columnModel';
import { RockClass, rockClassNumeral } from '../engine/enums';
import { integrityColor, rockClassColor, textOn } from '../lib/colors';
import { saveFileAs } from '../lib/dialogs';
import { writeFileBytes } from '../lib/tauri';
import { AppDialog, Banner, Button, EmptyState, Field, Select, askConfirmAsync } from '../components/ui';

/** 毫米 → CSS 像素（96dpi 基准）。缩放只在像素上动，mm 坐标一律不变。 */
const PX_PER_MM = 96 / 25.4;
const FONT = "'Microsoft YaHei','Noto Sans SC',system-ui,sans-serif";
const INK = '#1f2937';
const INK_SOFT = '#64748b';
const LINE = '#94a3b8';
const GAP_FILL = '#eef2f6';
const GAP_LINE = '#9aa7b4';

interface HoverState {
  clientX: number;
  clientY: number;
  band: ChartBand;
  page: ChartPage;
}

// ---------------------------------------------------------------------------
// 一张纸
// ---------------------------------------------------------------------------

function HeaderBlock({ model }: { model: ColumnChartModel }) {
  const { header, options, paper } = model;
  const x = model.options.marginMm;
  const width = paper.wMm - model.options.marginMm * 2;
  const rows = Math.ceil(header.fields.length / 3);
  const colW = width / 3;
  const rowH = Math.min(4.6, (options.headerMm - 8) / Math.max(rows, 1));
  const start = model.options.marginMm + 6.5;
  return (
    <g>
      <text x={x} y={start - 2.5} fontSize={4.6} fontWeight={600} fontFamily={FONT} fill={INK}>
        {header.title}
      </text>
      <text x={x + width} y={start - 2.5} fontSize={3} textAnchor="end" fontFamily={FONT} fill={INK_SOFT}>
        {`1:${options.scale} · ${options.paper}${options.landscape ? ' 横向' : ' 纵向'}`}
      </text>
      <line x1={x} y1={start} x2={x + width} y2={start} stroke={INK} strokeWidth={0.35} />
      {header.fields.map((f, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const fx = x + col * colW;
        const fy = start + rowH * (row + 1) - 1.2;
        return (
          <text key={f.label} x={fx} y={fy} fontSize={2.4} fontFamily={FONT} fill={INK}>
            <tspan fill={INK_SOFT}>{`${f.label}：`}</tspan>
            <tspan>{f.value}</tspan>
          </text>
        );
      })}
    </g>
  );
}

function LegendStrip({ model }: { model: ColumnChartModel }) {
  const { paper, options, legend } = model;
  const x = options.marginMm;
  const width = paper.wMm - options.marginMm * 2;
  const top = paper.hMm - options.marginMm - options.footerMm;
  const box = 3.2;
  let cx = x;
  const items = legend.rockClasses.map((r) => ({
    color: rockClassColor(romanToClass(r.numeral)),
    text: `${r.numeral}类 ${r.label}`,
  }));
  const items2 = [
    ...legend.integrities.map((it) => ({ color: integrityColor(it.level), text: it.label })),
    { color: GAP_FILL, text: legend.gapLabel },
    { color: '#ffffff', text: '△ 完整性为人工覆盖' },
  ];
  return (
    <g>
      <line x1={x} y1={top} x2={x + width} y2={top} stroke={LINE} strokeWidth={0.25} />
      {items.map((it) => {
        const node = (
          <g key={it.text}>
            <rect x={cx} y={top + 1.6} width={box} height={box} fill={it.color} stroke={LINE} strokeWidth={0.2} />
            <text x={cx + box + 1} y={top + 4.3} fontSize={2.1} fontFamily={FONT} fill={INK}>
              {it.text}
            </text>
          </g>
        );
        cx += box + 1.4 + it.text.length * 2.05 + 2.5;
        return node;
      })}
      {items2.map((it, i) => {
        const y = top + 6.6 + Math.floor(i / 3) * 4.4;
        const col = i % 3;
        const bx = x + col * (width / 3);
        return (
          <g key={it.text}>
            <rect x={bx} y={y} width={box} height={box} fill={it.color} stroke={LINE} strokeWidth={0.2} />
            <text x={bx + box + 1} y={y + 2.7} fontSize={2.1} fontFamily={FONT} fill={INK}>
              {it.text}
            </text>
          </g>
        );
      })}
      <text
        x={x + width}
        y={paper.hMm - options.marginMm - 1.5}
        fontSize={2.1}
        textAnchor="end"
        fontFamily={FONT}
        fill={INK_SOFT}
      >
        {model.header.caliber}
      </text>
    </g>
  );
}

/** 罗马数字回推类别（图例按类别上色，避免在模型里塞颜色） */
function romanToClass(numeral: string): RockClass {
  const found = ([RockClass.I, RockClass.II, RockClass.III, RockClass.IV, RockClass.V] as RockClass[]).find(
    (c) => rockClassNumeral(c) === numeral,
  );
  return found ?? RockClass.III;
}

function BandGroup({
  model,
  band,
  patternId,
  onEnter,
  onLeave,
}: {
  model: ColumnChartModel;
  band: ChartBand;
  /** 未记录段用的灰斜线图案 id（由所在页定义，跨页 id 不能重名） */
  patternId: string;
  onEnter: (e: React.PointerEvent, band: ChartBand) => void;
  onLeave: () => void;
}) {
  const { plot, options } = model;
  const c = plot.colX;
  const y = band.yMm;
  const h = band.heightMm;
  const seg = band.seg;
  const onPtr = (e: React.PointerEvent): void => {
    onEnter(e, band);
  };
  return (
    <g onPointerEnter={onPtr} onPointerMove={onPtr} onPointerLeave={onLeave}>
      {/* 孔身轮廓：未记录段填灰斜线，分段只画轮廓（岩性未录入，这里不画岩性花纹） */}
      <rect
        x={c.core}
        y={y}
        width={options.columns.coreMm}
        height={h}
        fill={seg == null ? `url(#${patternId})` : '#ffffff'}
        stroke={LINE}
        strokeWidth={0.25}
      />
      {seg == null ? (
        <text
          x={c.core + options.columns.coreMm / 2}
          y={y + Math.min(h / 2 + 1, h - 1)}
          fontSize={2.1}
          textAnchor="middle"
          fontFamily={FONT}
          fill={GAP_LINE}
        >
          未记录
        </text>
      ) : null}

      {/* 围岩类别带 */}
      <rect
        x={c.rockClass}
        y={y}
        width={options.columns.classMm}
        height={h}
        fill={seg?.rockClass == null ? '#f8fafc' : rockClassColor(seg.rockClass)}
        stroke={LINE}
        strokeWidth={0.25}
      />
      {seg?.classNumeral != null && h >= 5 ? (
        <text
          x={c.rockClass + options.columns.classMm / 2}
          y={y + h / 2 + 1.4}
          fontSize={3}
          textAnchor="middle"
          fontFamily={FONT}
          fontWeight={600}
          fill={textOn(rockClassColor(seg.rockClass!))}
        >
          {seg.classNumeral}
        </text>
      ) : null}

      {/* 完整程度带 */}
      <rect
        x={c.integrity}
        y={y}
        width={options.columns.integrityMm}
        height={h}
        fill={seg == null ? '#f8fafc' : integrityColor(seg.level)}
        stroke={LINE}
        strokeWidth={0.25}
      />
      {seg?.overridden ? (
        <path
          d={`M ${c.integrity + options.columns.integrityMm} ${y} l -2.6 0 l 0 2.6 z`}
          fill="#0f172a"
          stroke="none"
        />
      ) : null}
      {seg != null && seg.overridden && h >= 5 ? (
        <text
          x={c.integrity + options.columns.integrityMm / 2}
          y={y + h / 2 + 1.2}
          fontSize={2.2}
          textAnchor="middle"
          fontFamily={FONT}
          fill={INK}
        >
          人工
        </text>
      ) : null}

      {/* 被页界切开的分段：在页内两端标注，避免看图的人以为段在这里结束 */}
      {band.continuedFrom || band.continuedTo ? (
        <text
          x={c.core - 1}
          y={y + (band.continuedFrom ? 2.6 : h - 0.8)}
          fontSize={2}
          fontFamily={FONT}
          textAnchor="end"
          fill="#b91c1c"
        >
          {band.continuedFrom ? '▲接上页' : '接下页▼'}
        </text>
      ) : null}

      <line x1={c.core} y1={y + h} x2={c.note + plot.noteWidthMm} y2={y + h} stroke={LINE} strokeWidth={0.2} />
      <line x1={c.core} y1={y} x2={c.note + plot.noteWidthMm} y2={y} stroke={LINE} strokeWidth={0.2} />
      <rect
        x={c.core}
        y={y}
        width={options.columns.coreMm + options.columns.classMm + options.columns.integrityMm + options.columns.rqdMm}
        height={h}
        fill="transparent"
      />
    </g>
  );
}

function PageSvg({
  model,
  page,
  pxPerMm,
  onEnter,
  onLeave,
  svgRef,
}: {
  model: ColumnChartModel;
  page: ChartPage;
  pxPerMm: number;
  onEnter: (e: React.PointerEvent, band: ChartBand, page: ChartPage) => void;
  onLeave: () => void;
  svgRef?: (el: SVGSVGElement | null) => void;
}) {
  const { paper, options, plot } = model;
  const bandEnter = useCallback(
    (e: React.PointerEvent, band: ChartBand): void => {
      onEnter(e, band, page);
    },
    [onEnter, page],
  );
  const patternId = `rc-gap-hatch-${page.index}`;
  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      width={paper.wMm * pxPerMm}
      height={paper.hMm * pxPerMm}
      viewBox={`0 0 ${paper.wMm} ${paper.hMm}`}
      className="rc-chart-page"
      role="img"
      aria-label={`${model.header.title} 第 ${page.index + 1} 页`}
    >
      <defs>
        <pattern id={patternId} width="1.8" height="1.8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="1.8" height="1.8" fill={GAP_FILL} />
          <line x1="0" y1="0" x2="0" y2="1.8" stroke={GAP_LINE} strokeWidth="0.4" />
        </pattern>
      </defs>
      <rect x={0} y={0} width={paper.wMm} height={paper.hMm} fill="#ffffff" />

      {page.index === 0 ? (
        <HeaderBlock model={model} />
      ) : (
        <g>
          <rect
            x={options.marginMm}
            y={options.marginMm}
            width={paper.wMm - options.marginMm * 2}
            height={options.continuationMm - 2}
            fill="#f1f5f9"
            stroke={LINE}
            strokeWidth={0.2}
          />
          <text
            x={options.marginMm + 2}
            y={options.marginMm + (options.continuationMm - 2) / 2 + 1.2}
            fontSize={2.6}
            fontFamily={FONT}
            fill={INK}
          >
            {page.continuationLabel ?? ''}
          </text>
        </g>
      )}

      <g transform={`translate(${plot.xMm} ${page.plotTopMm})`}>
        {/* 深度轴与刻度 */}
        <line x1={plot.colX.core} y1={0} x2={plot.colX.core} y2={page.plotHeightMm} stroke={INK} strokeWidth={0.3} />
        {page.ticks.map((t) => (
          <g key={`${t.depthM}`}>
            <line
              x1={plot.colX.core - (t.major ? 2.6 : 1.3)}
              y1={t.yMm}
              x2={plot.colX.core}
              y2={t.yMm}
              stroke={t.major ? INK : LINE}
              strokeWidth={t.major ? 0.3 : 0.2}
            />
            {t.label != null ? (
              <text
                x={plot.colX.core - 3.2}
                y={t.yMm + 1}
                fontSize={options.textHeightMm * 0.85}
                textAnchor="end"
                fontFamily={FONT}
                fill={INK}
              >
                {t.label}
              </text>
            ) : null}
          </g>
        ))}

        {/* RQD 网格与标注 */}
        <g>
          <rect
            x={plot.colX.rqd}
            y={0}
            width={options.columns.rqdMm}
            height={page.plotHeightMm}
            fill="#ffffff"
            stroke={LINE}
            strokeWidth={0.25}
          />
          {[0, 50, 100].map((v) => {
            const x = plot.colX.rqd + (v / 100) * options.columns.rqdMm;
            return (
              <g key={v}>
                <line x1={x} y1={0} x2={x} y2={page.plotHeightMm} stroke="#e2e8f0" strokeWidth={0.2} />
                <text x={x} y={-1} fontSize={2} textAnchor="middle" fontFamily={FONT} fill={INK_SOFT}>{`${v}`}</text>
              </g>
            );
          })}
          <text
            x={plot.colX.rqd + options.columns.rqdMm / 2}
            y={-3.6}
            fontSize={2.2}
            textAnchor="middle"
            fontFamily={FONT}
            fill={INK}
          >
            RQD(%)
          </text>
          {page.rqdRuns.map((run, i) => (
            <polyline
              key={i}
              fill="none"
              stroke="#0f766e"
              strokeWidth={0.45}
              points={run.points
                .map(
                  (pt) =>
                    `${plot.colX.rqd + (Math.max(0, Math.min(100, pt.rqd)) / 100) * options.columns.rqdMm},${pt.yMm}`,
                )
                .join(' ')}
            />
          ))}
        </g>

        {/* 分段带 */}
        {page.bands.map((b) => (
          <BandGroup
            key={`${b.depthStart}-${b.kind}`}
            model={model}
            band={b}
            patternId={patternId}
            onEnter={bandEnter}
            onLeave={onLeave}
          />
        ))}

        {/* 说明栏文字（放不下的会被模型推到下一段之后，这里补一根指引线） */}
        <g>
          <line x1={plot.colX.note} y1={0} x2={plot.colX.note} y2={page.plotHeightMm} stroke={LINE} strokeWidth={0.2} />
          {page.notes.map((n, i) => (
            <g key={i}>
              <text
                x={plot.colX.note + 1.4}
                y={n.yMm + options.textHeightMm}
                fontSize={options.textHeightMm}
                fontFamily={FONT}
                fill={INK}
              >
                {n.text}
              </text>
              {n.pushed && n.segId != null ? (
                <line
                  x1={plot.colX.note - 1.2}
                  y1={n.yMm + options.textHeightMm * 0.35}
                  x2={plot.colX.note + 0.8}
                  y2={n.yMm + options.textHeightMm * 0.35}
                  stroke={INK_SOFT}
                  strokeWidth={0.2}
                />
              ) : null}
            </g>
          ))}
        </g>
      </g>

      <LegendStrip model={model} />
      <text
        x={paper.wMm - options.marginMm}
        y={paper.hMm - options.marginMm + 4}
        fontSize={2.4}
        textAnchor="end"
        fontFamily={FONT}
        fill={INK}
      >
        {`第 ${page.index + 1} 页 / 共 ${page.total} 页 · ${page.fromM.toFixed(2)}–${page.toM.toFixed(2)} m`}
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 导出与打印（S5）
//
// 这两条路都必须"看得见结果"：打印走 window.print()（Chromium 的纸张与毫米忠实度
// 已实测），导出走 SVG 序列化 + canvas 位图，两者都从**屏幕上真实存在的
// 那几页节点**取内容，保证"所见即所导出"，绝不用第二套绘制代码去拼一份"应该长这样"的图。
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 复制一页并改成"独立成图"：去掉屏幕专用的类与像素尺寸，只留 mm 坐标与内联样式 */
function clonePage(el: SVGSVGElement, widthAttr: string, heightAttr: string): SVGSVGElement {
  const c = el.cloneNode(true) as SVGSVGElement;
  for (const attr of ['class', 'style', 'role', 'aria-label']) c.removeAttribute(attr);
  if (widthAttr !== '') c.setAttribute('width', widthAttr);
  if (heightAttr !== '') c.setAttribute('height', heightAttr);
  return c;
}

/** 多页竖排成一张矢量图：每页仍是完整纸张，页与页之间不留空隙 */
function assembleSvg(pages: readonly SVGSVGElement[], wMm: number, hMm: number): string {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', `${wMm}mm`);
  root.setAttribute('height', `${hMm * pages.length}mm`);
  root.setAttribute('viewBox', `0 0 ${wMm} ${hMm * pages.length}`);
  pages.forEach((el, i) => {
    const one = clonePage(el, '', '');
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('transform', `translate(0 ${i * hMm})`);
    while (one.firstChild != null) g.appendChild(one.firstChild);
    root.appendChild(g);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = (): void => resolve(img);
    img.onerror = (): void => reject(new Error('图面转位图失败'));
    img.src = src;
  });
}

/** 单页转位图：先把 SVG 当图片解码，再按目标像素尺寸铺满画布（画布底色先刷白） */
async function rasterizePage(el: SVGSVGElement, wMm: number, hMm: number, dpi: number): Promise<Uint8Array> {
  const px = paperPixelSize(wMm, hMm, dpi);
  const one = clonePage(el, String(px.w), String(px.h));
  const xml = new XMLSerializer().serializeToString(one);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = px.w;
    canvas.height = px.h;
    const ctx = canvas.getContext('2d');
    if (ctx == null) throw new Error('浏览器没有提供 2D 画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px.w, px.h);
    ctx.drawImage(img, 0, 0, px.w, px.h);
    const blob = await new Promise<Blob | null>((resolve): void => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (blob == null) throw new Error('PNG 编码失败');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

export function ColumnChartView() {
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const segments = useApp((s) => s.segments);
  const setTab = useApp((s) => s.setTab);
  const db = useApp((s) => s.db);
  const toast = useApp((s) => s.toast);
  const progressStart = useApp((s) => s.progressStart);
  const progressStep = useApp((s) => s.progressStep);
  const progressEnd = useApp((s) => s.progressEnd);

  /** 出图参数：纸张、比例尺、页边距、栏宽、图面字号、导出密度，全部落 settings（键名 chart.*） */
  const [settings, setSettings] = useState<ChartSettings>({ ...CHART_SETTING_DEFAULTS });
  const [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [paramsOpen, setParamsOpen] = useState(false);
  /** 打印期间为真：只渲染纸张，界面上那些条都不上纸 */
  const [printJob, setPrintJob] = useState(false);
  const [busy, setBusy] = useState<'svg' | 'png' | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [fitWidth, setFitWidth] = useState(0);
  /** 屏幕上每一页的 SVG 节点：导出时直接取它们，保证"所见即所导出" */
  const pageEls = useRef(new Map<number, SVGSVGElement>());

  useEffect(() => {
    const el = bodyRef.current;
    if (el == null || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setFitWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 读回出图参数：一次把所有 chart.* 键取回来，别切一次页打十几次库
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const values = await Promise.all(CHART_SETTING_KEYS.map((k) => getSetting(db, k.key)));
      if (!alive) return;
      const map: Record<string, string | null> = {};
      CHART_SETTING_KEYS.forEach((k, i) => {
        map[k.key] = values[i] ?? null;
      });
      setSettings(parseChartSettings(map));
    })();
    return (): void => {
      alive = false;
    };
  }, [db]);

  /** 改一项就立刻落库：出图参数是"跨孔复用"的偏好，不该每次重开都回默认 */
  const patch = useCallback(
    (field: keyof ChartSettings, value: number | boolean | string): void => {
      setSettings((prev) => ({ ...prev, [field]: value }));
      const key = CHART_SETTING_KEYS.find((k) => k.field === field)?.key;
      if (db != null && key != null) void setSetting(db, key, String(value));
    },
    [db],
  );

  const generatedAt = useMemo(() => new Date().toLocaleDateString('zh-CN'), []);
  const options = useMemo(() => chartSettingsToOptions(settings), [settings]);
  const model = useMemo(
    () =>
      buildColumnChartModel(
        {
          project:
            project == null
              ? null
              : {
                  project_number: project.project_number,
                  name: project.name,
                  phase: project.phase,
                },
          borehole,
          segments: segments as readonly SegmentRow[],
          generatedAt,
        },
        options,
      ),
    [project, borehole, segments, options, generatedAt],
  );

  const onEnter = useCallback((e: React.PointerEvent, band: ChartBand, page: ChartPage): void => {
    setHover({ clientX: e.clientX, clientY: e.clientY, band, page });
  }, []);
  const onLeave = useCallback((): void => {
    setHover(null);
  }, []);

  const collectPages = useCallback(
    (): SVGSVGElement[] =>
      model.pages.map((p) => pageEls.current.get(p.index) ?? null).filter((el): el is SVGSVGElement => el != null),
    [model.pages],
  );

  const exportSvg = useCallback(async (): Promise<void> => {
    if (borehole == null || busy != null) return;
    const total = model.pages.length;
    const taskId = progressStart(`导出柱状图 SVG（${total} 页）`, total + 1, false);
    setBusy('svg');
    try {
      progressStep(taskId, { phase: '等待选择保存位置', done: 0 });
      const path = await saveFileAs(columnChartFileName(borehole.number, model.options.scale, 'svg'), ['svg']);
      if (path == null) return;
      progressStep(taskId, { phase: '把每一页拼成一张矢量图', done: 1 });
      const pages = collectPages();
      if (pages.length !== total) throw new Error('有几页还没画出来：先让它显示在窗口里再重试');
      const text = assembleSvg(pages, model.paper.wMm, model.paper.hMm);
      progressStep(taskId, { phase: '写盘', done: total + 1 });
      await writeFileBytes(path, new TextEncoder().encode(text));
      toast('success', `已导出 ${total} 页矢量图：${path}`);
    } catch (ex) {
      toast('error', `导出 SVG 没完成：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(null);
      progressEnd(taskId);
    }
  }, [borehole, busy, model, progressStart, progressStep, progressEnd, toast, collectPages]);

  const exportPng = useCallback(async (): Promise<void> => {
    if (borehole == null || busy != null) return;
    const total = model.pages.length;
    const dpi = Math.max(30, Math.round(settings.exportDpi));
    const taskId = progressStart(`导出柱状图 PNG（${total} 页 · ${dpi}dpi）`, total + 1, false);
    setBusy('png');
    try {
      progressStep(taskId, { phase: '等待选择保存位置', done: 0 });
      const chosen = await saveFileAs(columnChartFileName(borehole.number, model.options.scale, 'png'), ['png']);
      if (chosen == null) return;
      const pages = collectPages();
      if (pages.length !== total) throw new Error('有几页还没画出来：先让它显示在窗口里再重试');
      for (const [i, el] of pages.entries()) {
        progressStep(taskId, { phase: `第 ${i + 1}/${total} 页转位图`, done: i + 1 });
        const bytes = await rasterizePage(el, model.paper.wMm, model.paper.hMm, dpi);
        await writeFileBytes(columnChartPageFileName(chosen, i, total), bytes);
      }
      toast(
        'success',
        total > 1 ? `已导出 ${total} 张 PNG（文件名自动带页码，密度 ${dpi}dpi）` : `已导出 PNG（密度 ${dpi}dpi）`,
      );
    } catch (ex) {
      toast('error', `导出 PNG 没完成：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(null);
      progressEnd(taskId);
    }
  }, [borehole, busy, model, settings.exportDpi, progressStart, progressStep, progressEnd, toast, collectPages]);

  const askPrint = useCallback(async (): Promise<void> => {
    const ok = await askConfirmAsync({
      title: `打印 ${model.pages.length} 页（${model.paper.wMm}×${model.paper.hMm} mm · 1:${model.options.scale}）？`,
      detail:
        '打印对话框里请把「缩放」设为 100%、「边距」选「无」：改缩放等于改比例尺。' +
        '若纸顶多出网址与日期，把「页眉和页脚」取消勾选。' +
        '打印没反应时改用「导出 SVG / 导出 PNG」再交系统打印，效果一样。',
      confirmText: '打开打印',
    });
    if (ok) setPrintJob(true);
  }, [model.pages.length, model.paper.wMm, model.paper.hMm, model.options.scale]);

  // 打印：先让打印专用的那一棵树屏一帧，再调起系统打印。
  // print() 在 Chromium 里是阻塞的，返回后就恢复界面——不恢复就会一直停在"只有纸"的样子。
  useEffect(() => {
    if (!printJob) return;
    const timer = window.setTimeout(() => {
      try {
        window.print();
      } catch (ex) {
        toast(
          'error',
          `调起打印失败：${ex instanceof Error ? ex.message : String(ex)}。可改用「导出 SVG / 导出 PNG」再打印。`,
        );
      }
      setPrintJob(false);
    }, 120);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [printJob, toast]);

  // 必须排在任何提前返回之前：useMemo 写在下面 `borehole == null` 的 return 之后，
  // 于是"没选中孔"和"选中孔"两种渲染的 Hook 数量不一样，React 的 Hook 顺序规则当场就被破掉
  // （rules-of-hooks 实测抓到这一条）。它只读 settings.scale，提到前面不产生任何副作用，数值口径一字未动。
  const scaleOptions = useMemo(() => {
    const list: number[] = [...SCALE_PRESETS];
    if (!list.includes(settings.scale)) list.push(settings.scale);
    return list.sort((a, b) => a - b).map((v) => ({ value: v, label: `1:${v}` }));
  }, [settings.scale]);

  if (borehole == null) {
    return (
      <div className="rc-view">
        <EmptyState
          title="还没有选中钻孔"
          hint="柱状图按单个钻孔出图：先在左侧选择或新建一个钻孔，并在导入页把台账读进来。"
        >
          <Button variant="primary" onClick={() => setTab('import')}>
            去导入
          </Button>
        </EmptyState>
      </div>
    );
  }

  const pxPerMm = PX_PER_MM * zoom;
  const fit = fitWidth > 0 ? Math.max(0.2, (fitWidth - 32) / (model.paper.wMm * PX_PER_MM)) : 1;

  return (
    <div className="rc-view">
      {/* 出图参数条：这些参数决定纸面，与下面的"屏幕上看多大"是两件事 */}
      <div className="rc-toolbar">
        <span className="rc-section-label">出图</span>
        <Select
          value={String(settings.scale)}
          options={scaleOptions}
          title="比例尺：纸面上 1 mm 代表实地多少。1:100 时 1 m 深度画 10 mm"
          onChange={(e) => patch('scale', Number(e.target.value))}
        />
        <Select
          value={settings.paper}
          options={[
            { value: 'A4', label: 'A4' },
            { value: 'A3', label: 'A3' },
          ]}
          title="纸张幅面；要别的尺寸在「出图参数…」里填自定义幅面"
          onChange={(e) => patch('paper', e.target.value)}
        />
        <Button onClick={() => patch('landscape', !settings.landscape)} title="切换横排 / 竖排">
          {settings.landscape ? '横向' : '纵向'}
        </Button>
        <Button onClick={() => setParamsOpen(true)} title="页边距、图头页脚、分栏宽度、图面字号、自定义幅面与导出密度">
          出图参数…
        </Button>
        <span className="text-xs text-slate-400">
          {`${borehole.number} · 孔深 ${model.depthUsed.valueM.toFixed(2)}m（${model.depthUsed.source}）· ${model.pages.length} 页 · 每页约 ${(model.pages[0] != null ? model.pages[0].plotHeightMm / mmPerM(model.options.scale) : 0).toFixed(1)}m · ${model.paper.wMm}×${model.paper.hMm}mm`}
        </span>
      </div>

      <div className="rc-toolbar">
        <span className="rc-section-label">显示</span>
        <Button onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.25).toFixed(2))))} title="缩小">
          缩小
        </Button>
        <span className="rc-num w-14 text-center text-[0.8125rem] text-slate-600">{Math.round(zoom * 100)}%</span>
        <Button onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))} title="放大">
          放大
        </Button>
        <Button onClick={() => setZoom(1)} title="按实际纸张尺寸显示（1 mm = 96dpi 下的 1 mm）">
          1:1 纸面
        </Button>
        <Button onClick={() => setZoom(Number(fit.toFixed(2)))} title="缩放到刚好铺满窗口宽度">
          适应宽度
        </Button>
        <span className="ml-auto flex items-center gap-2">
          <Button onClick={() => void askPrint()} title="调起系统打印（缩放请设 100%、边距设无）">
            打印…
          </Button>
          <Button pending={busy === 'svg'} onClick={() => void exportSvg()} title="导出矢量图，可在浏览器或 CAD 里打开">
            导出 SVG
          </Button>
          <Button
            pending={busy === 'png'}
            onClick={() => void exportPng()}
            title="按导出密度转成位图（多页会自动加页码）"
          >
            导出 PNG
          </Button>
        </span>
      </div>

      <div className="rc-view-body" ref={bodyRef} onPointerLeave={onLeave}>
        {/* 打印时只留纸：界面那一套（工具条、提示条、缩放）由 styles.css 的 @media print 排除 */}
        {printJob ? (
          <div
            className="rc-print-host"
            style={
              {
                ['--rc-page-w' as string]: `${model.paper.wMm}mm`,
                ['--rc-page-h' as string]: `${model.paper.hMm}mm`,
              } as React.CSSProperties
            }
          >
            <style>{`@page { size: ${model.paper.wMm}mm ${model.paper.hMm}mm; margin: 0; }`}</style>
            {model.pages.map((p) => (
              <div key={p.index} className="rc-print-page">
                <PageSvg model={model} page={p} pxPerMm={PX_PER_MM} onEnter={onEnter} onLeave={onLeave} />
              </div>
            ))}
          </div>
        ) : (
          <>
            {model.options.corrections.length > 0 && (
              <Banner tone="warn" title="出图参数已按合法性纠正">
                {model.options.corrections.join('；')}
              </Banner>
            )}
            {model.warnings.length > 0 && (
              <Banner tone="warn" title="出图前要先看这几条">
                {model.warnings.join(' ')}
              </Banner>
            )}
            <div className="mt-3 flex flex-col items-center gap-4">
              {model.pages.map((p) => (
                <PageSvg
                  key={p.index}
                  model={model}
                  page={p}
                  pxPerMm={pxPerMm}
                  onEnter={onEnter}
                  onLeave={onLeave}
                  svgRef={(el) => {
                    if (el == null) pageEls.current.delete(p.index);
                    else pageEls.current.set(p.index, el);
                  }}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {hover?.band.seg != null ? (
        <div
          className="pointer-events-none fixed z-50 rounded border bg-white/95 px-2 py-1.5 text-xs shadow-md"
          style={{ left: hover.clientX + 12, top: hover.clientY + 12, maxWidth: '22rem' }}
        >
          <div className="font-medium text-slate-700">
            {`${hover.band.seg.seq}号段 · ${hover.band.seg.depthStart.toFixed(2)}–${hover.band.seg.depthEnd.toFixed(2)} m`}
          </div>
          <div className="mt-0.5 grid grid-cols-2 gap-x-3 tabular-nums text-slate-600">
            <span>厚 {hover.band.seg.thicknessM.toFixed(2)} m</span>
            <span>回次 {hover.band.seg.runCount}</span>
            <span>n {hover.band.seg.totalPieces}</span>
            <span>S {hover.band.seg.spacingCm} cm</span>
            <span>RQD {hover.band.seg.rqd}%</span>
            <span>类别 {hover.band.seg.classNumeral ?? '未分类'}</span>
          </div>
          {hover.band.seg.overridden ? <div className="mt-0.5 text-slate-500">完整性为人工覆盖</div> : null}
          {hover.band.seg.note ? <div className="mt-0.5 text-slate-500">人工调整：{hover.band.seg.note}</div> : null}
        </div>
      ) : null}

      <ChartParamsDialog
        open={paramsOpen}
        settings={settings}
        onPatch={patch}
        onClose={() => setParamsOpen(false)}
        onReset={() => {
          for (const item of CHART_SETTING_KEYS) patch(item.field, CHART_SETTING_DEFAULTS[item.field]);
          toast('info', '出图参数已回到出厂默认。');
        }}
      />
    </div>
  );
}

/**
 * 出图参数对话框。这里的原则与全局一致：**没有业务上限**，
 * 只有防误输入的合法性夹取（在 normalizeColumnOptions 里做），
 * 所以填了离谱的值不会被偷偷改掉，而是会在图上以警告条的形式说明被夹到哪。
 */
function ChartParamsDialog({
  open,
  settings,
  onPatch,
  onClose,
  onReset,
}: {
  open: boolean;
  settings: ChartSettings;
  onPatch: (field: keyof ChartSettings, value: number | boolean | string) => void;
  onClose: () => void;
  onReset: () => void;
}) {
  const num = (field: keyof ChartSettings, label: string, hint: string, step = 1): React.ReactNode => (
    <Field key={field} label={label} hint={hint}>
      <input
        type="number"
        step={step}
        min={0}
        className="h-7 w-20 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
        value={String(settings[field])}
        onChange={(e) => onPatch(field, Number(e.target.value))}
      />
    </Field>
  );
  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="柱状图出图参数"
      footer={
        <>
          <Button onClick={onReset}>恢复默认</Button>
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <p className="mb-2 text-xs text-slate-500 leading-6">
        这里的数字都是纸面毫米。填 0 就是关掉那一块（如图头、页脚图例条）；
        离谱的值不会被偷偷改掉，但会在图上告诉你被夹到了哪个合法范围。
      </p>
      <div className="grid grid-cols-3 gap-2">
        {num('marginMm', '页边距 (mm)', '四周留白；打印时边距选「无」，纸张尺寸由 @page 决定')}
        {num('headerMm', '图头高 (mm)', '首页抬头信息区高度，0 = 不画图头')}
        {num('continuationMm', '续页条 (mm)', '第二页起的窄条，写孔号与本页深度区间')}
        {num('footerMm', '页脚图例 (mm)', '每页底部的图例条，0 = 不画图例')}
        {num('textHeightMm', '图面字号 (mm)', '说明栏文字高度，2.5mm≈7pt')}
        {num('exportDpi', 'PNG 密度 (dpi)', '导出位图用；300 是打印常用密度')}
      </div>
      <div className="mt-3 rc-section-label">分栏宽度（mm）</div>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {num('depthAxisMm', '深度轴', '刻度与深度数字所在的一栏')}
        {num('coreMm', '孔身', '未记录段在这里画灰斜线（岩性未录入，这里不画岩性花纹）')}
        {num('classMm', '围岩类别', '五色带 + 罗马字')}
        {num('integrityMm', '完整程度', '五档色带，人工覆盖画角标')}
        {num('rqdMm', 'RQD', '0–100 的阶梯折线')}
        {num('noteMinMm', '说明栏最小', '实际宽度会自动吃掉剩余纸宽（A3 上不用手改）')}
      </div>
      <div className="mt-3 rc-section-label">自定义幅面（两个都填才生效，0 = 用 A4/A3）</div>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {num('customPaperW', '纸宽 (mm)', '例如 210 或 297')}
        {num('customPaperH', '纸高 (mm)', '例如 297 或 420')}
      </div>
    </AppDialog>
  );
}
