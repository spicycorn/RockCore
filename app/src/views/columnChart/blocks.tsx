// 图上的一块块内容：表头、图例、一页 SVG、一页里的岩性带分组。坐标都由 columnModel 算好，这里只画。

import { useCallback } from 'react';
import { type ChartBand, type ChartPage, type ColumnChartModel } from '../../engine/columnModel';
import { integrityColor, rockClassColor, textOn } from '../../lib/colors';
import { FONT, GAP_FILL, GAP_LINE, INK, INK_SOFT, LINE, romanToClass } from './constants';

export interface HoverState {
  clientX: number;
  clientY: number;
  band: ChartBand;
  page: ChartPage;
}

// ---------------------------------------------------------------------------
// 一张纸
// ---------------------------------------------------------------------------

export function HeaderBlock({ model }: { model: ColumnChartModel }) {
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

export function LegendStrip({ model }: { model: ColumnChartModel }) {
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

export function BandGroup({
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

export function PageSvg({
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
