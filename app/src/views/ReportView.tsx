/**
 * 成果报表视图（计划 6·S6）：范围选择、A4 分页预览、打印与 Excel 导出。
 *
 * 三条口径写在这里，别在别处再实现一遍：
 * ① 数据一律走 reportModel 装配（占比、抬头三层、缺项都在那边算，视图不推算）；
 * ② 项目范围必须是**一条 join 查询**（listProjectSegments），不许循环逐孔查；
 * ③ 打印按实测结论走：屏幕预览与打印同一份 DOM，纸张由 @page 决定；
 *    导出 Excel 是主交付路径，打印没反应时用导出——两条路并存，不留点了没反应的按钮。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../store/app';
import { startImport } from '../components/ImportFlow';
import {
  assertClassesUpToDate,
  getSetting,
  listProjectSegments,
  listSegments,
  setSetting,
  type BoreholeRow,
  type SegmentRow,
} from '../db';
import {
  buildReportModel,
  parseReportHeaderPrefs,
  parseReportRowsPerPage,
  REPORT_HEADER_PREFS_KEY,
  REPORT_ROWS_PER_PAGE_KEY,
  REPORT_SIGN_MODE_LABEL,
  DEFAULT_REPORT_HEADER_PREFS,
  DEFAULT_REPORT_ROWS_PER_PAGE,
  type ReportHeaderPrefs,
  type ReportModel,
  type ReportRow,
  type ReportSignMode,
} from '../engine/reportModel';
import { buildReportWorkbook, reportFileName, REPORT_TABLE_COLUMNS } from '../engine/reportExport';
import { integrityColor, rockClassColor, textOn } from '../lib/colors';
import { saveFileAs } from '../lib/dialogs';
import { writeFileBytes } from '../lib/tauri';
import { Banner, Button, EmptyState, Select, askConfirmAsync } from '../components/ui';

/** A4 横向在 12mm 边距下大约能印这么多行；超过只是提示，不替用户夹值 */
const A4_LANDSCAPE_FIT_ROWS = 22;

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const n = Math.max(1, size);
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += n) out.push(rows.slice(i, i + n));
  return out;
}

export function ReportView() {
  const db = useApp((s) => s.db);
  const config = useApp((s) => s.config);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const boreholes = useApp((s) => s.boreholes);
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const toast = useApp((s) => s.toast);
  const progressStart = useApp((s) => s.progressStart);
  const progressStep = useApp((s) => s.progressStep);
  const progressEnd = useApp((s) => s.progressEnd);

  const [scope, setScope] = useState<'borehole' | 'project'>('borehole');
  const [signMode, setSignMode] = useState<ReportSignMode>('printed');
  const [rowsPerPage, setRowsPerPage] = useState<number>(DEFAULT_REPORT_ROWS_PER_PAGE);
  const [globals, setGlobals] = useState<ReportHeaderPrefs>({ ...DEFAULT_REPORT_HEADER_PREFS });
  const [data, setData] = useState<{ boreholes: BoreholeRow[]; segments: SegmentRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [printJob, setPrintJob] = useState(false);
  const generatedAt = useMemo(() => new Date().toLocaleDateString('zh-CN'), []);

  // 偏好读回：每页段数与抬头默认值
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const [rows, header] = await Promise.all([
        getSetting(db, REPORT_ROWS_PER_PAGE_KEY),
        getSetting(db, REPORT_HEADER_PREFS_KEY),
      ]);
      if (!alive) return;
      setRowsPerPage(parseReportRowsPerPage(rows));
      setGlobals(parseReportHeaderPrefs(header));
    })();
    return (): void => {
      alive = false;
    };
  }, [db]);

  const reload = useCallback(async (): Promise<void> => {
    if (db == null) {
      setData(null);
      return;
    }
    if (scope === 'borehole') {
      if (borehole == null) {
        setData(null);
        return;
      }
      setLoading(true);
      try {
        setData({ boreholes: [borehole], segments: await listSegments(db, borehole.id) });
      } catch (ex) {
        toast('error', `读取分段失败：${ex instanceof Error ? ex.message : String(ex)}`);
      } finally {
        setLoading(false);
      }
      return;
    }
    if (project == null) {
      setData(null);
      return;
    }
    const holes = boreholes;
    const taskId = progressStart(`读取项目分段（${holes.length} 个孔）`, 2, true);
    setLoading(true);
    try {
      // 一条 join 取回全项目分段：逐孔查就是几十次往返，报表这种全量场景最不该自己造 N+1
      progressStep(taskId, { phase: '一条查询取回全项目分段', done: 0 });
      const segs = await listProjectSegments(db, project.id);
      progressStep(taskId, { phase: '装配报表', done: 1 });
      setData({ boreholes: holes, segments: segs });
    } catch (ex) {
      toast('error', `读取项目分段失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setLoading(false);
      progressEnd(taskId);
    }
  }, [db, scope, borehole, project, boreholes, progressStart, progressStep, progressEnd, toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const patchRows = useCallback(
    (raw: string): void => {
      const v = parseReportRowsPerPage(raw);
      setRowsPerPage(v);
      if (db != null) void setSetting(db, REPORT_ROWS_PER_PAGE_KEY, String(v));
    },
    [db],
  );

  const model = useMemo((): ReportModel | null => {
    if (data == null) return null;
    return buildReportModel({
      scope,
      project:
        project == null
          ? null
          : {
              project_number: project.project_number,
              name: project.name,
              phase: project.phase,
              survey_unit: project.survey_unit,
              compiler: project.compiler,
              reviewer: project.reviewer,
            },
      globals,
      boreholes: data.boreholes,
      segments: data.segments,
      generatedAt,
      signMode,
    });
  }, [data, scope, project, globals, generatedAt, signMode]);

  const pages = useMemo(() => (model == null ? [] : chunk(model.rows, rowsPerPage)), [model, rowsPerPage]);

  const doExport = useCallback(async (): Promise<void> => {
    if (model == null || busy) return;
    const taskId = progressStart('导出成果报表', 3, false);
    setBusy(true);
    try {
      // 导出前对账（报告 D-02）：库里类别与当前口径不一致就停在这里，别把对不上的成果发出去
      if (db != null) await assertClassesUpToDate(db, data?.boreholes.map((b) => b.id) ?? [], config);
      progressStep(taskId, { phase: '等待选择保存位置', done: 0 });
      const path = await saveFileAs(reportFileName(model), ['xlsx']);
      if (path == null) return;
      progressStep(taskId, { phase: '生成工作簿（成果表 / 占比统计 / 口径说明）', done: 1 });
      const bytes = await buildReportWorkbook(model);
      progressStep(taskId, { phase: '写盘', done: 2 });
      await writeFileBytes(path, bytes);
      toast('success', `已导出成果报表：${path}`);
    } catch (ex) {
      toast('error', `导出报表失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      progressEnd(taskId);
    }
  }, [model, busy, db, data, config, progressStart, progressStep, progressEnd, toast]);

  const askPrint = useCallback(async (): Promise<void> => {
    if (model == null) return;
    const ok = await askConfirmAsync({
      title: `打印 ${pages.length} 页 A4 横向（${model.totals.segmentCount} 段）？`,
      detail:
        '打印对话框里请把「缩放」设为 100%、「边距」选「无」：改缩放等于改排版。' +
        '纸顶若多出网址与日期，把「页眉和页脚」取消勾选。' +
        '要交付的正式表格建议直接用「导出 Excel…」，里面已带好同样的表头、填色与签字栏。',
      confirmText: '打开打印',
    });
    if (ok) setPrintJob(true);
  }, [model, pages.length]);

  useEffect(() => {
    if (!printJob) return;
    const timer = window.setTimeout(() => {
      try {
        window.print();
      } catch (ex) {
        toast(
          'error',
          `调起打印失败：${ex instanceof Error ? ex.message : String(ex)}。可改用「导出 Excel…」后在系统里打印。`,
        );
      }
      setPrintJob(false);
    }, 120);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [printJob, toast]);

  if (project == null) {
    return (
      <div className="rc-view">
        <EmptyState title="还没有选择项目" hint="成果报表按项目或单孔出：先在左侧选择或新建一个项目，并导入台账。">
          <Button variant="primary" onClick={() => startImport()}>
            去导入
          </Button>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="rc-view">
      <div className="rc-toolbar">
        <span className="rc-section-label">报表</span>
        <Select
          value={scope}
          options={[
            { value: 'borehole', label: '本孔' },
            { value: 'project', label: '本项目' },
          ]}
          title="出表范围：本孔只出当前孔；本项目一次出全部孔（一条查询取回，不逐孔查）"
          onChange={(e) => setScope(e.target.value === 'project' ? 'project' : 'borehole')}
        />
        <Select
          value={signMode}
          options={[
            { value: 'printed', label: REPORT_SIGN_MODE_LABEL.printed },
            { value: 'blank', label: REPORT_SIGN_MODE_LABEL.blank },
          ]}
          title="表尾签字栏：打印抬头里解析到的人名，或全部留空格供手签"
          onChange={(e) => setSignMode(e.target.value === 'blank' ? 'blank' : 'printed')}
        />
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="每页印多少段：只影响预览与打印的分页，不影响 Excel 里的连续表；不设上限"
        >
          每页段数
          <input
            type="number"
            min={1}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={String(rowsPerPage)}
            onChange={(e) => patchRows(e.target.value)}
          />
        </label>
        <span className="text-xs text-slate-400">
          {model == null
            ? loading
              ? '读取中…'
              : '没有可出表的数据'
            : `${model.totals.boreholeCount} 孔 · ${model.totals.segmentCount} 段 · 总厚 ${model.totals.thicknessM.toFixed(2)}m · ${pages.length} 页`}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button onClick={() => void reload()} pending={loading} title="重新读取分段（改过分段页之后点一下）">
            刷新
          </Button>
          <Button
            onClick={() => void askPrint()}
            disabled={model == null}
            title="调起系统打印（缩放请设 100%、边距设无）"
          >
            打印…
          </Button>
          <Button
            variant="primary"
            pending={busy}
            onClick={() => void doExport()}
            disabled={model == null}
            title="导出三个工作表的正式成果表"
          >
            导出 Excel…
          </Button>
        </span>
      </div>

      <div className="rc-view-body">
        {model == null ? (
          <EmptyState
            title={scope === 'borehole' ? '当前没有选中钻孔' : '本项目还没有钻孔'}
            hint={
              scope === 'borehole'
                ? '范围选「本孔」时先在左侧选一个钻孔，或把范围改成「本项目」。'
                : '先在左侧新建钻孔并导入台账。'
            }
          >
            <Button onClick={() => setScope('project')}>改用本项目范围</Button>
          </EmptyState>
        ) : (
          <>
            {model.missing.length > 0 && (
              <Banner tone="warn" title="交付前先看这几条">
                <ul className="list-disc pl-4 leading-6">
                  {model.missing.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </Banner>
            )}
            {rowsPerPage > A4_LANDSCAPE_FIT_ROWS && (
              <Banner
                tone="info"
                title={`每页 ${rowsPerPage} 段可能超出 A4 横向的可印高度（约 ${A4_LANDSCAPE_FIT_ROWS} 段）`}
              >
                预览里超出的部分会被纸张边界截掉；这是你设的值，软件不替你夹小。导出 Excel
                是一张连续表，不受这个数影响。
              </Banner>
            )}
            <p className="mt-2 text-xs text-slate-500 leading-6">
              预览是 A4 横向分页的打印稿样子（表头 + 分段表 + 表尾签字栏）；占比、缺项与口径说明在导出的 Excel
              里另成两页。 表里的数字与分段页、三维、柱状图同一口径，任何一处不一致都算 bug。
            </p>
            {printJob ? (
              <div
                className="rc-print-host"
                style={
                  {
                    ['--rc-page-w' as string]: '297mm',
                    ['--rc-page-h' as string]: '210mm',
                  } as React.CSSProperties
                }
              >
                <style>{'@page { size: A4 landscape; margin: 0; }'}</style>
                {pages.map((rows, i) => (
                  <div key={i} className="rc-print-page rc-report-page">
                    <ReportPage
                      model={model}
                      rows={rows}
                      pageNo={i + 1}
                      pageCount={pages.length}
                      withTotals={i === pages.length - 1}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-3 flex flex-col items-center gap-4">
                {pages.map((rows, i) => (
                  <div key={i} className="rc-report-page">
                    <ReportPage
                      model={model}
                      rows={rows}
                      pageNo={i + 1}
                      pageCount={pages.length}
                      withTotals={i === pages.length - 1}
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** 一页 A4 横向的打印稿样子：表头图框、分段表、表尾签字栏 */
function ReportPage({
  model,
  rows,
  pageNo,
  pageCount,
  withTotals,
}: {
  model: ReportModel;
  rows: readonly ReportRow[];
  pageNo: number;
  pageCount: number;
  withTotals: boolean;
}) {
  const sign = (name: string): string => (model.signMode === 'blank' ? '' : name);
  const line = model.signMode === 'blank' ? 'rc-sign-blank' : '';
  return (
    <>
      <div className="rc-report-title">{model.title}</div>
      <div className="rc-report-info">
        {model.projectLines.map((l) => (
          <span key={l.label}>
            <b>{l.label}：</b>
            {l.value || '—'}
          </span>
        ))}
      </div>
      <table className="rc-report-table">
        <thead>
          <tr>
            {REPORT_TABLE_COLUMNS.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // key 业务字段打底、行位置兜底：同一孔内序号可以重复，只按「孔 id + 序号」会让 React
            // 报「two children with the same key」并复制/漏渲染行——这是要打印交甲方的表，少一行都不行。
            // 业务字段保证正常数据下身份稳定，位置只在前几个字段完全相同的极端情况下才决定归属。
            <tr key={`${r.boreholeId}-${r.seq}-${r.depthStart.toFixed(3)}-${r.depthEnd.toFixed(3)}-${i}`}>
              <td>{r.boreholeNumber}</td>
              <td>{r.seq}</td>
              <td>{r.depthStart.toFixed(2)}</td>
              <td>{r.depthEnd.toFixed(2)}</td>
              <td>{r.thicknessM.toFixed(2)}</td>
              <td style={{ background: rockClassColor(r.classKey), color: textOn(rockClassColor(r.classKey)) }}>
                {r.classLabel}
              </td>
              <td
                style={{
                  background: integrityColor(r.integrityLevel),
                  color: textOn(integrityColor(r.integrityLevel)),
                }}
              >
                {r.integrityLabel}
              </td>
              <td className={r.overridden ? 'rc-report-strong' : ''}>{r.overridden ? '人工' : ''}</td>
              <td>{r.rqd.toFixed(1)}</td>
              <td>{r.spacingCm.toFixed(1)}</td>
              <td>{r.runCount}</td>
              <td className="rc-report-note">{r.note}</td>
            </tr>
          ))}
          {withTotals && (
            <tr className="rc-report-total">
              <td>{`合计 ${model.totals.segmentCount} 段`}</td>
              <td colSpan={3} />
              <td>{model.totals.thicknessM.toFixed(2)}</td>
              <td colSpan={6}>
                {model.unclassified.count > 0
                  ? `未分类 ${model.unclassified.count} 段（${model.unclassified.thicknessM.toFixed(2)}m）`
                  : ''}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="rc-report-foot">
        <span>
          本页 {rows.length} 段 · 第 {pageNo}/{pageCount} 页{pageNo < pageCount ? ' · 接下页' : ''}
        </span>
        <span>
          编制：<i className={line}>{sign(model.header.compiler) || '\u00A0'}</i>
          {'　'}审核：<i className={line}>{sign(model.header.reviewer) || '\u00A0'}</i>
          {'　'}日期：{model.generatedAt}
        </span>
      </div>
    </>
  );
}
