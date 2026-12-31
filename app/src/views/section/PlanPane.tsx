// 平面窗：真实孔位与剖面线画在一起，画线与命名都在这里；比例换算来自 planLayout（与点击反算共用同一组原点）。
import { Button } from '../../components/ui';
import { PLAN_H, PLAN_W } from './constants';
import type { PlanLayout } from './planLayout';
import type { ProfilePoint } from '../../db';
import type { DrawMode } from './constants';

interface PlanPaneProps {
  plan: PlanLayout | null;
  mode: DrawMode;
  draft: readonly ProfilePoint[];
  linePoints: readonly ProfilePoint[];
  onPlanClick: (e: React.MouseEvent<SVGSVGElement>) => void;
  lineName: string;
  onLineName: (v: string) => void;
  canDelete: boolean;
  onDeleteLine: () => void;
  lineLengthM: number;
  radiusM: number;
}

export function PlanPane({
  plan,
  mode,
  draft,
  linePoints,
  onPlanClick,
  lineName,
  onLineName,
  canDelete,
  onDeleteLine,
  lineLengthM,
  radiusM,
}: PlanPaneProps) {
  return (
    <div className="rc-plan-pane">
      <div className="rc-section-label mb-1">平面（孔位与剖面线）</div>
      {plan == null ? (
        <p className="text-xs text-slate-500 leading-6">孔还没有孔口坐标，平面窗画不出来。去钻孔对话框补 X/Y。</p>
      ) : (
        <svg
          className={`rc-plan-svg${mode === 'line' ? ' rc-plan-svg-draw' : ''}`}
          width={PLAN_W}
          height={PLAN_H}
          onClick={onPlanClick}
        >
          {plan.pts.map((p) => (
            <g key={p.n}>
              <circle cx={plan.fx(p.x)} cy={plan.fy(p.y)} r={3} fill="#64748b" />
              <text x={plan.fx(p.x) + 5} y={plan.fy(p.y) + 3} className="rc-plan-label">
                {p.n}
              </text>
            </g>
          ))}
          <polyline
            points={[...linePoints, ...(mode === 'line' ? draft : [])]
              .map((p) => `${plan.fx(p.x)},${plan.fy(p.y)}`)
              .join(' ')}
            className="rc-plan-line"
          />
          {(mode === 'line' ? draft : []).map((p, i) => (
            <circle key={`d${i}`} cx={plan.fx(p.x)} cy={plan.fy(p.y)} r={4} fill="#0d9488" />
          ))}
        </svg>
      )}
      <input
        type="text"
        className="mt-2 h-7 w-full rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
        placeholder="剖面线名称（留空自动编号）"
        value={lineName}
        onChange={(e) => onLineName(e.target.value)}
      />
      <div className="mt-2 flex gap-2">
        <Button onClick={onDeleteLine} disabled={!canDelete} title="删除这条剖面线（连带删掉它上面的界线，会先问你）">
          删除这条线
        </Button>
      </div>
      <p className="mt-2 text-[0.75rem] text-slate-500 leading-6">
        线长 {lineLengthM.toFixed(1)}m · 沿线半径 {radiusM === 0 ? '不限' : `${radiusM}m`}
      </p>
    </div>
  );
}
