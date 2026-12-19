/**
 * 三维孔内色带的几何合并（计划 11·S5）。
 *
 * 为什么单独抽出来：基线量到按"每段一个网格"实现时，200 孔 × 732 段
 * 就是 **146,400 个网格对象**（每个还带自己的材质），旋转必然掉帧。改成每孔一个网格后
 * 只剩 200 个（不透明带 + 未记录段透明带各一批）。
 *
 * 合并最容易出的事故是**串色/串位**：一个 BufferGeometry 里顶点色或索引对错，
 * 图上看到的围岩类别就和实际段对不上——这是出图错误，不能靠肉眼看场景验收。
 * 所以这里只算数据（无 DOM、无 renderer），由 vitest 用例锁死：
 * 顶点数、每段颜色、法向单位长、索引偏移、以及每段顶点确实落在该段深度区间内。
 */

import * as THREE from 'three';

export interface BandInput {
  /** 段顶深度（m） */
  d0: number;
  /** 段底深度（m） */
  d1: number;
  /** 十六进制颜色字符串（来自 rockClassColor / GAP_COLOR） */
  color: string;
  /** true = 未记录段（灰色半透明带） */
  gap: boolean;
}

export interface MergedBands {
  position: Float32Array;
  normal: Float32Array;
  /** 每顶点 RGB，顺序与 position 一致 */
  color: Float32Array;
  /** 每顶点属于第几段（输入 bands 的下标）；拾取时由命中面反查段 */
  bandOfVertex: Uint16Array;
  index: Uint32Array;
  /** 被跳过的段下标（长度接近 0 的段不生成几何） */
  skipped: number[];
  /** 每段的起始顶点与顶点数，供用例与调试核对 */
  vertexStartOf: number[];
  vertexCountOf: number[];
}

/** 圆柱模板（单位长度 1，半径 1）：只建一次，所有段按矩阵变换复用 */
type Template = {
  position: Float32Array;
  normal: Float32Array;
  index: Uint32Array;
  vertexCount: number;
  indexCount: number;
};

const templateCache = new Map<number, Template>();

function copyFloat(src: ArrayLike<number>, n: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[i];
  return out;
}

function copyUint32(src: ArrayLike<number>, n: number): Uint32Array {
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[i];
  return out;
}

function unitCylinderTemplate(radialSegments: number): Template {
  const cached = templateCache.get(radialSegments);
  if (cached != null) return cached;
  // 半径 1、高 1 的带盖圆柱：THREE 自己生成侧壁与端面，观感与改造前完全一致
  const geo = new THREE.CylinderGeometry(1, 1, 1, radialSegments, 1, false);
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const idx = geo.getIndex();
  const t: Template = {
    position: copyFloat(pos.array, pos.count * 3),
    normal: copyFloat(nor.array, nor.count * 3),
    index: idx != null ? copyUint32(idx.array, idx.count) : new Uint32Array(0),
    vertexCount: pos.count,
    indexCount: idx != null ? idx.count : 0,
  };
  geo.dispose();
  templateCache.set(radialSegments, t);
  return t;
}

/**
 * 把一条孔的若干段色带合并成一份几何数据。
 * @param collar 孔口场景坐标
 * @param axis 孔轴单位方向（场景系，指向孔底）
 * @param scale 场景单位 / 米
 * @param radius 孔的显示半径（场景单位）
 * @param radialSegments 圆周分段数（孔数多时可降采样）
 */
export function mergeBandGeometries(opts: {
  bands: readonly BandInput[];
  collar: THREE.Vector3;
  axis: THREE.Vector3;
  scale: number;
  radius: number;
  radialSegments: number;
}): MergedBands {
  const { bands, collar, scale, radius } = opts;
  const radial = Math.max(3, Math.round(opts.radialSegments));
  const axis = opts.axis.lengthSq() > 0 ? opts.axis.clone().normalize() : new THREE.Vector3(0, -1, 0);

  // 圆柱模板的轴向是 +Y，把 +Y 转到孔轴方向
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
  const tpl = unitCylinderTemplate(radial);

  const kept: { band: BandInput; index: number; len: number; center: THREE.Vector3 }[] = [];
  const skipped: number[] = [];
  bands.forEach((band, i) => {
    const len = (band.d1 - band.d0) * scale;
    if (!(len > 1e-4)) {
      skipped.push(i);
      return;
    }
    const center = collar.clone().addScaledVector(axis, ((band.d0 + band.d1) / 2) * scale);
    kept.push({ band, index: i, len, center });
  });

  const totalVerts = tpl.vertexCount * kept.length;
  const position = new Float32Array(totalVerts * 3);
  const normal = new Float32Array(totalVerts * 3);
  const color = new Float32Array(totalVerts * 3);
  const bandOfVertex = new Uint16Array(totalVerts);
  // 用 Array.from 而不是 new Array(n).fill()：后者在类型上是 any[]，会把不安全值喂进后面的索引运算
  const vertexStartOf: number[] = Array.from({ length: bands.length }, (): number => -1);
  const vertexCountOf: number[] = Array.from({ length: bands.length }, (): number => 0);
  const index = new Uint32Array(tpl.indexCount * kept.length);

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const tmp = new THREE.Color();
  let vertCursor = 0;
  let idxCursor = 0;

  for (const k of kept) {
    const { band, len, center, index: bandIdx } = k;
    vertexStartOf[bandIdx] = vertCursor;
    vertexCountOf[bandIdx] = tpl.vertexCount;
    tmp.set(band.color);
    const base = vertCursor;

    for (let i = 0; i < tpl.vertexCount; i++) {
      const o = i * 3;
      // 先按段长缩放（半径不变），再转到孔轴方向并平移到段中点
      v.set(tpl.position[o] * radius, tpl.position[o + 1] * len, tpl.position[o + 2] * radius);
      v.applyQuaternion(quat);
      v.add(center);
      position[base * 3 + o] = v.x;
      position[base * 3 + o + 1] = v.y;
      position[base * 3 + o + 2] = v.z;

      // 法向：非均匀缩放要用逆变换（这里只有 Y 被拉长），否则光照会歪
      n.set(tpl.normal[o], tpl.normal[o + 1] / len, tpl.normal[o + 2]);
      if (n.lengthSq() > 0) n.normalize();
      n.applyQuaternion(quat);
      normal[base * 3 + o] = n.x;
      normal[base * 3 + o + 1] = n.y;
      normal[base * 3 + o + 2] = n.z;

      color[base * 3 + o] = tmp.r;
      color[base * 3 + o + 1] = tmp.g;
      color[base * 3 + o + 2] = tmp.b;
      bandOfVertex[base + i] = bandIdx;
    }

    for (let i = 0; i < tpl.indexCount; i++) {
      index[idxCursor + i] = base + tpl.index[i];
    }
    vertCursor += tpl.vertexCount;
    idxCursor += tpl.indexCount;
  }

  return { position, normal, color, bandOfVertex, index, skipped, vertexStartOf, vertexCountOf };
}

/**
 * 命中面 → 段下标。face.a 是该三角形的第一个顶点，顶点上记着它属于哪一段。
 * 这样合批之后，悬停提示与点击聚焦仍然精确到段，不会因为合并而糊成一整根。
 */
export function bandOfHit(bandOfVertex: Uint16Array, faceIndexA: number): number {
  return bandOfVertex[faceIndexA] ?? -1;
}

/**
 * 性能提示阈值（计划 11·S5）：孔数超过它才提示并降采样。
 * 阈值本身是设置项（three.perfHintHoles），界面工具条可改；这里只留出厂默认与合法性校验，
 * 不设业务上限（用户要求：不能因为默认值让用户觉得"只能这么多"）。0 = 不提示。
 */
export const PERF_HINT_DEFAULT = 80;

export function parsePerfHintThreshold(raw: string | null | undefined): number {
  if (raw == null || raw.trim() === '') return PERF_HINT_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return PERF_HINT_DEFAULT;
  return Math.floor(n);
}

/** 孔多时把圆周分段降下来（观感差别很小，顶点数省一半以上） */
export function radialSegmentsFor(holeCount: number, threshold: number): number {
  if (threshold > 0 && holeCount > threshold) return 6;
  return 10;
}

/** 是否该显示性能提示（阈值为 0 表示用户明确不要提示） */
export function shouldHintPerf(holeCount: number, threshold: number): boolean {
  return threshold > 0 && holeCount > threshold;
}
