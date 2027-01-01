/**
 * 统计视图：围岩类别 / 完整性占比（按厚度加权）、RQD 分布，成果表导出（Excel / CSV）。
 *
 * 范围有两种（计划 14·S2）：
 * · 「本孔」——只统计左侧当前选中的钻孔（数据来自 store 里已加载的 segments）；
 * · 「本项目」——一次读全项目分段（repos.listProjectSegments，一条查询），按孔分组再汇总。
 * 两种范围**共用 engine/statsModel 里那一份口径**，不在这里另写一套算法——
 * 两处各写一份迟早分家（DXF 类别层名就是这么错的：两份里有一份整体错了一档）。
 */

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store/app';
import { getSetting, listProjectSegments, setSetting, type BoreholeRow, type SegmentRow } from '../db';
import {
  groupByBorehole,
  parseHintHoles,
  RQD_BINS,
  STATS_HINT_HOLES_DEFAULT,
  STATS_HINT_HOLES_KEY,
  summarizeSegments,
  type StatsSegment,
} from '../engine/statsModel';
import { Button, EmptyState, showContextMenu, SkeletonRows } from '../components/ui';
import { saveFileAs } from '../lib/dialogs';
import { segmentExportBaseName, writeSegmentExport } from '../lib/exports';
import { EXPORT_HEADERS, exportRows } from './statsRows';
import { finalIntegrityLevel } from '../engine/segmentFacts';

type StatsRange = 'hole' | 'project';

/**
 * 段行 → 统计入参。完整性取**最终生效值**（人工覆盖优先于自动判级），
 * 这一步与改造前 StatsView 内联实现里的 `finalIntegrityLevel(s)` 完全等价，
 * 等价性由 engine/__tests__/statsModel.test.ts 钉着。
 */
function toStats(rows: readonly SegmentRow[]): StatsSegment[] {
  return rows.map((s) => ({
    borehole_id: s.borehole_id,
    thickness_m: s.thickness_m,
    rqd: s.rqd,
    rock_class: s.rock_class,
    integrity: finalIntegrityLevel(s),
  }));
}

/** 一行占比：色点区分类别，条长与米数给量感，百分比给结论 */
function BarList({
  title,
  rows,
}: {
  title: string;
  rows: readonly { label: string; value: number; color?: string }[];
}) {
  const shown = rows.filter((r) => r.value > 0);
  const max = Math.max(...shown.map((r) => r.value), 1);
  const sum = shown.reduce((acc, r) => acc + r.value, 0);
  return (
    <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-line bg-surface p-3">
      <div className="mb-2 text-xs font-medium text-slate-600">{title}</div>
      {shown.length === 0 ? (
        <div className="text-xs text-slate-400">暂无数据</div>
      ) : (
        <div className="flex flex-col gap-1.5 overflow-auto">
          {shown.map((r) => (
            <div key={r.label} className="flex items-center gap-2">
              {r.color ? (
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color }} />
              ) : (
                <span className="h-2 w-2 shrink-0" />
              )}
              <span className="w-16 shrink-0 truncate text-xs text-slate-700">{r.label}</span>
              <span className="h-1.5 min-w-0 flex-1 rounded bg-slate-100">
                <span className="block h-1.5 rounded bg-slate-400" style={{ width: `${(r.value / max) * 100}%` }} />
              </span>
              <span className="w-[4.5rem] shrink-0 text-right text-xs tabular-nums text-slate-600">
                {r.value.toFixed(2)} m
              </span>
              <span className="w-11 shrink-0 text-right text-xs tabular-nums text-slate-400">
                {sum > 0 ? ((r.value / sum) * 100).toFixed(1) : '0.0'}%
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function StatsView() {
  const db = useApp((s) => s.db);
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const boreholes = useApp((s) => s.boreholes);
  const caveThreshold = useApp((s) => s.config.thresholds.caveAxisAngleThreshold);
  const segments = useApp((s) => s.segments);
  const toast = useApp((s) => s.toast);

  const [range, setRange] = useState<StatsRange>('hole');
  /** 项目范围的分段缓存；null = 还没读过（切过去会自动读一次） */
  const [projSegs, setProjSegs] = useState<SegmentRow[] | null>(null);
  const [projAt, setProjAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState('');
  const [hintHoles, setHintHoles] = useState(STATS_HINT_HOLES_DEFAULT);

  // 提示阈值是设置项：进页面读一次；读不到就用出厂默认，不为这点事打扰用户
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void getSetting(db, STATS_HINT_HOLES_KEY)
      .then((v) => {
        if (alive) setHintHoles(parseHintHoles(v));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [db]);

  // 换了项目必须丢掉上一个项目的缓存，否则会把 A 项目的数字挂在 B 项目上
  useEffect(() => {
    setProjSegs(null);
    setProjAt(null);
  }, [project?.id]);

  const loadProject = async () => {
    if (db == null || project == null) return;
    setLoading(true);
    try {
      setPhase('读取全项目分段…');
      const rows = await listProjectSegments(db, project.id);
      setPhase('按孔汇总…');
      setProjSegs(rows);
      setProjAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch (e) {
      toast('error', `读取全项目分段失败：${String(e)}`);
    } finally {
      setLoading(false);
      setPhase('');
    }
  };

  const switchTo = (next: StatsRange) => {
    if (next === range) return;
    setRange(next);
    if (next !== 'project') return;
    if (hintHoles > 0 && boreholes.length > hintHoles) {
      toast(
        'info',
        `本项目共 ${boreholes.length} 个孔，要读全部分段，可能要等几秒。提示阈值就在右侧工具条上改（填 0 = 不再提示）——那是提示，不是上限。`,
      );
    }
    if (projSegs == null && !loading) void loadProject();
  };

  // 必须自己 memo 住：直接写三元会每次渲染都造一个新数组，下面 useMemo 的依赖就永远在变，
  // 项目范围下等于每次渲染都把全项目统计重算一遍（lint 的 exhaustive-deps 报的就是这条）
  const activeSegs = useMemo(() => (range === 'hole' ? segments : (projSegs ?? [])), [range, segments, projSegs]);
  const statsRows = useMemo(() => toStats(activeSegs), [activeSegs]);
  const stats = useMemo(() => summarizeSegments(statsRows), [statsRows]);
  const grouping = useMemo(
    () => (range === 'project' ? groupByBorehole(statsRows, boreholes) : null),
    [range, statsRows, boreholes],
  );

  const boreholeOf = (id: number): BoreholeRow | null =>
    range === 'hole' ? borehole : (boreholes.find((b) => b.id === id) ?? null);

  const baseName = () => segmentExportBaseName(range, borehole?.number, project?.name ?? project?.id);

  // 导出只负责「选路径 + 取行」，写文件的口径全在 lib/exports.ts（MCP 也走同一份）
  const exportExcel = async () => {
    if (activeSegs.length === 0) return;
    const path = await saveFileAs(`${baseName()}.xlsx`, ['xlsx']);
    if (path == null) return;
    const headers = range === 'project' ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
    await writeSegmentExport(
      'xlsx',
      path,
      headers,
      exportRows(activeSegs, boreholeOf, project, caveThreshold, range === 'project'),
    );
    toast('success', `已导出 ${path}`);
  };

  const exportCsv = async () => {
    if (activeSegs.length === 0) return;
    const path = await saveFileAs(`${baseName()}.csv`, ['csv']);
    if (path == null) return;
    const headers = range === 'project' ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
    await writeSegmentExport(
      'csv',
      path,
      headers,
      exportRows(activeSegs, boreholeOf, project, caveThreshold, range === 'project'),
    );
    toast('success', `已导出 ${path}`);
  };

  if (range === 'hole' && borehole == null) return <EmptyState title="统计" hint="请先在左侧选择钻孔。" />;
  if (range === 'project' && project == null)
    return <EmptyState title="统计" hint="请先在左侧选择项目（本项目范围要按项目读全部分段）。" />;

  // 两种范围的口径行：数字全部来自同一个 summarizeSegments，只有"范围描述"不同
  const countsLine = (
    <>
      {range === 'hole' ? (
        <>
          共 <b>{activeSegs.length}</b> 段
        </>
      ) : (
        <>
          <b>{boreholes.length}</b> 个孔 · <b>{activeSegs.length}</b> 段
          {projAt != null && <span className="text-slate-400">（读取于 {projAt}）</span>}
        </>
      )}{' '}
      · 总厚 <b>{stats?.totalThickness.toFixed(2)}</b> m · 加权平均 RQD <b>{stats?.weightedRqd.toFixed(1)}</b> % ·
      已分类 <b>{stats?.classified}</b>/{activeSegs.length}
    </>
  );

  const charts = (
    <div className="flex-1 min-h-0 grid grid-cols-3 gap-3">
      <BarList
        title="围岩类别占比（按厚度）"
        rows={[...(stats?.clsSum ?? [])].map(([label, v]) => ({ label, value: v.value, color: v.color }))}
      />
      <BarList
        title="完整性占比（按厚度）"
        rows={[...(stats?.integSum ?? [])].map(([label, v]) => ({ label, value: v.value, color: v.color }))}
      />
      <BarList title="RQD 分布（按厚度）" rows={RQD_BINS.map((label, i) => ({ label, value: stats?.bins[i] ?? 0 }))} />
    </div>
  );

  return (
    <div className="h-full flex flex-col">
      <div
        className="flex items-center gap-2 px-3 py-2 border-b border-line bg-surface"
        onContextMenu={(e) => {
          e.preventDefault();
          showContextMenu(e.clientX, e.clientY, [
            { label: '导出 Excel 成果表…', action: () => void exportExcel() },
            { label: '导出 CSV…', action: () => void exportCsv() },
          ]);
        }}
      >
        <div className="flex items-center gap-1 rounded-md border border-line bg-slate-50 p-0.5">
          <Button variant={range === 'hole' ? 'primary' : 'ghost'} onClick={() => switchTo('hole')}>
            本孔
          </Button>
          <Button variant={range === 'project' ? 'primary' : 'ghost'} onClick={() => switchTo('project')}>
            本项目
          </Button>
        </div>
        <span className="text-sm text-slate-600">{countsLine}</span>
        <span className="ml-auto flex gap-2">
          <label
            className="flex items-center gap-1 text-xs text-slate-600"
            title="孔数超过这个值就在切换「本项目」时提示一句可能要等；0 表示不提示。数值可调、不设上限，也不影响能不能汇总——多少孔都照做。"
          >
            汇总提示孔数
            <input
              type="number"
              min={0}
              step={10}
              className="h-7 w-20 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
              value={hintHoles}
              onChange={(e) => {
                const n = parseHintHoles(e.target.value);
                setHintHoles(n);
                if (db != null) void setSetting(db, STATS_HINT_HOLES_KEY, String(n));
              }}
            />
          </label>
          {range === 'project' && (
            <Button onClick={() => void loadProject()} pending={loading} title="重读全项目分段（分段页改过数据后要用）">
              重新读取
            </Button>
          )}
          <Button onClick={() => void exportCsv()}>导出 CSV</Button>
          {/* 成果页里统计与成果表并排：全页只留一个实心主按钮（下半页的「导出 Excel…」出成果表），
              这边导的是上面这几张统计表，降成普通按钮，两个"导出 Excel"不能抢同一个视线 */}
          <Button
            onClick={() => void exportExcel()}
            title="把上面这几张统计表导成 xlsx。要交付的《围岩分类分段成果表》用下半页的「导出 Excel…」"
          >
            导出统计表
          </Button>
        </span>
      </div>

      {loading ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2 p-3">
          {/* 读全项目分段与按孔汇总期间给骨架 + 阶段文字，不允许只留一行小字 */}
          <div className="text-xs text-slate-500">{phase || '读取中…'}</div>
          <SkeletonRows rows={10} className="rounded-lg border border-line bg-surface" />
        </div>
      ) : stats == null ? (
        range === 'hole' ? (
          <EmptyState title="该孔暂无分段数据" hint="导入 Excel 后自动生成。" />
        ) : (
          <EmptyState
            title="本项目暂无分段数据"
            hint="先在左侧选孔导入 Excel，或点「重新读取」刷新（分段页改过数据后要重读一次）。"
          />
        )
      ) : (
        <div className="flex-1 min-h-0 flex flex-col gap-3 p-3">
          {grouping == null ? (
            charts
          ) : (
            <>
              <div className="h-[44%] min-h-[190px] flex flex-col gap-3">{charts}</div>
              <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-line bg-surface">
                <table className="w-full text-[0.8125rem]">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr className="border-b border-line">
                      <th className="px-2 py-1.5 text-left font-medium">孔号</th>
                      <th className="px-2 py-1.5 text-right font-medium">段数</th>
                      <th className="px-2 py-1.5 text-right font-medium">总厚(m)</th>
                      <th className="px-2 py-1.5 text-right font-medium">加权RQD(%)</th>
                      <th className="px-2 py-1.5 text-right font-medium">未分类段</th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouping.groups.map((g) => (
                      <tr key={g.boreholeId} className="border-b border-line/60 hover:bg-primary-50/40">
                        <td className="px-2 py-1">{g.number}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{g.segmentCount}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {g.stats ? g.stats.totalThickness.toFixed(2) : '—'}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {g.stats ? g.stats.weightedRqd.toFixed(1) : '—'}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {g.stats ? g.segmentCount - g.stats.classified : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {grouping.orphanCount > 0 && (
                  // 库里残留了不属于任何孔的段（刚删过孔没刷新）：点名，绝不静默并进某个孔
                  <div className="px-2 py-1.5 text-xs text-amber-700">
                    另有 {grouping.orphanCount} 段找不到所属钻孔，未计入上表（刷新或重读后会一致）。
                  </div>
                )}
                <div className="px-2 py-1.5 text-[0.75rem] text-slate-400">
                  未分类段照常计入总厚与 RQD 分布，只是不进类别占比；表里没有岩性列——软件不录入岩性。
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
