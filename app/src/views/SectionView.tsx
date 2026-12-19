/**
 * 剖面图视图（计划 7·S4）：剖面线绘制、沿线取孔、里程×高程铺孔、人工地层界线。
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
import { getSetting, listProjectSegments, setSetting, type ProfilePoint, type SegmentRow } from '../db/repos';
import { buildSectionDxf, sectionBandLayer, type DxfSectionHole } from '../engine/dxfExport';
import { saveFileAs } from '../lib/dialogs';
import { writeFileBytes } from '../lib/tauri';
import {
  buildSectionModel,
  DEFAULT_SECTION_RADIUS_M,
  parseSectionRadius,
  SECTION_RADIUS_KEY,
  type SectionBoundary,
  type SectionSource,
} from '../engine/sectionModel';
import { rockClassColor } from '../lib/colors';
import { Banner, Button, EmptyState, Select } from '../components/ui';

/** 毫米 → 屏幕像素（96dpi）。纸面毫米是唯一尺度，屏幕只是预览 */
const MM_PX = 96 / 25.4;

const KEY_MM_PER_M = 'section.mmPerM';
const KEY_VMM_PER_M = 'section.vMmPerM';
const KEY_PNG_DPI = 'section.pngDpi';
const DEFAULT_MM_PER_M = 2; // 1m 实地画 2mm ≈ 1:500
const DEFAULT_VMM_PER_M = 2;
const DEFAULT_PNG_DPI = 150;
const MARGIN = { l: 56, t: 28, r: 24, b: 40 };
const BAND_MM = 4; // 一条孔带的纸面宽度
const PLAN_W = 300;
const PLAN_H = 300;

type DrawMode = 'none' | 'line' | 'boundary' | 'polygon';

const num = (raw: string | null | undefined, fallback: number): number => {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback; // 只挡误输入，不设上限
};

/** 纸面毫米 → 像素 */
const mm = (v: number): number => v * MM_PX;

const MODE_LABEL: Record<DrawMode, string> = {
  none: '不画',
  line: '画剖面线',
  boundary: '画分界折线',
  polygon: '圈定范围',
};

export function SectionView() {
  const db = useApp((s) => s.db);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const boreholes = useApp((s) => s.boreholes);
  const profileLines = useApp((s) => s.profileLines);
  const profileLineId = useApp((s) => s.profileLineId);
  const profileBoundaries = useApp((s) => s.profileBoundaries);
  const setTab = useApp((s) => s.setTab);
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
      return JSON.parse(line.polyline_json) as ProfilePoint[];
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
        let pts: ProfilePoint[] = [];
        try {
          pts = JSON.parse(b.points_json) as ProfilePoint[];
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
  const plan = useMemo(() => {
    const pts = boreholes
      .filter((b) => b.orifice_x != null && b.orifice_y != null)
      .map((b) => ({ x: b.orifice_x as number, y: b.orifice_y as number, n: b.number }));
    const all = [...pts, ...linePoints];
    if (all.length === 0) return null;
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const pad = 22;
    const scale = Math.min((PLAN_W - pad * 2) / spanX, (PLAN_H - pad * 2) / spanY);
    // 屏幕上方 = 北（y 大），所以 y 取反
    const fx = (x: number): number => pad + (x - minX) * scale;
    const fy = (y: number): number => PLAN_H - pad - (y - minY) * scale;
    // minX / minY 一起带出去：点击反算坐标时必须用同一组原点，不然画一笔就跳一格
    return { pts, scale, fx, fy, minX, minY, pad };
  }, [boreholes, linePoints]);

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
      const safe = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '_').trim();
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return `${safe(project?.name ?? '工程')}_剖面_${safe(line?.name ?? '未命名线')}_${stamp}.${ext}`;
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
      const holes: DxfSectionHole[] = model.holes.map((h) => ({
        number: h.number,
        stationM: h.stationM,
        orificeElevation: h.elevationM,
        totalDepthM: h.totalDepthM,
        truncated: h.truncated,
        offsetM: h.offsetM,
        bands: h.bands.map((b) => ({
          depthTopM: b.depthTopM,
          depthBottomM: b.depthBottomM,
          layer: b.kind === 'unrecorded' ? 'GAP' : sectionBandLayer(b.classKey),
          label: `${b.classLabel}${b.kind === 'segment' ? ` / ${b.integrityLabel}${b.overridden ? '（人工）' : ''}` : ''}`,
          gap: b.kind === 'unrecorded',
        })),
      }));
      const dxf = buildSectionDxf(holes, {
        datumElevationM: datumInput.trim() === '' ? undefined : model.datum.elevationM,
        title: `${project?.name ?? ''} ${model.line.name} 剖面图（里程×高程）`.trim(),
        boundaries: model.boundaries
          .filter((b) => b.points.length >= 2)
          .map((b) => ({ kind: b.kind, points: b.points.map((p) => ({ x: p.x, y: p.y })), note: b.note })),
        notes: model.notes,
      });
      progressStep(taskId, { phase: '写盘', done: 2 });
      await writeFileBytes(path, new TextEncoder().encode(dxf));
      toast('success', `已导出剖面 DXF：${holes.length} 孔、${model.boundaries.length} 条人工界线单独成层。${path}`);
    } catch (ex) {
      toast('error', `导出剖面 DXF 失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      progressEnd(taskId);
    }
  }, [busy, model, datumInput, project?.name, exportName, progressStart, progressStep, progressEnd, toast]);

  /** 取屏幕上真实渲染的那个 SVG 节点：所见即所导出，绝不为导出另画一套 */
  const serializeSvg = useCallback((): string | null => {
    const root = svgRef.current;
    if (root == null) return null;
    const clone = root.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('style', 'font-family:"Microsoft YaHei",sans-serif');
    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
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
      await writeFileBytes(path, new TextEncoder().encode(xml));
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
      const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = (): void => resolve(el);
          el.onerror = (): void => reject(new Error('SVG 转位图失败'));
          el.src = url;
        });
        const k = pngDpi / 96;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(svgW * k));
        canvas.height = Math.max(1, Math.round(svgH * k));
        const ctx = canvas.getContext('2d');
        if (ctx == null) throw new Error('画布上下文不可用');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve): void => {
          canvas.toBlob(resolve, 'image/png');
        });
        if (blob == null) throw new Error('PNG 编码失败');
        await writeFileBytes(path, new Uint8Array(await blob.arrayBuffer()));
        toast('success', `已导出剖面 PNG（${canvas.width}×${canvas.height}px）：${path}`);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (ex) {
      toast('error', `导出 PNG 失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setBusy(false);
      progressEnd(taskId);
    }
  }, [busy, serializeSvg, exportName, pngDpi, svgW, svgH, progressStart, progressStep, progressEnd, toast]);

  if (project == null) {
    return (
      <div className="rc-view">
        <EmptyState title="还没有选择项目" hint="剖面图按项目出：先在左侧选择或新建一个项目，并在导入页把台账读进来。">
          <Button variant="primary" onClick={() => setTab('import')}>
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
        {model.warnings.length > 0 && (
          <Banner tone="warn" title="铺剖面时发现这些">
            <ul className="list-disc pl-4 leading-6">
              {model.warnings.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </Banner>
        )}
        {model.boundaryErrors.length > 0 && (
          <Banner tone="warn" title="界线数据读不出来（不会替你补点，也不会静默少画）">
            <ul className="list-disc pl-4 leading-6">
              {model.boundaryErrors.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </Banner>
        )}
        {model.excluded.length > 0 && (
          <Banner tone="info" title={`没进剖面的孔（${model.excluded.length} 个）`}>
            <ul className="list-disc pl-4 leading-6">
              {model.excluded.map((e) => (
                <li key={e.id}>
                  {e.number}：{e.reason}
                </li>
              ))}
            </ul>
          </Banner>
        )}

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
            <Button onClick={() => setTab('import')}>去导入</Button>
          </EmptyState>
        ) : (
          <div className="mt-3 flex items-start gap-4">
            <div className="rc-plan-pane">
              <div className="rc-section-label mb-1">平面（孔位与剖面线）</div>
              {plan == null ? (
                <p className="text-xs text-slate-500 leading-6">
                  孔还没有孔口坐标，平面窗画不出来。去钻孔对话框补 X/Y。
                </p>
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
                onChange={(e) => setLineName(e.target.value)}
              />
              <div className="mt-2 flex gap-2">
                <Button
                  onClick={() => void removeProfileLine(profileLineId as number)}
                  disabled={profileLineId == null}
                  title="删除这条剖面线（连带删掉它上面的界线，会先问你）"
                >
                  删除这条线
                </Button>
              </div>
              <p className="mt-2 text-[0.75rem] text-slate-500 leading-6">
                线长 {model.line.lengthM.toFixed(1)}m · 沿线半径 {radiusM === 0 ? '不限' : `${radiusM}m`}
              </p>
            </div>

            <div className="min-w-0 flex-1 overflow-auto">
              <div className="rc-section-label mb-1">剖面（横=里程，纵=高程；界线为人工圈定）</div>
              <svg
                className="rc-section-svg"
                ref={svgRef}
                width={Math.max(svgW, 320)}
                height={svgH}
                onClick={onCanvasClick}
              >
                <defs>
                  <pattern
                    id="rc-unrecorded"
                    width="6"
                    height="6"
                    patternTransform="rotate(45)"
                    patternUnits="userSpaceOnUse"
                  >
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#9ca3af" strokeWidth="1.4" />
                  </pattern>
                </defs>
                {stationTicks.map((s) => (
                  <g key={`st${s}`}>
                    <line x1={xOf(s)} y1={MARGIN.t} x2={xOf(s)} y2={svgH - MARGIN.b} className="rc-section-grid" />
                    <text x={xOf(s)} y={svgH - MARGIN.b + 14} textAnchor="middle" className="rc-section-tick">
                      {s.toFixed(0)}
                    </text>
                  </g>
                ))}
                <text x={MARGIN.l - 8} y={MARGIN.t - 10} textAnchor="end" className="rc-section-tick">
                  高程 {topElev.toFixed(1)}
                </text>
                <text x={MARGIN.l - 8} y={svgH - MARGIN.b} textAnchor="end" className="rc-section-tick">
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
                      <text x={x} y={svgH - MARGIN.b + 26} textAnchor="middle" className="rc-section-tick">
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
                        className={`rc-boundary${editingBoundaryId === b.id ? ' rc-boundary-sel' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          editBoundary(b);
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
          <div className="mt-4">
            <div className="rc-section-label mb-1">这条线上的界线（人工圈定 {model.boundaries.length} 条）</div>
            <table className="rc-table">
              <thead>
                <tr>
                  <th>类型</th>
                  <th>备注</th>
                  <th>点数</th>
                  <th>改于</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {model.boundaries.map((b) => (
                  <tr key={b.id} className={editingBoundaryId === b.id ? 'rc-row-sel' : ''}>
                    <td>{b.kind === 'polygon' ? '圈定范围' : '分界折线'}</td>
                    <td>{b.note || '—'}</td>
                    <td>{b.points.length}</td>
                    <td>{b.updatedAt.slice(0, 10)}</td>
                    <td className="space-x-2">
                      <button className="rc-link" onClick={() => editBoundary(b)}>
                        改这条
                      </button>
                      <button className="rc-link" onClick={() => void removeProfileBoundary(b.id)}>
                        删除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
