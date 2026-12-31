/**
 * 三维钻孔模型（用于替代 2D 柱状剖面图）：
 * Three.js 矢量场景，多孔按孔口坐标空间排布，可聚焦单孔；
 * 色带 = 围岩类别，灰色半透明 = 未记录段（绝不插值伪造）；
 * 导出 PNG 与 DXF R2007（3D 模型 + 2D 剖面同文件分图层）。
 * 平面布置图模式保留（复用 buildPlanOption）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { useApp } from '../store/app';
import {
  finalIntegrityLevel,
  getSetting,
  listSegments,
  setSetting,
  type BoreholeRow,
  type SegmentRow,
} from '../db/repos';
import { integrityLevelLabel, RockClass, rockClassNumeral, rockClassText } from '../engine/enums';
import { inclinationToZenith, buildDepthBands } from '../engine/boreholeGeometry';
import { rockClassColor } from '../lib/colors';
import { useChart, dataUrlToBytes } from '../lib/chart';
import { saveFileAs } from '../lib/dialogs';
import { sectionBandLayer, type DxfBorehole } from '../engine/dxfExport';
import { registerBorehole3dScene, writeBorehole3dDxf, writeBorehole3dPng } from '../lib/borehole3dExport';
import { Button, EmptyState, ProgressBar } from '../components/ui';
import { buildPlanOption } from './PlanView';
import {
  bandOfHit,
  parsePerfHintThreshold,
  PERF_HINT_DEFAULT,
  radialSegmentsFor,
  shouldHintPerf,
} from '../engine/holeGeometry';
import {
  buildHoleObjects,
  disposeSharedHoleAssets,
  holeSignature,
  type BandMeshUserData,
  type HoleBuildOptions,
} from '../lib/threeHoles';
import { chunkRanges, CHUNK_DEFAULT, parseChunkSize } from '../engine/perfUtils';

/** 三维性能提示的孔数阈值：设置项（工具条可改，0=不提示）。代码里只留出厂默认与合法性校验。 */
const PERF_HINT_KEY = 'three.perfHintHoles';
/** 读取其余孔分段时每片孔数：设置项（只决定进度回报粒度，不是业务上限） */
const LOAD_CHUNK_KEY = 'three.loadChunkHoles';

const GAP_COLOR = '#9ca3af';
const SCENE_SIZE = 200;

interface Band {
  d0: number;
  d1: number;
  color: string;
  gap: boolean;
  seg: SegmentRow | null;
}

interface HoleModel {
  b: BoreholeRow;
  zenith: number;
  azimuth: number;
  total: number;
  bands: Band[];
  /** 场景坐标（已中心化缩放） */
  collar: THREE.Vector3;
  /** 场景单位 / 米 */
  scale: number;
}

/** 递归释放几何体/材质/精灵纹理（重建与卸载时防泄漏） */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((x) => {
    const m = x as THREE.Mesh;
    // 共享的几何体/材质不能随单个孔的销毁一起释放，否则下一个孔就没材质了
    if (m.geometry != null && m.geometry.userData.shared !== true) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    for (const mm of Array.isArray(mat) ? mat : mat != null ? [mat] : []) {
      (mm as THREE.SpriteMaterial).map?.dispose?.();
      if (mm.userData.shared !== true) mm.dispose();
    }
  });
}

function bandTooltip(h: BoreholeRow, band: Band): string[] {
  const s = band.seg;
  if (s == null) {
    return [`${h.number}　${band.d0.toFixed(1)} – ${band.d1.toFixed(1)} m`, '未记录段（无回次数据）'];
  }
  const cls = s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass);
  return [
    `${h.number}　段 ${s.seq}　${s.depth_start.toFixed(1)} – ${s.depth_end.toFixed(1)} m`,
    `RQD=${s.rqd.toFixed(1)}%　完整性：${integrityLevelLabel[finalIntegrityLevel(s)]}`,
    `围岩类别：${cls}`,
  ];
}

export function Borehole3DView() {
  const db = useApp((s) => s.db);
  const boreholes = useApp((s) => s.boreholes);
  const boreholeId = useApp((s) => s.boreholeId);
  const segments = useApp((s) => s.segments);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const selectBorehole = useApp((s) => s.selectBorehole);
  const toast = useApp((s) => s.toast);

  const [mode, setMode] = useState<'model' | 'plan'>('model');
  const [focusId, setFocusId] = useState<number | 'all'>('all');
  const [hover, setHover] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const [allSegs, setAllSegs] = useState<Record<number, SegmentRow[]>>({});
  const [loadingHoles, setLoadingHoles] = useState<{ done: number; total: number } | null>(null);
  const [exporting, setExporting] = useState<'png' | 'dxf' | null>(null);
  const loadTaskRef = useRef<number | null>(null);
  const [loadChunk, setLoadChunk] = useState<number>(CHUNK_DEFAULT);
  const [perfHint, setPerfHint] = useState<number>(PERF_HINT_DEFAULT);

  // 读取分段时每片多少个孔：也是设置项（不是业务上限，只决定多久回报一次进度），工具条可改
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void getSetting(db, LOAD_CHUNK_KEY).then((raw) => {
      if (alive) setLoadChunk(parseChunkSize(raw));
    });
    return () => {
      alive = false;
    };
  }, [db]);

  // 性能提示阈值从设置里读（不得硬编码；工具条改完立刻生效）
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void getSetting(db, PERF_HINT_KEY).then((raw) => {
      if (alive) setPerfHint(parsePerfHintThreshold(raw));
    });
    return () => {
      alive = false;
    };
  }, [db]);
  const perfHintRef = useRef(perfHint);
  perfHintRef.current = perfHint;

  // 当前孔的段以 store 为准（编辑后实时刷新），其余孔分片加载：边读边画，进度与取消都在状态栏
  useEffect(() => {
    if (db == null) return;
    let cancelled = false;
    void (async () => {
      const targets = boreholes.filter((b) => b.id !== boreholeId);
      if (targets.length === 0) {
        setLoadingHoles(null);
        return;
      }
      const store = useApp.getState();
      const taskId = store.progressStart(`三维：读取其余 ${targets.length} 个孔的分段`, targets.length, true);
      loadTaskRef.current = taskId;
      setLoadingHoles({ done: 0, total: targets.length });
      for (const [start, end] of chunkRanges(targets.length, loadChunk)) {
        // 取消只在片与片之间生效：已经读到的结果照旧可用，不会留下半截状态
        if (cancelled || useApp.getState().taskCancelled(taskId)) break;
        const slice = targets.slice(start, end);
        const entries = await Promise.all(slice.map(async (b) => [b.id, await listSegments(db, b.id)] as const));
        if (cancelled || useApp.getState().taskCancelled(taskId)) break;
        setAllSegs((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
        setLoadingHoles({ done: end, total: targets.length });
        useApp.getState().progressStep(taskId, { phase: `已读取 ${end} / ${targets.length} 孔`, done: end });
      }
      useApp.getState().progressEnd(taskId);
      loadTaskRef.current = null;
      if (!cancelled) setLoadingHoles(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [db, boreholes, boreholeId, loadChunk]);

  const models = useMemo<HoleModel[]>(() => {
    const raw = boreholes.map((b) => {
      const segs = (b.id === boreholeId ? segments : (allSegs[b.id] ?? [])).slice();
      const total = b.total_depth ?? (segs.length > 0 ? Math.max(...segs.map((s) => s.depth_end)) : 0);
      const bands: Band[] = buildDepthBands(segs, total).map((x) => ({
        d0: x.d0,
        d1: x.d1,
        color:
          x.seg == null
            ? GAP_COLOR
            : rockClassColor(x.seg.rock_class == null ? undefined : (x.seg.rock_class as RockClass)),
        gap: x.seg == null,
        seg: x.seg,
      }));
      return {
        b,
        zenith: b.inclination_angle == null ? 0 : inclinationToZenith(b.inclination_angle),
        azimuth: b.azimuth ?? 0,
        total,
        bands,
      };
    });

    // 孔口坐标：全缺时沿 X 轴排开（合成布局）
    const hasCoord = raw.some(({ b }) => b.orifice_x != null && b.orifice_y != null);
    const pts = raw.map(({ b }, i) => {
      const ex = hasCoord ? (b.orifice_x ?? 0) : i * 25;
      const ey = hasCoord ? (b.orifice_y ?? 0) : 0;
      const ez = b.orifice_elevation ?? 0;
      return { ex, ey, ez };
    });

    // 孔底点（东/北/高程）
    const bottomOf = (m: { zenith: number; azimuth: number; total: number }, i: number) => {
      const z = m.zenith * (Math.PI / 180),
        a = m.azimuth * (Math.PI / 180);
      const d = m.total;
      return {
        x: pts[i].ex + d * Math.sin(z) * Math.sin(a),
        y: pts[i].ey + d * Math.sin(z) * Math.cos(a),
        z: pts[i].ez - d * Math.cos(z),
      };
    };
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    raw.forEach((m, i) => {
      const bt = bottomOf(m, i);
      for (const p of [{ x: pts[i].ex, y: pts[i].ey, z: pts[i].ez }, bt]) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
    });
    if (!Number.isFinite(minX)) {
      minX = maxX = minY = maxY = minZ = maxZ = 0;
    }
    const cx = (minX + maxX) / 2,
      cy = (minY + maxY) / 2,
      cz = (minZ + maxZ) / 2;
    const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 10);
    const s = SCENE_SIZE / size;
    const toScene = (x: number, y: number, z: number) => new THREE.Vector3((x - cx) * s, (z - cz) * s, -(y - cy) * s);

    return raw.map((m, i) => ({ ...m, collar: toScene(pts[i].ex, pts[i].ey, pts[i].ez), scale: s }));
    // 依赖里没有 project：这段计算只读孔清单与分段，挂上 project 会让"改项目抬头"也触发整场景重建
  }, [boreholes, boreholeId, segments, allSegs]);

  const selectRef = useRef(selectBorehole);
  selectRef.current = selectBorehole;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const contentRef = useRef<THREE.Group | null>(null);
  const holeGroupsRef = useRef<Map<number, THREE.Group>>(new Map());
  /** 每个孔上次建好的签名：签名没变就不重建这个孔 */
  const builtSigRef = useRef<Map<number, string>>(new Map());
  const staticRootRef = useRef<THREE.Group | null>(null);
  const focusRef = useRef<number | 'all'>('all');
  focusRef.current = focusId;
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const fitKeyRef = useRef('');

  // —— 渲染器 / 相机 / 控制器（挂载一次） ——
  useEffect(() => {
    const el = containerRef.current;
    if (el == null) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
    camera.position.set(SCENE_SIZE * 1.1, SCENE_SIZE * 0.7, SCENE_SIZE * 1.3);
    cameraRef.current = camera;
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controlsRef.current = controls;

    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dir = new THREE.DirectionalLight(0xffffff, 1.2);
    dir.position.set(1, 2, 1.5);
    scene.add(dir);

    const content = new THREE.Group();
    scene.add(content);
    contentRef.current = content;

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const pick = (ev: PointerEvent | MouseEvent): { hole: HoleModel; band: Band } | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster
        .intersectObjects(content.children, true)
        .find((h) => (h.object.userData as Partial<BandMeshUserData>).bandOfVertex != null && h.face != null);
      if (hit?.face == null) return null;
      const ud = hit.object.userData as BandMeshUserData;
      // 合批之后一段不再是独立网格：由命中面的第一个顶点反查它属于哪一段，悬停与点击仍精确到段
      const bandIdx = bandOfHit(ud.bandOfVertex, hit.face.a);
      if (bandIdx < 0) return null;
      return { hole: ud.hole as HoleModel, band: ud.bands[bandIdx] as Band };
    };
    const onMove = (ev: PointerEvent) => {
      const p = pick(ev);
      if (p == null) {
        setHover(null);
        renderer.domElement.style.cursor = 'default';
        return;
      }
      renderer.domElement.style.cursor = 'pointer';
      const rect = el.getBoundingClientRect();
      setHover({ x: ev.clientX - rect.left + 12, y: ev.clientY - rect.top + 12, lines: bandTooltip(p.hole.b, p.band) });
    };
    const onLeave = () => setHover(null);
    const onClick = (ev: MouseEvent) => {
      const p = pick(ev);
      if (p != null) void selectRef.current(p.hole.b.id);
    };
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerleave', onLeave);
    renderer.domElement.addEventListener('click', onClick);

    let raf = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (w > 0 && h > 0) {
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      renderer.domElement.removeEventListener('click', onClick);
      controls.dispose();
      if (contentRef.current != null) disposeObject(contentRef.current);
      disposeSharedHoleAssets();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      rendererRef.current = null;
      contentRef.current = null;
    };
  }, []);

  // —— 场景内容（数据变化时重建） ——
  useEffect(() => {
    const content = contentRef.current,
      camera = cameraRef.current,
      controls = controlsRef.current;
    if (content == null || camera == null || controls == null) return;

    // 静态要素（地面网格、洞轴线）整体重建；孔只重建签名变了的那些
    if (staticRootRef.current != null) {
      disposeObject(staticRootRef.current);
      content.remove(staticRootRef.current);
    }
    const staticRoot = new THREE.Group();
    staticRootRef.current = staticRoot;
    content.add(staticRoot);

    const grid = new THREE.GridHelper(SCENE_SIZE * 1.3, 26, 0xcbd5e1, 0xe8edf3);
    grid.position.y = SCENE_SIZE / 2 + 4;
    staticRoot.add(grid);

    /** 孔口显示半径（场景单位） */
    const radius = Math.max(1.6, SCENE_SIZE * 0.008);
    const hint = perfHintRef.current;
    const opts: HoleBuildOptions = {
      radius,
      // 超过性能提示阈值就降采样（圆周 10 到 6）并省掉孔号标签；阈值是设置项，工具条可改，0 表示不提示
      radialSegments: radialSegmentsFor(models.length, hint),
      labels: !shouldHintPerf(models.length, hint),
    };

    // 增量重建：编辑一段只重建那一孔，不再把整个场景推倒重来
    const seen = new Set<number>();
    for (const m of models) {
      seen.add(m.b.id);
      const sig = holeSignature(m, opts);
      if (builtSigRef.current.get(m.b.id) === sig) continue;
      const old = holeGroupsRef.current.get(m.b.id);
      if (old != null) {
        disposeObject(old);
        content.remove(old);
      }
      const g = buildHoleObjects(m, opts);
      g.visible = focusRef.current === 'all' || focusRef.current === m.b.id;
      holeGroupsRef.current.set(m.b.id, g);
      builtSigRef.current.set(m.b.id, sig);
      content.add(g);
    }
    for (const [id, g] of holeGroupsRef.current) {
      if (seen.has(id)) continue;
      disposeObject(g);
      content.remove(g);
      holeGroupsRef.current.delete(id);
      builtSigRef.current.delete(id);
    }

    // 洞轴线（过孔口质心，水平，青色）
    const caveAz = project?.cave_axis_azimuth;
    if (caveAz != null && models.length > 0) {
      const c = new THREE.Vector3();
      for (const m of models) c.add(m.collar);
      c.multiplyScalar(1 / models.length);
      const a = caveAz * (Math.PI / 180);
      const dirV = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)).normalize();
      const L = SCENE_SIZE * 1.4;
      const geo = new THREE.BufferGeometry().setFromPoints([
        c.clone().addScaledVector(dirV, -L / 2),
        c.clone().addScaledVector(dirV, L / 2),
      ]);
      staticRoot.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x06b6d4 })));
    }

    controls.target.set(0, 0, 0);
    // 仅在孔集合变化时复位视角，编辑段数据不打乱当前观察角度
    const fitKey = models.map((m) => m.b.id).join(',');
    if (fitKeyRef.current !== fitKey) {
      fitKeyRef.current = fitKey;
      camera.position.set(SCENE_SIZE * 1.1, SCENE_SIZE * 0.7, SCENE_SIZE * 1.3);
      camera.lookAt(0, 0, 0);
    }
    controls.update();
  }, [models, project, perfHint]);

  // 聚焦切换（不重建场景）
  useEffect(() => {
    for (const [id, g] of holeGroupsRef.current) g.visible = focusId === 'all' || id === focusId;
  }, [focusId, models]);

  // 平面布置图模式
  const planOption = useMemo(
    () => (mode === 'plan' ? buildPlanOption(boreholes, project?.cave_axis_azimuth ?? null, boreholeId) : null),
    [mode, boreholes, project, boreholeId],
  );
  const { ref: planRef, getChart } = useChart<HTMLDivElement>(planOption);

  /** 取当前画面的 PNG 字节：平面＝echarts 实例，三维＝当前帧（preserveDrawingBuffer: true）；取不到返回 null */
  const capturePng = useCallback((): Uint8Array | null => {
    if (mode === 'plan') {
      const chart = getChart();
      if (chart == null) return null;
      return dataUrlToBytes(chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' }));
    }
    const renderer = rendererRef.current;
    if (renderer == null) return null;
    return dataUrlToBytes(renderer.domElement.toDataURL('image/png'));
  }, [mode, getChart]);

  /** 默认文件名口径（界面与 MCP 共用同一套） */
  const pngBaseName = useCallback(
    () => `三维模型_${mode === 'plan' ? '平面' : boreholes.length > 1 ? '多孔' : (boreholes[0]?.number ?? '')}`,
    [mode, boreholes],
  );

  const exportPng = async () => {
    const bytes = capturePng();
    if (bytes == null) return;
    const path = await saveFileAs(`${pngBaseName()}.png`, ['png']);
    if (path == null) return;
    await writeBorehole3dPng(path, bytes);
    toast('success', `已导出 ${path}`);
  };

  /**
   * 孔模型 → DXF 孔。层名只能来自引擎那份 `sectionBandLayer`（仓库守卫 repoTextGuards 盯着这一点），
   * 所以装配留在这里；界面按钮与 MCP 都通过场景槽用这同一个实现，不存在第二份映射。
   */
  const toDxfHoles = useCallback(
    (): DxfBorehole[] =>
      models.map((m) => ({
        number: m.b.number,
        orificeX: m.b.orifice_x,
        orificeY: m.b.orifice_y,
        orificeElevation: m.b.orifice_elevation,
        azimuth: m.b.azimuth,
        zenith: m.zenith,
        totalDepth: m.total > 0 ? m.total : null,
        segments: m.bands.map((band) => ({
          depthStart: band.d0,
          depthEnd: band.d1,
          colorHex: band.color,
          layer: band.gap ? 'GAP' : band.seg != null ? sectionBandLayer(band.seg.rock_class) : 'SEG_UNK',
          label: band.gap
            ? '未记录'
            : band.seg?.rock_class == null
              ? '未分类'
              : `${rockClassNumeral(band.seg.rock_class as RockClass)}类`,
          gap: band.gap,
        })),
      })),
    [models],
  );

  const exportDxf = async () => {
    if (exporting != null) return; // 防重复点：一次只跑一个导出
    setExporting('dxf');
    const store = useApp.getState();
    const taskId = store.progressStart(`导出 DXF（${models.length} 个孔）`, models.length + 2, false);
    try {
      store.progressStep(taskId, { phase: `整理孔数据（${models.length} 个孔）`, done: models.length });
      store.progressStep(taskId, { phase: '等待选择保存位置', done: models.length + 1 });
      const path = await saveFileAs(`钻孔模型_${project?.name ?? '项目'}.dxf`, ['dxf']);
      if (path != null) {
        store.progressStep(taskId, { phase: '写盘', done: models.length + 2 });
        await writeBorehole3dDxf(path, toDxfHoles(), project?.cave_axis_azimuth ?? null);
        toast('success', `已导出 ${path}（DXF R2007，含 3D 模型 + 2D 剖面）`);
      }
    } finally {
      store.progressEnd(taskId);
      setExporting(null);
    }
  };

  // 把「当前三维场景」登记给共用导出层：外部（MCP）拿到的就是人眼前这个模型与这一帧。
  // 卸载即注销；没在三维界面时外部会拿到明确错误，而不是一个空文件。
  useEffect(
    () =>
      registerBorehole3dScene({
        dxfHoles: toDxfHoles,
        pngBytes: capturePng,
        fileName: (kind) => (kind === 'png' ? `${pngBaseName()}.png` : `钻孔模型_${project?.name ?? '项目'}.dxf`),
      }),
    [mode, models, boreholes, project?.name, getChart, capturePng, pngBaseName, toDxfHoles],
  );

  return (
    <div className="h-full flex flex-col">
      {/* 工具条用统一的吸顶样式（rc-toolbar）：滚动时操作入口不丢，各组按钮间距一致 */}
      <div className="rc-toolbar">
        <Button variant={mode === 'model' ? 'primary' : 'default'} onClick={() => setMode('model')}>
          三维模型
        </Button>
        <Button variant={mode === 'plan' ? 'primary' : 'default'} onClick={() => setMode('plan')}>
          平面布置图
        </Button>
        {mode === 'model' && (
          <select
            className="h-7 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
            value={focusId === 'all' ? 'all' : String(focusId)}
            onChange={(e) => setFocusId(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          >
            <option value="all">全部钻孔（{boreholes.length}）</option>
            {boreholes.map((b) => (
              <option key={b.id} value={b.id}>
                聚焦 {b.number}
              </option>
            ))}
          </select>
        )}
        {mode === 'model' && (
          <label
            className="flex items-center gap-1 text-xs text-slate-600"
            title="孔数超过这个值就提示并降采样（圆周分段 10→6、省掉孔号标签）；0 表示不提示。数值可调、不设上限。"
          >
            性能提示孔数
            <input
              type="number"
              min={0}
              step={10}
              className="h-7 w-20 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
              value={perfHint}
              onChange={(e) => {
                const n = parsePerfHintThreshold(e.target.value);
                setPerfHint(n);
                if (db != null) void setSetting(db, PERF_HINT_KEY, String(n));
              }}
            />
          </label>
        )}
        {mode === 'model' && (
          <label
            className="flex items-center gap-1 text-xs text-slate-600"
            title="三维读取其余孔的分段时，每读多少个孔回报一次进度。数值可调、不设上限（只影响进度刷新频率，不是数量上限）。"
          >
            每片孔数
            <input
              type="number"
              min={1}
              step={5}
              className="h-7 w-16 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
              value={loadChunk}
              onChange={(e) => {
                const n = parseChunkSize(e.target.value);
                setLoadChunk(n);
                if (db != null) void setSetting(db, LOAD_CHUNK_KEY, String(n));
              }}
            />
          </label>
        )}
        {mode === 'model' && shouldHintPerf(boreholes.length, perfHint) && (
          <span
            className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 h-6 text-xs text-amber-700"
            title={`当前 ${boreholes.length} 个孔已超过阈值 ${perfHint}：已自动降采样并省掉孔号标签。可以用左边「聚焦」只看少数孔，或者把阈值调高。`}
          >
            {boreholes.length} 孔 &gt; 阈值 {perfHint}：已降采样，可聚焦少数孔或调高阈值
          </span>
        )}
        <span className="mx-1 h-5 w-px bg-line" />
        <span className="flex items-center gap-1.5 text-xs text-slate-500">
          {([RockClass.I, RockClass.II, RockClass.III, RockClass.IV, RockClass.V] as RockClass[]).map((c) => (
            <span key={c} className="inline-flex items-center gap-0.5">
              <i className="inline-block h-3 w-3 rounded-sm" style={{ background: rockClassColor(c) }} />
              {rockClassNumeral(c)}
            </span>
          ))}
          <span className="inline-flex items-center gap-0.5">
            <i className="inline-block h-3 w-3 rounded-sm opacity-50" style={{ background: GAP_COLOR }} />
            未记录
          </span>
          <span className="inline-flex items-center gap-0.5">
            <i className="inline-block h-3 w-3 rounded-full bg-[#2563eb]" />
            水位
          </span>
          {project?.cave_axis_azimuth != null && (
            <span className="inline-flex items-center gap-0.5">
              <i className="inline-block h-0.5 w-4 bg-[#06b6d4]" />
              洞轴线
            </span>
          )}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button onClick={() => void exportPng()} disabled={exporting != null}>
            导出 PNG
          </Button>
          <Button variant="primary" onClick={() => void exportDxf()} pending={exporting === 'dxf'}>
            {exporting === 'dxf' ? '导出中…' : '导出 DXF…'}
          </Button>
        </span>
      </div>
      <div className="flex-1 min-h-0 relative bg-surface">
        <div ref={containerRef} className={`w-full h-full ${mode === 'model' ? '' : 'hidden'}`} />
        {mode === 'model' && loadingHoles != null && (
          <div className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded border border-line bg-white/92 px-2 py-1 text-xs text-slate-600 shadow-sm">
            <ProgressBar
              percent={Math.round((loadingHoles.done / Math.max(1, loadingHoles.total)) * 100)}
              className="w-32"
              title={`${loadingHoles.done} / ${loadingHoles.total}`}
            />
            <span>
              读取其余 {loadingHoles.total} 孔的分段：{loadingHoles.done}/{loadingHoles.total}（已读到的先画出来）
            </span>
            {loadTaskRef.current != null && (
              <button
                type="button"
                className="h-5 rounded border border-line px-1.5 text-[0.6875rem] hover:bg-slate-100"
                onClick={() => {
                  const id = loadTaskRef.current;
                  if (id != null) useApp.getState().progressCancel(id);
                }}
              >
                取消
              </button>
            )}
          </div>
        )}
        <div ref={planRef} className={`w-full h-full ${mode === 'plan' ? '' : 'hidden'}`} />
        {boreholes.length === 0 && (
          <div className="absolute inset-0 bg-surface z-10">
            <EmptyState title="三维钻孔模型" hint="请先新建项目与钻孔，或导入 Excel 数据。" />
          </div>
        )}
        {mode === 'plan' && planOption == null && (
          <div className="absolute inset-0 bg-surface">
            <EmptyState title="暂无孔口坐标" hint="在钻孔属性里填写 X/Y 坐标后即可查看平面布置图。" />
          </div>
        )}
        {hover != null && mode === 'model' && (
          <div
            className="absolute z-10 pointer-events-none rounded border border-line bg-white/95 px-2.5 py-1.5 text-[0.6875rem] leading-5 text-slate-700 shadow-md"
            style={{ left: hover.x, top: hover.y }}
          >
            {hover.lines.map((l, i) => (
              <div key={i} className={i === 0 ? 'font-semibold text-slate-800' : ''}>
                {l}
              </div>
            ))}
          </div>
        )}
        {mode === 'model' && (
          <div className="absolute bottom-2 left-3 text-[0.6875rem] text-slate-400 pointer-events-none">
            拖动旋转 · 滚轮缩放 · 右键平移 · 悬停查看分段 · 点击选中钻孔
          </div>
        )}
      </div>
    </div>
  );
}
