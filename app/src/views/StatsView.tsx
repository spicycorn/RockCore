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
import ExcelJS from 'exceljs';
import { useApp } from '../store/app';
import {
  effectiveF02,
  finalIntegrityLevel,
  getSetting,
  listProjectSegments,
  setSetting,
  type BoreholeRow,
  type ProjectRow,
  type SegmentRow,
} from '../db/repos';
import {
  groundwaterLabel,
  integrityLevelLabel,
  rockClassText,
  rockHardnessLabel,
  rockHomogeneityLabel,
  rockStructureLabel,
  rockTypeLabel,
  RockClass,
} from '../engine/enums';
import {
  groupByBorehole,
  parseHintHoles,
  RQD_BINS,
  STATS_HINT_HOLES_DEFAULT,
  STATS_HINT_HOLES_KEY,
  summarizeSegments,
  type StatsSegment,
} from '../engine/statsModel';
import { useChart } from '../lib/chart';
import { Button, EmptyState, showContextMenu, SkeletonRows } from '../components/ui';
import { saveFileAs } from '../lib/dialogs';
import { writeFileBytes } from '../lib/tauri';

type StatsRange = 'hole' | 'project';

function caveText(v: boolean | null): string {
  return v == null ? '未定' : v ? '是' : '否';
}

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

/** 成果表行（导出与表格共用一套口径；地下水/洞轴夹角按孔参自动判定后落表） */
function exportRows(
  segments: readonly SegmentRow[],
  boreholeOf: (id: number) => BoreholeRow | null,
  project: ProjectRow | null,
  caveAngleThreshold: number,
  withHoleNumber: boolean,
): string[][] {
  return segments.map((s) => {
    const b = boreholeOf(s.borehole_id);
    const f02 = effectiveF02(s, b, project, caveAngleThreshold);
    const row = [
      String(s.seq),
      s.depth_start.toFixed(2),
      s.depth_end.toFixed(2),
      s.thickness_m.toFixed(2),
      String(s.total_pieces),
      s.spacing_cm.toFixed(2),
      s.rqd.toFixed(2),
      integrityLevelLabel[finalIntegrityLevel(s)],
      rockTypeLabel[f02.rockType],
      rockStructureLabel[f02.structureType],
      rockHardnessLabel[f02.hardnessLevel],
      rockHomogeneityLabel[f02.homogeneity],
      groundwaterLabel[f02.groundwater],
      caveText(f02.caveAxisAngleLessThan30),
      s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass),
      s.basis ?? '',
    ];
    // 项目范围必须能看出每一行属于哪个孔，否则导出去就是几百行无主数据
    return withHoleNumber ? [b?.number ?? `#${s.borehole_id}`, ...row] : row;
  });
}

const EXPORT_HEADERS = [
  '段号',
  '顶深(m)',
  '底深(m)',
  '厚度(m)',
  '回次段数n',
  '平均间距S(cm)',
  'RQD(%)',
  '完整性',
  '岩质',
  '结构类型',
  '坚硬程度',
  '均一性',
  '地下水',
  '洞轴夹角<30°',
  '围岩类别',
  '分类依据',
];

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

  const pieOption = (title: string, data: Iterable<[string, { value: number; color: string }]>) => ({
    animation: false,
    title: { text: title, left: 'center', top: 6, textStyle: { fontSize: 13, color: '#334155' } },
    tooltip: { trigger: 'item', formatter: '{b}：{c} m（{d}%）', confine: true },
    series: [
      {
        type: 'pie',
        radius: ['38%', '62%'],
        center: ['50%', '56%'],
        label: { formatter: '{b} {d}%', fontSize: 11 },
        data: [...data]
          .filter(([, v]) => v.value > 0)
          .map(([name, v]) => ({
            name,
            value: Number(v.value.toFixed(2)),
            itemStyle: { color: v.color },
          })),
      },
    ],
  });

  const clsChart = useChart<HTMLDivElement>(stats == null ? null : pieOption('围岩类别占比（按厚度）', stats.clsSum));
  const integChart = useChart<HTMLDivElement>(stats == null ? null : pieOption('完整性占比（按厚度）', stats.integSum));
  const rqdChart = useChart<HTMLDivElement>(
    stats == null
      ? null
      : {
          animation: false,
          title: { text: 'RQD 分布（按厚度）', left: 'center', top: 6, textStyle: { fontSize: 13, color: '#334155' } },
          tooltip: {
            trigger: 'axis',
            formatter: (p: { name: string; value: number }[]) => `RQD ${p[0].name}：${p[0].value} m`,
            confine: true,
          },
          grid: { left: 56, right: 24, top: 44, bottom: 28 },
          xAxis: { type: 'category', data: [...RQD_BINS], axisLabel: { fontSize: 11 } },
          yAxis: {
            type: 'value',
            name: '厚度(m)',
            nameTextStyle: { fontSize: 10, color: '#64748b' },
            axisLabel: { fontSize: 10 },
          },
          series: [
            {
              type: 'bar',
              barWidth: '55%',
              itemStyle: { color: '#2f5b8f', borderRadius: [3, 3, 0, 0] },
              data: stats.bins.map((v) => Number(v.toFixed(2))),
            },
          ],
        },
  );

  const baseName = () =>
    range === 'hole'
      ? `分段成果_${borehole?.number ?? 'unknown'}`
      : `分段成果_项目_${project?.name ?? project?.id ?? 'unknown'}`;

  const exportExcel = async () => {
    if (activeSegs.length === 0) return;
    const path = await saveFileAs(`${baseName()}.xlsx`, ['xlsx']);
    if (path == null) return;
    const headers = range === 'project' ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('分段成果');
    ws.addRow(headers);
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    for (const r of exportRows(activeSegs, boreholeOf, project, caveThreshold, range === 'project')) ws.addRow(r);
    ws.columns.forEach((col) => {
      col.width = 12;
    });
    ws.getColumn(headers.length).width = 42;
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    const buf = await wb.xlsx.writeBuffer();
    await writeFileBytes(path, new Uint8Array(buf as ArrayBuffer));
    toast('success', `已导出 ${path}`);
  };

  const exportCsv = async () => {
    if (activeSegs.length === 0) return;
    const path = await saveFileAs(`${baseName()}.csv`, ['csv']);
    if (path == null) return;
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const headers = range === 'project' ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
    const text =
      '\ufeff' +
      [headers, ...exportRows(activeSegs, boreholeOf, project, caveThreshold, range === 'project')]
        .map((r) => r.map(esc).join(','))
        .join('\r\n');
    await writeFileBytes(path, new TextEncoder().encode(text));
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
      <div className="rounded-lg border border-line bg-surface min-h-0">
        <div ref={clsChart.ref} className="w-full h-full" />
      </div>
      <div className="rounded-lg border border-line bg-surface min-h-0">
        <div ref={integChart.ref} className="w-full h-full" />
      </div>
      <div className="rounded-lg border border-line bg-surface min-h-0">
        <div ref={rqdChart.ref} className="w-full h-full" />
      </div>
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
          <Button variant="primary" onClick={() => void exportExcel()}>
            导出 Excel 成果表
          </Button>
        </span>
      </div>

      {loading ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2 p-3">
          {/* 读全项目分段与按孔汇总期间给骨架 + 阶段文字，不允许只留状态栏一行小字 */}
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
                <div className="px-2 py-1.5 text-[0.6875rem] text-slate-400">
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
