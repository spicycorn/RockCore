/**
 * 三维色带合并的用例（计划 11·S5 的验收依据）。
 *
 * 合批最容易出的事故是串色与串位：一个 BufferGeometry 里顶点色或索引对错，
 * 图上看到的围岩类别就和实际段对不上——这是**出图错误**，不能靠肉眼看场景验收。
 * 这里在 node 里直接跑 THREE 的几何数据（不需要 DOM），把这些对应关系逐条钉死。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  bandOfHit,
  mergeBandGeometries,
  parsePerfHintThreshold,
  PERF_HINT_DEFAULT,
  radialSegmentsFor,
  shouldHintPerf,
  type BandInput,
} from '../holeGeometry';

const COLLAR = new THREE.Vector3(0, 0, 0);
const AXIS_DOWN = new THREE.Vector3(0, -1, 0);
const SCALE = 2; // 场景单位 / 米
const RADIUS = 1.6;
const RADIAL = 10;

/** 三段不同颜色的孔：0-10 Ⅰ类蓝、10-25 Ⅲ类橙、25-40 未记录段灰 */
function bands(): BandInput[] {
  return [
    { d0: 0, d1: 10, color: '#1d4ed8', gap: false },
    { d0: 10, d1: 25, color: '#f97316', gap: false },
    { d0: 25, d1: 40, color: '#9ca3af', gap: true },
  ];
}

function merged(bs: BandInput[] = bands()) {
  return mergeBandGeometries({
    bands: bs,
    collar: COLLAR,
    axis: AXIS_DOWN,
    scale: SCALE,
    radius: RADIUS,
    radialSegments: RADIAL,
  });
}

/** 顶点在孔轴方向上离孔口的距离（场景单位） */
function alongAxis(m: ReturnType<typeof merged>, v: number): number {
  const x = m.position[v * 3],
    y = m.position[v * 3 + 1],
    z = m.position[v * 3 + 2];
  return new THREE.Vector3(x, y, z).sub(COLLAR).dot(AXIS_DOWN);
}

/**
 * 顶点色比对：THREE 开了色彩管理，Color('#1d4ed8') 存进属性的是**线性**分量，
 * 所以不能拿 hex 反推 sRGB 再比，直接跟同一个 THREE.Color 的分量比。
 */
function colorMatches(m: ReturnType<typeof merged>, v: number, hex: string): boolean {
  const want = new THREE.Color(hex);
  const eps = 1e-4;
  return (
    Math.abs(m.color[v * 3] - want.r) < eps &&
    Math.abs(m.color[v * 3 + 1] - want.g) < eps &&
    Math.abs(m.color[v * 3 + 2] - want.b) < eps
  );
}

describe('mergeBandGeometries：段 ↔ 顶点对应关系', () => {
  it('每段顶点数相同，且总顶点数 == 段数 × 单段模板顶点数', () => {
    const m = merged();
    const per = m.vertexCountOf[0];
    expect(per).toBeGreaterThan(0);
    expect(m.vertexCountOf).toEqual([per, per, per]);
    expect(m.position.length / 3).toBe(per * 3);
    expect(m.normal.length).toBe(m.position.length);
    expect(m.color.length).toBe(m.position.length);
    expect(m.bandOfVertex.length).toBe(per * 3);
  });

  it('每段顶点颜色就是该段自己的颜色（串色必红）', () => {
    const m = merged();
    m.vertexStartOf.forEach((start, bandIdx) => {
      const want = bands()[bandIdx].color;
      for (let v = start; v < start + m.vertexCountOf[bandIdx]; v++) {
        expect(colorMatches(m, v, want)).toBe(true);
      }
    });
  });

  it('每段顶点落在该段深度区间内（串位必红）', () => {
    const m = merged();
    bands().forEach((band, bandIdx) => {
      const lo = band.d0 * SCALE - 1e-6;
      const hi = band.d1 * SCALE + 1e-6;
      for (let v = m.vertexStartOf[bandIdx]; v < m.vertexStartOf[bandIdx] + m.vertexCountOf[bandIdx]; v++) {
        const d = alongAxis(m, v);
        expect(d).toBeGreaterThanOrEqual(lo);
        expect(d).toBeLessThanOrEqual(hi);
      }
    });
  });

  it('法向是单位向量（非均匀缩放没处理好的话光照会歪）', () => {
    const m = merged();
    for (let v = 0; v < m.position.length / 3; v++) {
      const len = Math.hypot(m.normal[v * 3], m.normal[v * 3 + 1], m.normal[v * 3 + 2]);
      expect(len).toBeGreaterThan(0.99);
      expect(len).toBeLessThan(1.01);
    }
  });

  it('索引不越界、段与段的索引区间互不重叠', () => {
    const m = merged();
    const vertexCount = m.position.length / 3;
    const seen = new Uint8Array(vertexCount);
    for (let i = 0; i < m.index.length; i++) {
      expect(m.index[i]).toBeLessThan(vertexCount);
      seen[m.index[i]] = 1;
    }
    // 每段引用的顶点只在自己的块里
    m.vertexStartOf.forEach((start, bandIdx) => {
      const per = m.vertexCountOf[bandIdx];
      for (let i = 0; i < m.index.length; i++) {
        const idx = m.index[i];
        const owner = m.bandOfVertex[idx];
        if (idx >= start && idx < start + per) expect(owner).toBe(bandIdx);
      }
    });
    // 确实每个顶点都被用到（没有半截合并）
    expect(Array.from(seen).filter((x) => x === 0)).toHaveLength(0);
  });

  it('bandOfHit 能从命中面的第一个顶点反查出正确的段', () => {
    const m = merged();
    // 每段第一个顶点必然属于该段
    m.vertexStartOf.forEach((start, bandIdx) => {
      expect(bandOfHit(m.bandOfVertex, start)).toBe(bandIdx);
    });
    expect(bandOfHit(m.bandOfVertex, m.bandOfVertex.length - 1)).toBe(2);
  });

  it('长度接近 0 的段被跳过，不产生几何也不占颜色', () => {
    const bs = bands();
    bs.push({ d0: 40, d1: 40, color: '#000000', gap: false });
    const m = merged(bs);
    expect(m.skipped).toEqual([3]);
    expect(m.vertexStartOf[3]).toBe(-1);
    expect(m.position.length / 3).toBe(m.vertexCountOf[0] * 3);
  });

  it('倾斜孔：顶点仍沿给定孔轴排布（方位/倾角不是只有竖直孔才对）', () => {
    const axis = new THREE.Vector3(0.5, -1, -0.3).normalize();
    const m = mergeBandGeometries({
      bands: bands(),
      collar: COLLAR,
      axis,
      scale: SCALE,
      radius: RADIUS,
      radialSegments: RADIAL,
    });
    const last = m.vertexStartOf[2] + m.vertexCountOf[2] - 1;
    const p = new THREE.Vector3(m.position[last * 3], m.position[last * 3 + 1], m.position[last * 3 + 2]);
    const d = p.dot(axis);
    expect(d).toBeGreaterThan(25 * SCALE * 0.9);
    // 顶点到轴线的垂直距离 ≈ 显示半径
    const radial = p.clone().addScaledVector(axis, -d).length();
    expect(radial).toBeGreaterThan(RADIUS * 0.2);
    expect(radial).toBeLessThanOrEqual(RADIUS + 1e-6);
  });

  it('732 段的孔合并成 1 份几何（这就是 146,400 → 200 的来源）', () => {
    const many: BandInput[] = Array.from({ length: 732 }, (_, i) => ({
      d0: i * 0.5,
      d1: i * 0.5 + 0.5,
      color: i % 2 === 0 ? '#1d4ed8' : '#f97316',
      gap: false,
    }));
    const m = merged(many);
    expect(m.skipped).toHaveLength(0);
    expect(m.position.length / 3).toBe(m.vertexCountOf[0] * 732);
    // 颜色仍然按段交替，没有因为合并糊成一片
    expect(colorMatches(m, m.vertexStartOf[0], '#1d4ed8')).toBe(true);
    expect(colorMatches(m, m.vertexStartOf[1], '#f97316')).toBe(true);
    // 第 731 段是奇数号 → 按上面 i % 2 的交替规则该取橙色。原来写成 `731 % 2 === 0 ? … : …`
    // 是常量条件（会被 lint 判成永真/永假的分支），而"哪一段该是什么颜色"正是本条要断言的事，
    // 所以直接把目标色写死并把依据留在注释里，断言强度不变
    expect(colorMatches(m, m.vertexStartOf[731], '#f97316')).toBe(true);
    // 串色检查：第一段绝不该带上第二段的颜色
    expect(colorMatches(m, m.vertexStartOf[0], '#f97316')).toBe(false);
  });
});

describe('三维性能提示阈值（设置项，不硬编码）', () => {
  it('非法值回落出厂默认；0 表示用户明确不要提示；大值照收不设上限', () => {
    expect(parsePerfHintThreshold(null)).toBe(PERF_HINT_DEFAULT);
    expect(parsePerfHintThreshold('')).toBe(PERF_HINT_DEFAULT);
    expect(parsePerfHintThreshold('abc')).toBe(PERF_HINT_DEFAULT);
    expect(parsePerfHintThreshold('-5')).toBe(PERF_HINT_DEFAULT);
    expect(parsePerfHintThreshold('0')).toBe(0);
    expect(parsePerfHintThreshold('5000')).toBe(5000);
    expect(parsePerfHintThreshold('80.9')).toBe(80);
  });

  it('超过阈值才提示并降采样；阈值为 0 时永不提示', () => {
    expect(shouldHintPerf(80, 80)).toBe(false);
    expect(shouldHintPerf(81, 80)).toBe(true);
    expect(shouldHintPerf(9999, 0)).toBe(false);
    expect(radialSegmentsFor(200, 80)).toBe(6);
    expect(radialSegmentsFor(20, 80)).toBe(10);
    expect(radialSegmentsFor(9999, 0)).toBe(10);
  });
});
