/**
 * 多孔剖面图的装配层（计划 7·S3）。
 *
 * 只管"剖面该摆成什么样"：孔的里程与法向偏移、沿线筛选、每孔的分段色带与未记录灰带、
 * 人工圈定的地层界线、以及交付前要看的警告。视图与导出只消费这里的结构。
 *
 * 三条不能让步的口径：
 * ① 未记录区间走 boreholeGeometry.buildDepthBands —— 与三维、DXF 同一份分带，
 *    自己在这里再写一遍间隙逻辑，四处数字必然分家；
 * ② **不做地层推断**：界线只能是人工圈定的结果，这里只负责存点列与如实展示；
 * ③ 不假设所有孔同一个高程：孔口高程差直接决定纵轴，缺高程的孔要点名而不是静默按基准画。
 */

import { buildDepthBands } from './boreholeGeometry';
import { IntegrityLevel, integrityLevelLabel, RockClass, rockClassNumeral, rockClassText } from './enums';

export interface SectionPoint {
  x: number;
  y: number;
}

export interface SectionHoleInput {
  id: number;
  number: string;
  orifice_x: number | null;
  orifice_y: number | null;
  orifice_elevation: number | null;
  total_depth: number | null;
}

export interface SectionSegmentInput {
  borehole_id: number;
  seq: number;
  depth_start: number;
  depth_end: number;
  thickness_m: number;
  rock_class: number | null;
  integrity_level: number;
  integrity_override: number | null;
}

export interface SectionBoundaryInput {
  id: number;
  kind: string;
  points: readonly SectionPoint[];
  note: string;
  updated_at: string;
}

export interface SectionSource {
  lineName: string;
  /** 人在平面上画的折线；点数少于 2 时整条线不成其为线，直接拒绝 */
  linePoints: readonly SectionPoint[];
  holes: readonly SectionHoleInput[];
  segments: readonly SectionSegmentInput[];
  boundaries: readonly SectionBoundaryInput[];
  /** 沿线筛选半径（米），设置项 section.radiusM；0 = 不限半径（全部孔都进剖面） */
  radiusM: number;
  /** 纵轴高程基准；留空取参与剖面各孔的最低孔口高程 */
  datumElevation?: number | null;
}

/** 沿线筛选半径（设置项）：只有防误输入的夹取，不设业务上限 */
export const SECTION_RADIUS_KEY = 'section.radiusM';
export const DEFAULT_SECTION_RADIUS_M = 25;

export function parseSectionRadius(raw: string | null | undefined): number {
  if (raw == null || raw.trim() === '') return DEFAULT_SECTION_RADIUS_M;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SECTION_RADIUS_M;
  return n;
}

// ---------------------------------------------------------------------------
// 投影
// ---------------------------------------------------------------------------

export interface SectionProjection {
  /** 沿剖面线的里程（米） */
  stationM: number;
  /** 到剖面线的垂直距离，带符号：正=沿前进方向的左侧，负=右侧 */
  offsetM: number;
  /** 垂足落在折线端点之外：里程按端点截断，界面上必须标出来 */
  truncated: boolean;
}

/**
 * 点到折线的投影：里程取折线上的弧长位置，偏移取垂直距离（带左右符号）。
 * 零长度折线段直接跳过——两个重合点画不出方向，也不该污染里程。
 */
export function projectToPolyline(points: readonly SectionPoint[], p: SectionPoint): SectionProjection {
  if (points.length < 2) throw new Error('剖面线至少要有两个点');
  let acc = 0;
  let best: SectionProjection | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    if (len < 1e-9) continue;
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    const clamped = Math.min(1, Math.max(0, t));
    const cx = a.x + dx * clamped;
    const cy = a.y + dy * clamped;
    const dist = Math.hypot(p.x - cx, p.y - cy);
    // 叉积决定左右：沿 a→b 前进方向看，正为左侧
    const side = (dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
    if (best == null || dist < Math.abs(best.offsetM)) {
      best = {
        stationM: acc + len * clamped,
        offsetM: dist * (side < 0 ? -1 : 1),
        truncated: clamped !== t,
      };
    }
    acc += len;
  }
  if (best == null) throw new Error('剖面线的相邻点全部重合，量不出里程');
  return best;
}

/** 折线总长（米） */
export function polylineLength(points: readonly SectionPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length - 1; i++) {
    sum += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  return sum;
}

// ---------------------------------------------------------------------------
// 结构
// ---------------------------------------------------------------------------

export interface SectionBand {
  kind: 'segment' | 'unrecorded';
  depthTopM: number;
  depthBottomM: number;
  seq: number | null;
  classLabel: string;
  classNumeral: string;
  classKey: number | null;
  integrityLabel: string;
  overridden: boolean;
}

export interface SectionHole {
  id: number;
  number: string;
  stationM: number;
  offsetM: number;
  truncated: boolean;
  /** 孔深：库里没有就用 Σ段厚顶上，并写进警告 */
  totalDepthM: number;
  depthFromDb: boolean;
  elevationM: number | null;
  /** 孔口相对高程基准的高差（正=高于基准）；缺高程时按 0 且已写进警告 */
  topRiseM: number;
  elevationFromDb: boolean;
  bands: SectionBand[];
  segmentCount: number;
  unrecordedCount: number;
  thicknessM: number;
}

export interface SectionExcluded {
  id: number;
  number: string;
  offsetM: number | null;
  reason: string;
}

export interface SectionBoundary {
  id: number;
  kind: 'polyline' | 'polygon';
  /** 剖面图坐标：x = 沿剖面线的里程（米），y = 高程（米）。界线画在剖面上，不是平面上 */
  points: SectionPoint[];
  note: string;
  updatedAt: string;
}

export interface SectionModel {
  line: { name: string; points: SectionPoint[]; lengthM: number };
  holes: SectionHole[];
  /** 没进剖面的孔：半径外或缺孔口坐标，必须点名，不许静默丢掉 */
  excluded: SectionExcluded[];
  boundaries: SectionBoundary[];
  /** 读不出来的界线：给可编辑的空界线占位，并在这里说清是哪一条 */
  boundaryErrors: string[];
  datum: { elevationM: number; fromUser: boolean };
  extent: { maxStationM: number; maxDepthM: number; maxRiseM: number };
  radiusM: number;
  warnings: string[];
  /** 随图交付的口径行（导出与图例都读这里） */
  notes: readonly string[];
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/** 与 repos.finalIntegrityLevel 同式：人工覆盖优先于自动判级 */
function finalLevel(s: SectionSegmentInput): number {
  return s.integrity_override ?? s.integrity_level;
}

function bandsOf(
  segs: readonly SectionSegmentInput[],
  totalDepth: number,
): { bands: SectionBand[]; unrecorded: number } {
  const bands: SectionBand[] = [];
  let unrecorded = 0;
  for (const b of buildDepthBands(segs, totalDepth)) {
    if (b.seg == null) {
      unrecorded += 1;
      bands.push({
        kind: 'unrecorded',
        depthTopM: round2(b.d0),
        depthBottomM: round2(b.d1),
        seq: null,
        classLabel: '未记录',
        classNumeral: '',
        classKey: null,
        integrityLabel: '未记录',
        overridden: false,
      });
      continue;
    }
    const s = b.seg;
    bands.push({
      kind: 'segment',
      depthTopM: round2(b.d0),
      depthBottomM: round2(b.d1),
      seq: s.seq,
      classLabel: s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass),
      classNumeral: s.rock_class == null ? '' : rockClassNumeral(s.rock_class as RockClass),
      classKey: s.rock_class,
      integrityLabel: integrityLevelLabel[finalLevel(s) as IntegrityLevel] ?? '未知',
      overridden: s.integrity_override != null,
    });
  }
  return { bands, unrecorded };
}

export function buildSectionModel(src: SectionSource): SectionModel {
  const warnings: string[] = [];
  const boundaryErrors: string[] = [];

  if (src.linePoints.length < 2) {
    return {
      line: { name: src.lineName, points: src.linePoints.slice(), lengthM: 0 },
      holes: [],
      excluded: src.holes.map((h) => ({ id: h.id, number: h.number, offsetM: null, reason: '还没有画出剖面线' })),
      boundaries: [],
      boundaryErrors: [],
      datum: { elevationM: src.datumElevation ?? 0, fromUser: src.datumElevation != null },
      extent: { maxStationM: 0, maxDepthM: 0, maxRiseM: 0 },
      radiusM: src.radiusM,
      warnings: ['先在平面上画一条剖面线（至少两个点），剖面才有里程与方向。'],
      notes: SECTION_NOTES,
    };
  }

  const byHole = new Map<number, SectionSegmentInput[]>();
  for (const s of src.segments) {
    const list = byHole.get(s.borehole_id);
    if (list == null) byHole.set(s.borehole_id, [s]);
    else list.push(s);
  }
  const lineLen = polylineLength(src.linePoints);

  const placed: SectionHole[] = [];
  const excluded: SectionExcluded[] = [];

  for (const h of src.holes) {
    if (h.orifice_x == null || h.orifice_y == null) {
      excluded.push({
        id: h.id,
        number: h.number,
        offsetM: null,
        reason: '缺孔口坐标，无法算里程与偏移（去钻孔对话框补 X/Y）',
      });
      continue;
    }
    const proj = projectToPolyline(src.linePoints, { x: h.orifice_x, y: h.orifice_y });
    if (src.radiusM > 0 && Math.abs(proj.offsetM) > src.radiusM) {
      excluded.push({
        id: h.id,
        number: h.number,
        offsetM: round2(proj.offsetM),
        reason: `离剖面线 ${Math.abs(proj.offsetM).toFixed(1)}m，超过设的 ${src.radiusM}m 半径`,
      });
      continue;
    }
    const segs = byHole.get(h.id) ?? [];
    const thicknessM = segs.reduce((a, s) => a + s.thickness_m, 0);
    const depthFromDb = h.total_depth != null && Number.isFinite(h.total_depth);
    const totalDepthM = depthFromDb ? (h.total_depth as number) : thicknessM;
    if (!depthFromDb && segs.length > 0) {
      warnings.push(`${h.number}：库里没有孔深，纵轴按 Σ段厚 ${thicknessM.toFixed(2)}m 画，请核对`);
    }
    if (segs.length === 0) warnings.push(`${h.number}：在剖面范围内但没有分段，图上是空白孔`);
    const elevationFromDb = h.orifice_elevation != null && Number.isFinite(h.orifice_elevation);
    const banded = bandsOf(segs, totalDepthM);
    placed.push({
      id: h.id,
      number: h.number,
      stationM: round2(proj.stationM),
      offsetM: round2(proj.offsetM),
      truncated: proj.truncated,
      totalDepthM: round2(totalDepthM),
      depthFromDb,
      elevationM: elevationFromDb ? (h.orifice_elevation as number) : null,
      topRiseM: 0,
      elevationFromDb,
      bands: banded.bands,
      segmentCount: segs.length,
      unrecordedCount: banded.unrecorded,
      thicknessM: round2(thicknessM),
    });
  }

  // 高程基准：用户给的就用用户的，否则取参与各孔的最低孔口高程（不假设"全平"）
  const elevations = placed.filter((h) => h.elevationFromDb).map((h) => h.elevationM as number);
  const fromUser = src.datumElevation != null && Number.isFinite(src.datumElevation);
  const datumElevationM = fromUser
    ? (src.datumElevation as number)
    : elevations.length > 0
      ? Math.min(...elevations)
      : 0;
  if (elevations.length === 0 && placed.length > 0) {
    warnings.push('参与剖面的孔都没有孔口高程：纵轴只能按同一基准画，实际高差没体现出来，请补高程');
  }
  for (const h of placed) {
    h.topRiseM = h.elevationFromDb ? round2((h.elevationM as number) - datumElevationM) : 0;
  }

  const truncated = placed.filter((h) => h.truncated);
  if (truncated.length > 0) {
    warnings.push(
      `${truncated.map((h) => h.number).join('、')}：垂足落在剖面线端点之外，里程按端点截断（这些孔其实在线的延长方向上，把线画长一点才准）`,
    );
  }

  const boundaries: SectionBoundary[] = [];
  for (const b of src.boundaries) {
    const kind: SectionBoundary['kind'] = b.kind === 'polygon' ? 'polygon' : 'polyline';
    const min = kind === 'polygon' ? 3 : 2;
    if (b.points.length < min) {
      boundaryErrors.push(
        `第 ${b.id} 条界线读不出来（${kind === 'polygon' ? '圈定范围' : '折线'}至少要 ${min} 个点，实际 ${b.points.length} 个）：已按空界线列出，请重画或删除`,
      );
      boundaries.push({ id: b.id, kind, points: [], note: b.note, updatedAt: b.updated_at });
      continue;
    }
    const outside = b.points.filter((p) => p.x < -0.005 || p.x > lineLen + 0.005);
    if (outside.length > 0) {
      boundaryErrors.push(
        `第 ${b.id} 条界线有 ${outside.length} 个点落在剖面里程范围外（应在 0–${lineLen.toFixed(1)}m）：可能画到了另一条剖面线上，请核对`,
      );
    }
    boundaries.push({
      id: b.id,
      kind,
      points: b.points.map((p) => ({ x: p.x, y: p.y })),
      note: b.note,
      updatedAt: b.updated_at,
    });
  }

  placed.sort((a, b) => a.stationM - b.stationM || a.number.localeCompare(b.number, 'zh-CN'));

  return {
    line: {
      name: src.lineName,
      points: src.linePoints.map((p) => ({ x: p.x, y: p.y })),
      lengthM: round2(polylineLength(src.linePoints)),
    },
    holes: placed,
    excluded,
    boundaries,
    boundaryErrors,
    datum: { elevationM: datumElevationM, fromUser },
    extent: {
      maxStationM: round2(placed.reduce((a, h) => Math.max(a, h.stationM), 0)),
      maxDepthM: round2(placed.reduce((a, h) => Math.max(a, h.totalDepthM + h.topRiseM), 0)),
      maxRiseM: round2(placed.reduce((a, h) => Math.max(a, h.topRiseM), 0)),
    },
    radiusM: src.radiusM,
    warnings,
    notes: SECTION_NOTES,
  };
}

/** 随图交付的口径：剖面图与报表一样，口径要跟着图走 */
export const SECTION_NOTES: readonly string[] = [
  '里程是孔口到剖面线的投影距离（沿折线量），不是坐标直线距离；偏移带左右符号，正号在沿前进方向的左侧。',
  '离剖面线超过设定半径的孔不进剖面，并在图上单独列出——半径是设置项，改它只改这张图的取孔范围，不改数据。',
  '每孔色带来自分段页的同一批分段：类别、完整程度与分段页完全一致；未记录区间是灰带，不插值、不猜岩体性质。',
  '纵轴按孔口高程相对基准铺开，不假设所有孔同一个高程；缺高程的孔按基准画并在警告里点名。',
  '地层界线一律为人工圈定：软件不做地层推断，每条线都能追到修改时间，图上注明"人工圈定"。',
  '垂足落在剖面线端点之外的孔，里程按端点截断并标注：这些孔其实在延长方向上，把线画长才准。',
];
