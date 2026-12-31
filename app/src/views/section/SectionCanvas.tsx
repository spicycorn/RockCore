// 剖面画布：把 sectionModel 算好的孔、段、界线铺成「里程 × 高程」的 SVG。只做绘制，不判数据。
import { MARGIN } from './constants';
import { rockClassColor } from '../../lib/colors';
import type { SectionModel } from '../../engine/sectionModel';
import type { ProfilePoint } from '../../db';

interface SectionCanvasProps {
  model: SectionModel;
  svgRef: React.RefObject<SVGSVGElement | null>;
  width: number;
  height: number;
  onClick: (e: React.MouseEvent<SVGSVGElement>) => void;
  ticks: number[];
  xOf: (stationM: number) => number;
  yOfElev: (elevM: number) => number;
  topElev: number;
  bandW: number;
  draft: readonly ProfilePoint[];
  editingId: number | null;
  onPickBoundary: (b: SectionModel['boundaries'][number]) => void;
}

export function SectionCanvas({
  model,
  svgRef,
  width,
  height,
  onClick,
  ticks,
  xOf,
  yOfElev,
  topElev,
  bandW,
  draft,
  editingId,
  onPickBoundary,
}: SectionCanvasProps) {
  return (
    <svg className="rc-section-svg" ref={svgRef} width={width} height={height} onClick={onClick}>
      <defs>
        <pattern id="rc-unrecorded" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="6" stroke="#9ca3af" strokeWidth="1.4" />
        </pattern>
      </defs>
      {ticks.map((s) => (
        <g key={`st${s}`}>
          <line x1={xOf(s)} y1={MARGIN.t} x2={xOf(s)} y2={height - MARGIN.b} className="rc-section-grid" />
          <text x={xOf(s)} y={height - MARGIN.b + 14} textAnchor="middle" className="rc-section-tick">
            {s.toFixed(0)}
          </text>
        </g>
      ))}
      <text x={MARGIN.l - 8} y={MARGIN.t - 10} textAnchor="end" className="rc-section-tick">
        高程 {topElev.toFixed(1)}
      </text>
      <text x={MARGIN.l - 8} y={height - MARGIN.b} textAnchor="end" className="rc-section-tick">
        里程 →
      </text>

      {model.holes.map((h) => {
        const x = xOf(h.stationM);
        const topE = model.datum.elevationM + h.topRiseM;
        return (
          <g key={h.id}>
            {h.bands.map((b, i) => {
              const y0 = yOfElev(topE - b.depthTopM);
              const y1 = yOfElev(topE - b.depthBottomM);
              const fill = b.kind === 'unrecorded' ? 'url(#rc-unrecorded)' : rockClassColor(b.classKey);
              return (
                <rect
                  key={i}
                  x={x - bandW / 2}
                  y={Math.min(y0, y1)}
                  width={bandW}
                  height={Math.max(Math.abs(y1 - y0), 0.6)}
                  fill={fill}
                  stroke="#475569"
                  strokeWidth={0.4}
                >
                  <title>{`${h.number} 第 ${b.seq ?? '—'} 段 ${b.depthTopM.toFixed(2)}–${b.depthBottomM.toFixed(2)}m：${b.classLabel} / ${b.integrityLabel}${b.overridden ? '（人工）' : ''}`}</title>
                </rect>
              );
            })}
            <line x1={x} y1={yOfElev(topE)} x2={x} y2={yOfElev(topE)} stroke="#0f172a" strokeWidth={1} />
            <text x={x} y={yOfElev(topE) - 6} textAnchor="middle" className="rc-section-hole-label">
              {h.number}
              {h.truncated ? '※' : ''}
            </text>
            <text x={x} y={height - MARGIN.b + 26} textAnchor="middle" className="rc-section-tick">
              {h.stationM.toFixed(1)}m
              {h.offsetM !== 0 ? ` / ${h.offsetM > 0 ? '左' : '右'}${Math.abs(h.offsetM).toFixed(1)}` : ''}
            </text>
            <text x={x + bandW / 2 + 3} y={yOfElev(topE) + 8} className="rc-section-tick">
              {h.elevationFromDb ? `▲${(model.datum.elevationM + h.topRiseM).toFixed(1)}` : '高程未填'}
            </text>
          </g>
        );
      })}

      {model.boundaries.map((b) => {
        if (b.points.length < 2) return null;
        const d = b.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.x)},${yOfElev(p.y)}`).join(' ');
        return (
          <g key={`b${b.id}`}>
            <path
              d={b.kind === 'polygon' ? `${d} Z` : d}
              className={`rc-boundary${editingId === b.id ? ' rc-boundary-sel' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onPickBoundary(b);
              }}
            >
              <title>{`${b.kind === 'polygon' ? '圈定范围' : '分界折线'}${b.note ? `：${b.note}` : ''}（人工圈定，改于 ${b.updatedAt.slice(0, 10)}）点击可选中修改`}</title>
            </path>
          </g>
        );
      })}

      {draft.map((p, i) => (
        <circle key={`dp${i}`} cx={xOf(p.x)} cy={yOfElev(p.y)} r={3.4} fill="#0d9488" />
      ))}
      {draft.length >= 2 && (
        <path
          d={draft.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.x)},${yOfElev(p.y)}`).join(' ')}
          className="rc-boundary-draft"
        />
      )}
    </svg>
  );
}
