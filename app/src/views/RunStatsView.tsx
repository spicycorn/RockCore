/**
 * 回次明细：入库后的回次记录段（只读）。每行 = 一个记录段，
 * 拆段回次显示 回次-序；碎屑显示 长/块，破碎段显示「破碎」。右键行可按段号过滤。
 */

import { useMemo, useState } from 'react';
import { EmptyState, showContextMenu } from '../components/ui';
import { DevVirtualReadout, useVirtualRows, VirtualSpacers } from '../components/VirtualTable';
import { useApp } from '../store/app';
import type { RunStatRow } from '../db/repos';

export function RunStatsView() {
  const runStats = useApp((s) => s.runStats);
  const boreholeId = useApp((s) => s.boreholeId);
  const dataLoading = useApp((s) => s.dataLoading);
  const [filterRun, setFilterRun] = useState<number | null>(null);

  // 切孔后原来的"只看回次 N"多半在新孔里对不上，会把页面显成"没有数据"，所以换孔就撤掉过滤
  const [lastBorehole, setLastBorehole] = useState(boreholeId);
  if (lastBorehole !== boreholeId) {
    setLastBorehole(boreholeId);
    setFilterRun(null);
  }

  const rows = useMemo(
    () => (filterRun == null ? runStats : runStats.filter((r) => r.run_no === filterRun)),
    [runStats, filterRun],
  );

  // 长表虚拟化：上千个记录段只渲染可视区 + 上下缓冲；顺带只解析窗口内那些行的 pieces
  const vscroll = useVirtualRows<HTMLDivElement>({ count: rows.length });
  const vwindow = vscroll.window;

  if (boreholeId == null) return <EmptyState title="请先选择钻孔" />;
  if (runStats.length === 0 && !dataLoading) {
    return <EmptyState title="该钻孔还没有回次数据" hint="导入 Excel 后，这里显示每个回次记录段的原始量与派生指标。" />;
  }

  const rowMenu = (e: React.MouseEvent, r: RunStatRow) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: `只看回次 ${r.run_no}`, action: () => setFilterRun(r.run_no) },
      { label: '显示全部回次', disabled: filterRun == null, action: () => setFilterRun(null) },
    ]);
  };

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line bg-surface text-[0.8125rem]">
        <span className="text-slate-600">共 {runStats.length} 个记录段</span>
        {dataLoading && <span className="text-xs text-slate-500">载入中…（旧数据先留着显示，不闪白）</span>}
        <DevVirtualReadout rendered={vscroll.rendered} total={rows.length} />
        {filterRun != null && (
          <button
            type="button"
            className="rounded-full border border-primary-300 bg-primary-50 px-2 h-6 text-primary-600"
            onClick={() => setFilterRun(null)}
          >
            只看回次 {filterRun} ✕
          </button>
        )}
        <span className="ml-auto text-xs text-slate-400">
          n = 正常段格数（破碎段不计） · S = 段厚÷n · RQD = ΣL(≥10cm)÷段厚
        </span>
      </div>
      <div className="flex-1 overflow-auto bg-surface" ref={vscroll.scrollRef}>
        <table className="rc-table">
          <thead>
            <tr>
              <th>回次</th>
              <th>深度 (m)</th>
              <th className="rc-num">本段厚(m)</th>
              <th className="rc-num">回次进尺(m)</th>
              <th className="rc-num">n</th>
              <th className="rc-num">节理数 n-1</th>
              <th className="rc-num">S (cm)</th>
              <th className="rc-num">RQD (%)</th>
              <th className="rc-num">取芯率 (%)</th>
              <th className="rc-num">碎屑 长/块·破碎</th>
              <th>段长列表 (cm)</th>
            </tr>
          </thead>
          <tbody>
            <VirtualSpacers padTop={vwindow.padTop} padBottom={0} />
            {rows.slice(vwindow.start, vwindow.end).map((r) => {
              const pieces = parsePieces(r.pieces);
              return (
                <tr key={r.id} data-vrow="1" onContextMenu={(e) => rowMenu(e, r)} title="右键：按回次过滤">
                  <td>{r.part_total > 1 ? `${r.run_no}-${r.part_index}` : r.run_no}</td>
                  <td className="rc-num">
                    {r.depth_start.toFixed(2)} – {r.depth_end.toFixed(2)}
                  </td>
                  <td className="rc-num">{r.run_length_m.toFixed(3)}</td>
                  <td className="rc-num">{r.run_total_length_m.toFixed(3)}</td>
                  <td className="rc-num">{r.total_pieces}</td>
                  <td className="rc-num">{r.joint_count}</td>
                  <td className="rc-num">{r.avg_spacing_cm.toFixed(2)}</td>
                  <td className="rc-num">{r.rqd.toFixed(2)}</td>
                  <td className="rc-num">{r.recovery == null ? '—' : r.recovery.toFixed(1)}</td>
                  <td className="rc-num">
                    {r.broken
                      ? '破碎'
                      : r.frag_count == null
                        ? '—'
                        : `${(r.frag_length_cm ?? 0).toFixed(1)}/${r.frag_count}`}
                  </td>
                  {/* 固定行高是虚拟化的前提：这一列收成单行，完整段长留在 title 里悬停即见（原始数据没丢） */}
                  <td className="text-xs text-slate-500">
                    <div
                      className="max-w-[260px] truncate"
                      title={pieces.length > 0 ? pieces.map((p) => p.toFixed(1)).join('，') : undefined}
                    >
                      {pieces.length > 0 ? pieces.map((p) => p.toFixed(1)).join('，') : '—'}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function parsePieces(json: string): number[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}
