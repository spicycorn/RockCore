/**
 * 剖面图视图：剖面线绘制、沿线取孔、里程×高程铺孔、人工地层界线。
 *
 * 三条约定，别在这一页里破：
 * ① 几何与取孔全交给 sectionModel（里程、偏移、半径筛选、灰带、缺项都算好了），
 *    视图只把结构画成像素，不自己判"这个孔该不该进剖面"；
 * ② 地层界线只能是人画的：界线的点是**剖面坐标**（x=里程 m，y=高程 m），
 *    画完就存、改过留时间，图上永远标注"人工圈定"——软件不做地层推断；
 * ③ 出图比例是设置项（毫米/米，横纵各一个），屏幕上看多大与纸上是同一件事，
 *    不做"缩放到窗口"，否则比例尺就成了假话。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../store/app';
import { startImport } from '../components/ImportFlow';
import {
  getSetting,
  listProjectSegments,
  parseProfilePoints,
  setSetting,
  type ProfilePoint,
  type SegmentRow,
} from '../db';
import { saveFileAs } from '../lib/dialogs';
import {
  registerSectionScene,
  serializeSectionSvg,
  writeSectionDxf,
  writeSectionPng,
  writeSectionSvg,
} from '../lib/sectionExport';
import {
  buildSectionModel,
  DEFAULT_SECTION_RADIUS_M,
  parseSectionRadius,
  SECTION_RADIUS_KEY,
  type SectionBoundary,
  type SectionSource,
} from '../engine/sectionModel';
import { Button, EmptyState, Select } from '../components/ui';
import type { DrawMode } from './section/constants';
import { BoundaryTable } from './section/BoundaryTable';
import { buildPlanLayout } from './section/planLayout';
import { PlanPane } from './section/PlanPane';
import { SectionCanvas } from './section/SectionCanvas';
import { SectionNotices } from './section/SectionNotices';
import {
  BAND_MM,
  DEFAULT_MM_PER_M,
  DEFAULT_PNG_DPI,
  DEFAULT_VMM_PER_M,
  KEY_MM_PER_M,
  KEY_PNG_DPI,
  KEY_VMM_PER_M,
  MARGIN,
  MM_PX,
  MODE_LABEL,
  PLAN_H,
  mm,
  num,
} from './section/constants';
import { safeFileName } from '../engine/exportFileName';

export function SectionView() {
  const db = useApp((s) => s.db);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const boreholes = useApp((s) => s.boreholes);
  const profileLines = useApp((s) => s.profileLines);
  const profileLineId = useApp((s) => s.profileLineId);
  const profileBoundaries = useApp((s) => s.profileBoundaries);
  const toast = useApp((s) => s.toast);
  const progressStart = useApp((s) => s.progressStart);
  const progressStep = useApp((s) => s.progressStep);
  const progressEnd = useApp((s) => s.progressEnd);
  const refreshProfileLines = useApp((s) => s.refreshProfileLines);
  const selectProfileLine = useApp((s) => s.selectProfileLine);
  const saveProfileLine = useApp((s) => s.saveProfileLine);
  const removeProfileLine = useApp((s) => s.removeProfileLine);
  const saveProfileBoundary = useApp((s) => s.saveProfileBoundary);
  const removeProfileBoundary = useApp((s) => s.removeProfileBoundary);

  const [radiusM, setRadiusM] = useState(DEFAULT_SECTION_RADIUS_M);
  const [mmPerM, setMmPerM] = useState(DEFAULT_MM_PER_M);
  const [vMmPerM, setVMmPerM] = useState(DEFAULT_VMM_PER_M);
  const [pngDpi, setPngDpi] = useState(DEFAULT_PNG_DPI);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [datumInput, setDatumInput] = useState('');
  const [segments, setSegments] = useState<readonly SegmentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const [mode, setMode] = useState<DrawMode>('none');
  const [draft, setDraft] = useState<ProfilePoint[]>([]);
  const [editingBoundaryId, setEditingBoundaryId] = useState<number | null>(null);
  const [lineName, setLineName] = useState('');
  const [boundaryNote, setBoundaryNote] = useState('');

  // 设置项读回
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const [r, h, v, p] = await Promise.all([
        getSetting(db, SECTION_RADIUS_KEY),
        getSetting(db, KEY_MM_PER_M),
        getSetting(db, KEY_VMM_PER_M),
        getSetting(db, KEY_PNG_DPI),
      ]);
      if (!alive) return;
      setRadiusM(parseSectionRadius(r));
      setMmPerM(num(h, DEFAULT_MM_PER_M));
      setVMmPerM(num(v, DEFAULT_VMM_PER_M));
      setPngDpi(num(p, DEFAULT_PNG_DPI));
    })();
    return (): void => {
      alive = false;
    };
  }, [db]);

  const patchSetting = useCallback(
    (key: string, raw: string, apply: (v: number) => void, fallback: number): void => {
      // 空串当"没填"：回落默认值并写回去，别让下一位打开时看到空框
      const v = raw.trim() === '' ? fallback : num(raw, fallback);
      apply(v);
      if (db != null) void setSetting(db, key, String(v));
    },
    [db],
  );

  const loadSegments = useCallback(async (): Promise<void> => {
    if (db == null || project == null) {
      setSegments([]);
      return;
    }
    const taskId = progressStart(`读取剖面数据（${boreholes.length} 个孔）`, 2, true);
    setLoading(true);
    try {
      progressStep(taskId, { phase: '一条查询取回全项目分段', done: 0 });
      const segs = await listProjectSegments(db, project.id);
      progressStep(taskId, { phase: '铺剖面', done: 1 });
      setSegments(segs);
    } catch (ex) {
      toast('error', `读取剖面数据失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setLoading(false);
      progressEnd(taskId);
    }
  }, [db, project, boreholes.length, progressStart, progressStep, progressEnd, toast]);

  useEffect(() => {
    if (db == null || project == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      await refreshProfileLines();
      if (alive) await loadSegments();
    })();
    return (): void => {
      alive = false;
    };
    // 剖面线数量变化时不重载分段：refreshProfileLines 已经把线读回来了
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, project?.id]);

  const line = profileLines.find((l) => l.id === profileLineId) ?? null;
  const linePoints = useMemo<ProfilePoint[]>(() => {
    if (draft.length >= 2 && mode === 'line') return draft;
    if (line == null) return [];
    try {
      return parseProfilePoints(line.polyline_json);
    } catch {
      return [];
    }
  }, [draft, mode, line]);

  const source = useMemo(
    (): SectionSource => ({
      lineName: line?.name ?? '',
      linePoints,
      holes: boreholes,
      segments,
      boundaries: profileBoundaries.map((b) => {
        // 点列只走 repos 那份严格解析：坏 JSON、非数字点、点数不足一律当"画不出来"，
        // 不让 NaN 点混进剖面模型（画不出线是看得出来的问题，画错线不是）。
        let pts: ProfilePoint[] = [];
        try {
          pts = parseProfilePoints(b.points_json);
        } catch {
          pts = [];
        }
        return { id: b.id, kind: b.kind, points: pts, note: b.note, updated_at: b.updated_at };
      }),
      radiusM,
      datumElevation: datumInput.trim() === '' ? null : Number(datumInput),
    }),
    [line, linePoints, boreholes, segments, profileBoundaries, radiusM, datumInput],
  );

  const model = useMemo(() => buildSectionModel(source), [source]);

  // ---- 剖面画布的尺度（纸面毫米） ----
  const topElev = model.datum.elevationM + Math.max(model.extent.maxRiseM, 0) + 2;
  const viewHeightM = Math.max(model.extent.maxDepthM + 4, 10);
  const svgW = MARGIN.l + mm(model.extent.maxStationM * mmPerM) + mm(24) + MARGIN.r;
  const svgH = MARGIN.t + mm(viewHeightM * vMmPerM) + MARGIN.b;
  const xOf = (stationM: number): number => MARGIN.l + mm(stationM * mmPerM);
  const yOfElev = (elevM: number): number => MARGIN.t + mm((topElev - elevM) * vMmPerM);
  const bandW = mm(BAND_MM);

  const toSectionPoint = (e: React.MouseEvent<SVGSVGElement>): ProfilePoint => {
    const box = e.currentTarget.getBoundingClientRect();
    const stationM = (e.clientX - box.left - MARGIN.l) / MM_PX / mmPerM;
    const elevM = topElev - (e.clientY - box.top - MARGIN.t) / MM_PX / vMmPerM;
    return { x: Math.round(stationM * 10) / 10, y: Math.round(elevM * 10) / 10 };
  };

  const onCanvasClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    if (mode !== 'boundary' && mode !== 'polygon') return;
    setDraft((d) => [...d, toSectionPoint(e)]);
  };

  // ---- 平面小窗：孔位 + 剖面线 ----
  const plan = useMemo(() => buildPlanLayout(boreholes, linePoints), [boreholes, linePoints]);

  const onPlanClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    if (mode !== 'line' || plan == null) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left - plan.pad) / plan.scale + plan.minX;
    const y = (PLAN_H - plan.pad - (e.clientY - box.top)) / plan.scale + plan.minY;
    setDraft((d) => [...d, { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }]);
  };

  // ---- 保存 / 删除 ----
  const doSave = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      if (mode === 'line') {
        const name = lineName.trim() !== '' ? lineName.trim() : `剖面线 ${profileLines.length + 1}`;
        const id = await saveProfileLine(line?.id ?? null, name, draft);
        if (id != null) {
          setDraft([]);
          setMode('none');
          setLineName('');
        }
      } else if (mode === 'boundary' || mode === 'polygon') {
        const id = await saveProfileBoundary(
          editingBoundaryId,
          mode === 'polygon' ? 'polygon' : 'polyline',
          draft,
          boundaryNote.trim(),
        );
        if (id != null) {
          setDraft([]);
          setEditingBoundaryId(null);
          setBoundaryNote('');
          setMode('none');
        }
      }
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    mode,
    draft,
    lineName,
    line?.id,
    editingBoundaryId,
    boundaryNote,
    profileLines.length,
    saveProfileLine,
    saveProfileBoundary,
  ]);

  const startNewLine = (): void => {
    setEditingBoundaryId(null);
    setDraft(linePoints.slice());
    setMode('line');
    setLineName(line?.name ?? '');
  };

  const startBoundary = (kind: 'boundary' | 'polygon'): void => {
    if (profileLineId == null) {
      toast('error', '先画一条剖面线：没有线就没有里程，剖面图无从铺起。');
      return;
    }
    setEditingBoundaryId(null);
    setDraft([]);
    setMode(kind);
  };

  const editBoundary = (b: SectionBoundary): void => {
    setEditingBoundaryId(b.id);
    setDraft(b.points.map((p) => ({ x: p.x, y: p.y })));
    setMode(b.kind === 'polygon' ? 'polygon' : 'boundary');
    setBoundaryNote(b.note);
  };

  const stationTicks = useMemo(() => {
    const step =
      model.extent.maxStationM > 400
        ? 50
        : model.extent.maxStationM > 150
          ? 20
          : model.extent.maxStationM > 40
            ? 10
            : 5;
    const out: number[] = [];
    for (let s = 0; s <= model.extent.maxStationM + 1e-6; s += step) out.push(s);
    return out;
  }, [model.extent.maxStationM]);

  // ---- 导出：DXF（分层，模型空间 1 单位 = 1 米）+ SVG / PNG（屏幕上这张图的原样） ----
  const exportName = useCallback(
    (ext: string): string => {
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return `${safeFileName(project?.name ?? '工程')}_剖面_${safeFileName(line?.name ?? '未命名线')}_${stamp}.${ext}`;
    },
    [project?.name, line?.name],
  );

  const doExportDxf = useCallback(async (): Promise<void> => {
    if (busy || model.holes.length === 0) return;
    const taskId = progressStart('导出剖面 DXF', 3, false);
    setBusy(true);
    try {
      progressStep(taskId, { phase: '等待选择保存位置', done: 0 });
      const path = await saveFileAs(exportName('dxf'), ['dxf']);
      if (path == null) return;
      progressStep(taskId, { phase: '分层生成实体（类别层 / GAP 层 / BOUNDARY 人工界线层）', done: 1 });
      progressStep(taskId, { phase: '写盘', done: 2 });
      const r = await writeSectionDxf(path, model, { withDatum: datumInput.trim() !== '', projectName: project?.name });
      toast('success', `已导出剖面 DXF：${r.holes} 孔、${r.boundaries} 条人工界线单独成层。${path}`);
    } catch (ex) {
      toast('error', `导出剖面 DXF 失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      progressEnd(taskId);
    }
  }, [busy, model, datumInput, project?.name, exportName, progressStart, progressStep, progressEnd, toast]);

  /** 取屏幕上真实渲染的那个 SVG 节点：所见即所导出，绝不为导出另画一套 */
  const serializeSvg = useCallback((): string | null => {
    // 序列化口径搬到 lib/sectionExport.ts：界面与 MCP 用的是同一份
    return serializeSectionSvg(svgRef.current);
  }, []);

  const doExportSvg = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const xml = serializeSvg();
      if (xml == null) {
        toast('error', '画布还没渲染出来，导出不了。');
        return;
      }
      const path = await saveFileAs(exportName('svg'), ['svg']);
      if (path == null) return;
      await writeSectionSvg(path, svgRef.current);
      toast('success', `已导出剖面 SVG（矢量，可在 CAD 或浏览器里继续量）：${path}`);
    } catch (ex) {
      toast('error', `导出 SVG 失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
    }
  }, [busy, serializeSvg, exportName, toast]);

  const doExportPng = useCallback(async (): Promise<void> => {
    if (busy) return;
    const taskId = progressStart('导出剖面 PNG', 2, false);
    setBusy(true);
    try {
      const xml = serializeSvg();
      if (xml == null) {
        toast('error', '画布还没渲染出来，导出不了。');
        return;
      }
      progressStep(taskId, { phase: '等待选择保存位置', done: 0 });
      const path = await saveFileAs(exportName('png'), ['png']);
      if (path == null) return;
      progressStep(taskId, { phase: `按 ${pngDpi} dpi 转位图`, done: 1 });
      const done = await writeSectionPng(path, svgRef.current, { w: svgW, h: svgH }, pngDpi);
      const k = done.dpi / 96;
      toast('success', `已导出剖面 PNG（${Math.round(svgW * k)}×${Math.round(svgH * k)}px）：${path}`);
    } catch (ex) {
      toast('error', `导出 PNG 失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      progressEnd(taskId);
    }
  }, [busy, serializeSvg, exportName, pngDpi, svgW, svgH, progressStart, progressStep, progressEnd, toast]);

  // 把「当前屏幕上的剖面」登记给共用导出层：外部（MCP）导出的 SVG/PNG 就是人眼前这张图。
  // 卸载即注销；没在剖面界面时外部会拿到明确错误，而不是一个空文件。
  useEffect(() => {
    return registerSectionScene({
      svg: () => svgRef.current,
      model: () => model,
      size: () => ({ w: svgW, h: svgH }),
    });
  }, [model, svgW, svgH]);

  if (project == null) {
    return (
      <div className="rc-view">
        <EmptyState title="还没有选择项目" hint="剖面图按项目出：先在左侧选择或新建一个项目，并导入台账。">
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
        <span className="rc-section-label">剖面</span>
        <Select
          value={String(profileLineId ?? '')}
          options={[
            { value: '', label: profileLines.length === 0 ? '（还没有剖面线）' : '（选择剖面线）' },
            ...profileLines.map((l) => ({ value: String(l.id), label: l.name })),
          ]}
          title="当前剖面线：决定哪些孔进剖面、每孔里程多少"
          onChange={(e) => void selectProfileLine(e.target.value === '' ? null : Number(e.target.value))}
        />
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="沿线筛选半径（米）：孔到剖面线的垂直距离超过它就不进剖面，并在图上点名；0 = 不限半径"
        >
          沿线半径 m
          <input
            type="number"
            min={0}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={String(radiusM)}
            onChange={(e) => patchSetting(SECTION_RADIUS_KEY, e.target.value, setRadiusM, DEFAULT_SECTION_RADIUS_M)}
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="横向出图比例：1 米实地画多少毫米（默认 2 ≈ 1:500）。只影响图面大小，不影响数据"
        >
          横向 mm/m
          <input
            type="number"
            min={0.01}
            step={0.1}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={String(mmPerM)}
            onChange={(e) => patchSetting(KEY_MM_PER_M, e.target.value, setMmPerM, DEFAULT_MM_PER_M)}
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="纵向出图比例：1 米实地画多少毫米。想拉开纵向就调大它"
        >
          纵向 mm/m
          <input
            type="number"
            min={0.01}
            step={0.1}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={String(vMmPerM)}
            onChange={(e) => patchSetting(KEY_VMM_PER_M, e.target.value, setVMmPerM, DEFAULT_VMM_PER_M)}
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="导出 PNG 的位图密度（dpi）：只影响位图清晰度与文件大小，不影响 DXF 与 SVG"
        >
          PNG dpi
          <input
            type="number"
            min={30}
            step={10}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={String(pngDpi)}
            onChange={(e) => patchSetting(KEY_PNG_DPI, e.target.value, setPngDpi, DEFAULT_PNG_DPI)}
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-500"
          title="高程基准：留空自动取参与各孔的最低孔口高程；手填则按你给的基准铺纵轴"
        >
          高程基准 m
          <input
            type="text"
            className="h-7 w-20 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            value={datumInput}
            placeholder="自动"
            onChange={(e) => setDatumInput(e.target.value)}
          />
        </label>
        <span className="text-xs text-slate-400">
          {model.holes.length} 孔进剖面 · 线长 {model.line.lengthM.toFixed(1)}m · 里程 0–
          {model.extent.maxStationM.toFixed(1)}m
          {datumInput.trim() === '' ? '' : ` · 基准 ${model.datum.elevationM.toFixed(2)}`}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button
            onClick={() => void doExportDxf()}
            pending={busy}
            disabled={model.holes.length === 0}
            title="导出分层 DXF：围岩类别层 / GAP 未记录层 / BOUNDARY 人工界线层；模型空间 1 单位 = 1 米，可直接量"
          >
            导出 DXF…
          </Button>
          <Button
            onClick={() => void doExportSvg()}
            pending={busy}
            disabled={model.holes.length === 0}
            title="导出屏幕上这张剖面图的矢量版"
          >
            导出 SVG…
          </Button>
          <Button
            onClick={() => void doExportPng()}
            pending={busy}
            disabled={model.holes.length === 0}
            title="按左边的 PNG dpi 导出位图"
          >
            导出 PNG…
          </Button>
          <Button
            onClick={() => void loadSegments()}
            pending={loading}
            title="重新读取全项目分段（改过分段页之后点一下）"
          >
            刷新
          </Button>
        </span>
      </div>

      <div className="rc-toolbar">
        <span className="rc-section-label">绘制</span>
        {(['none', 'line', 'boundary', 'polygon'] as DrawMode[]).map((m) => (
          <Button
            key={m}
            variant={mode === m ? 'primary' : 'default'}
            onClick={() => {
              if (m === 'line') {
                startNewLine();
                return;
              }
              if (m === 'none') {
                setMode('none');
                setDraft([]);
                setEditingBoundaryId(null);
                return;
              }
              startBoundary(m === 'polygon' ? 'polygon' : 'boundary');
            }}
            title={
              m === 'line'
                ? '在左侧平面图上点击落点，点“保存”结束'
                : m === 'boundary'
                  ? '在右侧剖面图上点击落点画一条分界折线（人工圈定，不做地层推断）'
                  : m === 'polygon'
                    ? '在右侧剖面图上点击落点圈定一块范围（风化囊、破碎带等），至少三个点'
                    : '退出绘制'
            }
          >
            {MODE_LABEL[m]}
          </Button>
        ))}
        <Button onClick={() => setDraft((d) => d.slice(0, -1))} disabled={draft.length === 0} title="撤掉刚点的那个点">
          撤销上一点
        </Button>
        <Button
          onClick={() => {
            setDraft([]);
            setEditingBoundaryId(null);
          }}
          disabled={draft.length === 0}
          title="丢掉当前这批点"
        >
          清空
        </Button>
        {(mode === 'boundary' || mode === 'polygon') && (
          <input
            type="text"
            className="h-7 w-44 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
            placeholder="界线备注（如：强风化界线）"
            value={boundaryNote}
            onChange={(e) => setBoundaryNote(e.target.value)}
          />
        )}
        <Button
          variant="primary"
          pending={busy}
          onClick={() => void doSave()}
          disabled={
            (mode === 'line' && draft.length < 2) ||
            ((mode === 'boundary' || mode === 'polygon') && draft.length < (mode === 'polygon' ? 3 : 2))
          }
          title={mode === 'none' ? '先选一种绘制' : `保存（当前 ${draft.length} 个点）`}
        >
          保存{mode === 'line' ? '剖面线' : mode === 'none' ? '' : '界线'}
        </Button>
        <span className="text-xs text-slate-400">
          {mode === 'line'
            ? '在左侧平面图上点击落点；保存时没填名字会自动叫「剖面线 N」。'
            : mode === 'none'
              ? '界线画在剖面图上：横是里程、纵是高程。'
              : `已点 ${draft.length} 个点${editingBoundaryId != null ? '（改的是已选界线）' : ''}`}
        </span>
      </div>

      <div className="rc-view-body">
        <SectionNotices model={model} />

        {profileLines.length === 0 && draft.length < 2 ? (
          <EmptyState
            title="这个项目还没有剖面线"
            hint="剖面线决定哪些孔进剖面、每孔在什么里程。点下面按钮在左侧平面图上按真实孔位点出一条折线（至少两个点）。"
          >
            <Button variant="primary" onClick={startNewLine}>
              画剖面线
            </Button>
          </EmptyState>
        ) : boreholes.length === 0 ? (
          <EmptyState title="这个项目还没有钻孔" hint="剖面是把已有钻孔铺开的图：先建孔并导入台账。">
            <Button onClick={() => startImport()}>去导入</Button>
          </EmptyState>
        ) : (
          <div className="mt-3 flex items-start gap-4">
            <PlanPane
              plan={plan}
              mode={mode}
              draft={draft}
              linePoints={linePoints}
              onPlanClick={onPlanClick}
              lineName={lineName}
              onLineName={setLineName}
              canDelete={profileLineId != null}
              onDeleteLine={() => void removeProfileLine(profileLineId as number)}
              lineLengthM={model.line.lengthM}
              radiusM={radiusM}
            />

            <div className="min-w-0 flex-1 overflow-auto">
              <div className="rc-section-label mb-1">剖面（横=里程，纵=高程；界线为人工圈定）</div>
              <SectionCanvas
                model={model}
                svgRef={svgRef}
                width={Math.max(svgW, 320)}
                height={svgH}
                onClick={onCanvasClick}
                ticks={stationTicks}
                xOf={xOf}
                yOfElev={yOfElev}
                topElev={topElev}
                bandW={bandW}
                draft={draft}
                editingId={editingBoundaryId}
                onPickBoundary={editBoundary}
              />
              <p className="mt-2 text-[0.75rem] text-slate-500 leading-6">
                ※ 表示该孔垂足落在剖面线端点之外，里程按端点截断；灰斜线带是未记录区间，不插值。
                类别填色取自统计页同一批颜色
                {model.holes.some((h) => h.bands.some((b) => b.overridden))
                  ? '；带「人工」的是分段页覆盖过完整性的段'
                  : ''}
                。
              </p>
            </div>
          </div>
        )}

        {model.boundaries.length > 0 && (
          <BoundaryTable
            boundaries={model.boundaries}
            editingId={editingBoundaryId}
            onEdit={editBoundary}
            onRemove={(id) => void removeProfileBoundary(id)}
          />
        )}
      </div>
    </div>
  );
}
