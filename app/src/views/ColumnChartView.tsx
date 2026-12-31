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
import { startImport } from '../components/ImportFlow';
import { getSetting, setSetting, type SegmentRow } from '../db';
import {
  buildColumnChartModel,
  chartSettingsToOptions,
  columnChartFileName,
  mmPerM,
  parseChartSettings,
  CHART_SETTING_DEFAULTS,
  CHART_SETTING_KEYS,
  SCALE_PRESETS,
  type ChartBand,
  type ChartPage,
  type ChartSettings,
} from '../engine/columnModel';
import { saveFileAs } from '../lib/dialogs';
import { registerColumnChartPageSource, writeColumnChartPng, writeColumnChartSvg } from '../lib/columnChartExport';
import { Banner, Button, EmptyState, Select, askConfirmAsync } from '../components/ui';
import { PX_PER_MM } from './columnChart/constants.ts';
import type { HoverState } from './columnChart/blocks.tsx';
import { PageSvg } from './columnChart/blocks.tsx';
import { ChartParamsDialog } from './columnChart/ChartParamsDialog.tsx';

export function ColumnChartView() {
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const segments = useApp((s) => s.segments);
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

  // 把「取屏幕上真实页面」的能力登记给共用导出层：外部（MCP）导出的就是人眼前这几页，
  // 不在别处重画一份。视图卸载即注销，没人看着图时外部会拿到明确错误而不是空文件。
  useEffect(() => {
    if (borehole == null) return;
    return registerColumnChartPageSource({
      pages: collectPages,
      paper: () => model.paper,
      fileName: (ext) => columnChartFileName(borehole.number, model.options.scale, ext),
    });
  }, [borehole, collectPages, model]);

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
      progressStep(taskId, { phase: '写盘', done: total + 1 });
      await writeColumnChartSvg(path, pages, model.paper);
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
      await writeColumnChartPng(chosen, pages, model.paper, dpi, (done) => {
        progressStep(taskId, { phase: `第 ${done}/${total} 页转位图`, done });
      });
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
        <EmptyState title="还没有选中钻孔" hint="柱状图按单个钻孔出图：先在左侧选择或新建一个钻孔，并导入台账。">
          <Button variant="primary" onClick={() => startImport()}>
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
