/**
 * 三维孔对象的创建（计划 11·S5）。
 *
 * 改造前后对比（标尺：200 孔 × 732 段）：
 *  - 改造前：每段一个 CylinderGeometry + 一个自己的材质 ⇒ 146,400 个网格对象 + 同样多的材质，
 *    旋转必然掉帧；孔号标签每个孔一张 canvas 纹理再叠 200 张。
 *  - 改造后：**每孔一个不透明带网格 + 一个未记录段透明带网格**，材质全局共享；
 *    孔数超过性能提示阈值时降采样（圆周分段 10→6）并省掉孔号标签。
 *
 * 段与顶点的对应关系（会不会串色串位）不在这里验证，由 engine/holeGeometry.ts 的用例锁死；
 * 本文件只负责把它变成 THREE 对象，并保证拾取仍然精确到段。
 */

import * as THREE from 'three';
import { mergeBandGeometries, type BandInput } from '../engine/holeGeometry';

/** 一段色带的显示信息（视图的 Band 结构可直接传入） */
export type DisplayBand = BandInput & { seg?: unknown };

export interface HoleLike {
  b: { id: number; number: string; groundwater_depth: number | null };
  total: number;
  zenith: number;
  azimuth: number;
  bands: readonly DisplayBand[];
  collar: THREE.Vector3;
  scale: number;
}

export interface HoleBuildOptions {
  /** 孔的显示半径（场景单位） */
  radius: number;
  /** 圆周分段数（孔多时降采样） */
  radialSegments: number;
  /** 是否画孔号标签（大项目关掉，省 200 张纹理） */
  labels: boolean;
}

/** 拾取时挂网格上的信息：命中面 → 段下标 → 段本身 */
export interface BandMeshUserData {
  hole: HoleLike;
  bands: readonly DisplayBand[];
  bandOfVertex: Uint16Array;
}

// ── 全局共享材质/几何：所有孔用同一批，切孔与重建都不再新建 ──────────────────
let shared: {
  band: THREE.MeshLambertMaterial;
  gap: THREE.MeshLambertMaterial;
  axis: THREE.LineBasicMaterial;
  marker: THREE.MeshLambertMaterial;
  markerGeo: THREE.SphereGeometry;
} | null = null;

function sharedMaterials(radius: number) {
  if (shared == null) {
    const built = {
      band: new THREE.MeshLambertMaterial({ vertexColors: true }),
      gap: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.35 }),
      axis: new THREE.LineBasicMaterial({ color: 0x334155 }),
      marker: new THREE.MeshLambertMaterial({ color: 0x2563eb }),
      markerGeo: new THREE.SphereGeometry(radius * 1.8, 12, 12),
    };
    // 打上 shared 标记：视图里 disposeObject 递归清理单个孔时，会跳过这些共享资源
    for (const m of [built.band, built.gap, built.axis, built.marker]) m.userData = { shared: true };
    built.markerGeo.userData = { shared: true };
    shared = built;
  }
  return shared;
}

/** 视图卸载时释放共享资源（场景本体由 disposeObject 递归处理） */
export function disposeSharedHoleAssets(): void {
  if (shared == null) return;
  shared.band.dispose();
  shared.gap.dispose();
  shared.axis.dispose();
  shared.marker.dispose();
  shared.markerGeo.dispose();
  shared = null;
}

/** 孔轴场景方向单位向量（场景系 x=东、y=上、z=−北；天顶角 0=竖直向下） */
export function holeAxisVector(m: Pick<HoleLike, 'zenith' | 'azimuth'>): THREE.Vector3 {
  const z = m.zenith * (Math.PI / 180),
    a = m.azimuth * (Math.PI / 180);
  return new THREE.Vector3(Math.sin(z) * Math.sin(a), -Math.cos(z), -Math.sin(z) * Math.cos(a)).normalize();
}

/**
 * 增量重建用的签名：这一段数据没变就不重建这个孔。
 * 只取会影响画面的输入（段数、每段深度与颜色、孔深、孔向、标签开关、分段数）。
 */
export function holeSignature(m: HoleLike, o: Pick<HoleBuildOptions, 'radialSegments' | 'labels'>): string {
  const bands = m.bands.map((b) => `${b.d0.toFixed(3)}:${b.d1.toFixed(3)}:${b.color}:${b.gap ? 1 : 0}`).join(',');
  return [
    m.total.toFixed(3),
    m.zenith.toFixed(2),
    m.azimuth.toFixed(2),
    m.collar.x.toFixed(3),
    m.collar.y.toFixed(3),
    m.collar.z.toFixed(3),
    m.b.groundwater_depth ?? '-',
    o.radialSegments,
    o.labels ? 1 : 0,
    `${m.bands.length}|${bands}`,
  ].join('|');
}

/**
 * 建一个孔的全部对象：一根孔轴线、最多两个合批网格（不透明带 / 未记录段透明带）、
 * 水位标记、可选孔号标签。段与段的颜色对应由 mergeBandGeometries 保证并有用例锁死。
 */
export function buildHoleObjects(m: HoleLike, opts: HoleBuildOptions): THREE.Group {
  const { radius, radialSegments, labels } = opts;
  const g = new THREE.Group();
  g.userData.holeId = m.b.id;
  if (m.total <= 0) return g;

  const mats = sharedMaterials(radius);
  const axis = holeAxisVector(m);
  const bottom = m.collar.clone().addScaledVector(axis, m.total * m.scale);

  g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([m.collar, bottom]), mats.axis));

  // 不透明带与未记录段（灰、半透明）分别合批：透明度是材质级属性，只能分两批
  for (const [pickGap, material] of [
    [false, mats.band],
    [true, mats.gap],
  ] as const) {
    const picked = m.bands.filter((b) => b.gap === pickGap);
    if (picked.length === 0) continue;
    // 段下标映射要回到 m.bands 的原下标，拾取才能直接取到段
    const originalIndexes = m.bands.reduce<number[]>((acc, b, i) => {
      if (b.gap === pickGap) acc.push(i);
      return acc;
    }, []);
    const merged = mergeBandGeometries({
      bands: picked,
      collar: m.collar,
      axis,
      scale: m.scale,
      radius,
      radialSegments,
    });
    if (merged.position.length === 0) continue;

    const remap = new Uint16Array(merged.bandOfVertex.length);
    for (let i = 0; i < merged.bandOfVertex.length; i++) {
      remap[i] = originalIndexes[merged.bandOfVertex[i]];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(merged.position, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(merged.normal, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(merged.color, 3));
    geo.setIndex(new THREE.BufferAttribute(merged.index, 1));
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, material);
    mesh.userData = { hole: m, bands: m.bands, bandOfVertex: remap } satisfies BandMeshUserData;
    g.add(mesh);
  }

  // 水位标记
  const gw = m.b.groundwater_depth;
  if (gw != null && gw > 0 && gw <= m.total) {
    const marker = new THREE.Mesh(mats.markerGeo, mats.marker);
    marker.position.copy(m.collar).addScaledVector(axis, gw * m.scale);
    g.add(marker);
  }

  // 孔号标签（canvas 精灵）：大项目按阈值关掉，否则几百张纹理本身就是负担
  if (labels) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.font = 'bold 40px sans-serif';
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(m.b.number, 128, 32);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
    sprite.scale.set(28, 7, 1);
    sprite.position.copy(m.collar).add(new THREE.Vector3(0, radius * 4, 0));
    g.add(sprite);
  }

  return g;
}
