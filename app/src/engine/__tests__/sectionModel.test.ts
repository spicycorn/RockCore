/**
 * 剖面装配层的用例（计划 7·S6 的验收依据）。
 *
 * 剖面最容易被做假的三个地方，都在这里盯着：
 * ① 里程不是"沿剖面的投影距离"，而是坐标直线距离或者干脆按数组顺序排；
 * ② 半径外的孔被静默丢掉（用户以为剖面里有这些孔）；
 * ③ 未记录区间被"顺手补一段"，图上看是个正常色带，实际什么都没测。
 * 所以断言同时看数字、看排序、看"没进图的孔有没有被点名"。
 */

import { describe, expect, it } from 'vitest';
import {
  buildSectionModel,
  parseSectionRadius,
  projectToPolyline,
  polylineLength,
  DEFAULT_SECTION_RADIUS_M,
  type SectionHoleInput,
  type SectionPoint,
  type SectionSegmentInput,
  type SectionSource,
} from '../sectionModel';
import { IntegrityLevel, RockClass, integrityLevelLabel } from '../enums';

const P = (x: number, y: number): SectionPoint => ({ x, y });

function seg(o: Partial<SectionSegmentInput> & { borehole_id: number; seq: number }): SectionSegmentInput {
  return {
    depth_start: 0,
    depth_end: 1,
    thickness_m: 1,
    rock_class: RockClass.III,
    integrity_level: IntegrityLevel.RelativelyIntact,
    integrity_override: null,
    ...o,
  };
}

function hole(o: Partial<SectionHoleInput> & { id: number; number: string }): SectionHoleInput {
  return { orifice_x: 0, orifice_y: 0, orifice_elevation: 500, total_depth: 10, ...o };
}

const LINE: SectionPoint[] = [P(0, 0), P(100, 0)]; // 沿 X 轴 100m 的剖面线

function source(over: Partial<SectionSource> = {}): SectionSource {
  return {
    lineName: 'A-A′',
    linePoints: LINE,
    holes: [
      hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0 }),
      hole({ id: 2, number: 'ZK2', orifice_x: 40, orifice_y: 8, orifice_elevation: 490 }),
    ],
    segments: [
      seg({ borehole_id: 2, seq: 1, depth_start: 0, depth_end: 4, thickness_m: 4 }),
      seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 4, thickness_m: 4 }),
    ],
    boundaries: [],
    radiusM: 25,
    ...over,
  };
}

describe('里程与偏移：必须是沿剖面的投影', () => {
  it('直线剖面上：里程等于沿轴距离，偏移是垂直距离，左右符号相反', () => {
    expect(projectToPolyline(LINE, P(40, 0))).toMatchObject({ stationM: 40, offsetM: 0, truncated: false });
    const left = projectToPolyline(LINE, P(40, 10));
    const right = projectToPolyline(LINE, P(40, -10));
    expect(Math.abs(left.offsetM)).toBeCloseTo(10, 6);
    expect(Math.abs(right.offsetM)).toBeCloseTo(10, 6);
    expect(Math.sign(left.offsetM)).not.toBe(Math.sign(right.offsetM));
    expect(left.stationM).toBeCloseTo(40, 6);
  });

  it('折线：里程按折线弧长累计，不是坐标直线距离', () => {
    const bent: SectionPoint[] = [P(0, 0), P(100, 0), P(100, 100)];
    expect(polylineLength(bent)).toBeCloseTo(200, 6);
    // 点在第二段上：里程 100 + 30，而不是它到起点的直线距离
    expect(projectToPolyline(bent, P(100, 30)).stationM).toBeCloseTo(130, 6);
  });

  it('垂足落在端点之外：里程按端点截断并标 truncated', () => {
    const beyond = projectToPolyline(LINE, P(140, 5));
    expect(beyond.truncated).toBe(true);
    expect(beyond.stationM).toBeCloseTo(100, 6);
    const before = projectToPolyline(LINE, P(-40, 5));
    expect(before.truncated).toBe(true);
    expect(before.stationM).toBeCloseTo(0, 6);
  });

  it('装配后的孔按里程升序（输入顺序乱也要排好）', () => {
    const m = buildSectionModel(
      source({
        holes: [
          hole({ id: 3, number: 'ZK3', orifice_x: 80, orifice_y: 0 }),
          hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0 }),
          hole({ id: 2, number: 'ZK2', orifice_x: 40, orifice_y: 0 }),
        ],
      }),
    );
    expect(m.holes.map((h) => h.number)).toEqual(['ZK1', 'ZK2', 'ZK3']);
    const stations = m.holes.map((h) => h.stationM);
    expect(stations.every((s, i) => i === 0 || s >= stations[i - 1])).toBe(true);
    expect(stations).toEqual([0, 40, 80]);
  });
});

describe('沿线筛选：半径外的孔必须点名', () => {
  it('超过半径的孔不进剖面，并写明离線多远', () => {
    const m = buildSectionModel(
      source({
        holes: [
          hole({ id: 1, number: 'ZK1', orifice_x: 10, orifice_y: 0 }),
          hole({ id: 9, number: 'ZK9', orifice_x: 10, orifice_y: 60 }),
        ],
        radiusM: 25,
      }),
    );
    expect(m.holes.map((h) => h.number)).toEqual(['ZK1']);
    expect(m.excluded).toHaveLength(1);
    expect(m.excluded[0]?.number).toBe('ZK9');
    expect(m.excluded[0]?.reason).toContain('60.0');
  });

  it('半径 0 = 不限（全部孔都进），改半径只改取孔范围不动数据', () => {
    const all = buildSectionModel(
      source({
        holes: [
          hole({ id: 1, number: 'ZK1', orifice_x: 10, orifice_y: 0 }),
          hole({ id: 9, number: 'ZK9', orifice_x: 10, orifice_y: 60 }),
        ],
        radiusM: 0,
      }),
    );
    expect(all.holes).toHaveLength(2);
    expect(all.excluded).toEqual([]);
  });

  it('缺孔口坐标的孔也算没进剖面，原因写清去哪儿补', () => {
    const m = buildSectionModel(
      source({
        holes: [hole({ id: 7, number: 'ZK7', orifice_x: null, orifice_y: null })],
      }),
    );
    expect(m.holes).toEqual([]);
    expect(m.excluded[0]?.reason).toContain('孔口坐标');
  });

  it('半径设置：坏值回落默认，不设上限', () => {
    expect(parseSectionRadius(null)).toBe(DEFAULT_SECTION_RADIUS_M);
    expect(parseSectionRadius('abc')).toBe(DEFAULT_SECTION_RADIUS_M);
    expect(parseSectionRadius('-5')).toBe(DEFAULT_SECTION_RADIUS_M);
    expect(parseSectionRadius('1200')).toBe(1200); // 用户要往上调就让他调
    expect(parseSectionRadius('0')).toBe(0);
  });
});

describe('色带与未记录区间：与分段页同一批段，缺口不补', () => {
  it('段按深度铺成色带，深度区间与段号跟分段页一一对应', () => {
    const m = buildSectionModel(source());
    const zk1 = m.holes.find((h) => h.number === 'ZK1');
    const segBands = zk1?.bands.filter((b) => b.kind === 'segment') ?? [];
    expect(segBands.map((b) => [b.seq, b.depthTopM, b.depthBottomM])).toEqual([[1, 0, 4]]);
    expect(segBands[0]?.classKey).toBe(RockClass.III);
  });

  it('段间空隙与孔底以深是未记录带，绝不插值成某个类别', () => {
    const m = buildSectionModel(
      source({
        holes: [hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0, total_depth: 12 })],
        segments: [
          seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 4, thickness_m: 4 }),
          seg({ borehole_id: 1, seq: 2, depth_start: 6, depth_end: 10, thickness_m: 4 }),
        ],
      }),
    );
    const bands = m.holes[0]?.bands ?? [];
    expect(bands.map((b) => [b.kind, b.depthTopM, b.depthBottomM])).toEqual([
      ['segment', 0, 4],
      ['unrecorded', 4, 6],
      ['segment', 6, 10],
      ['unrecorded', 10, 12],
    ]);
    const gaps = bands.filter((b) => b.kind === 'unrecorded');
    expect(gaps.every((b) => b.classKey === null && b.classLabel === '未记录')).toBe(true);
    expect(m.holes[0]?.unrecordedCount).toBe(2);
  });

  it('未分类段印「未分类」，人工覆盖过完整性的段带标记且等级取覆盖值', () => {
    const m = buildSectionModel(
      source({
        holes: [hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0 })],
        segments: [
          seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 5, thickness_m: 5, rock_class: null }),
          seg({
            borehole_id: 1,
            seq: 2,
            depth_start: 5,
            depth_end: 10,
            thickness_m: 5,
            integrity_level: IntegrityLevel.RelativelyIntact,
            integrity_override: IntegrityLevel.Broken,
          }),
        ],
      }),
    );
    const bands = (m.holes[0]?.bands ?? []).filter((b) => b.kind === 'segment');
    expect(bands[0]?.classLabel).toBe('未分类');
    expect(bands[1]?.overridden).toBe(true);
    expect(bands[1]?.integrityLabel).toBe(integrityLevelLabel[IntegrityLevel.Broken]);
  });

  it('孔深没入库时用 Σ段厚铺纵轴，并写进警告让人核对', () => {
    const m = buildSectionModel(
      source({
        holes: [hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0, total_depth: null })],
        segments: [seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 7, thickness_m: 7 })],
      }),
    );
    expect(m.holes[0]?.depthFromDb).toBe(false);
    expect(m.holes[0]?.totalDepthM).toBe(7);
    expect(m.warnings.join(' ')).toContain('ZK1');
  });
});

describe('纵轴高程：不假设所有孔同一个高程', () => {
  it('默认基准取参与各孔的最低孔口高程，高差按 topRiseM 铺开', () => {
    const m = buildSectionModel(source());
    expect(m.datum.elevationM).toBe(490);
    expect(m.datum.fromUser).toBe(false);
    const zk1 = m.holes.find((h) => h.number === 'ZK1');
    const zk2 = m.holes.find((h) => h.number === 'ZK2');
    expect(zk1?.topRiseM).toBe(10);
    expect(zk2?.topRiseM).toBe(0);
  });

  it('手填基准就用用户的，并标记来源是用户', () => {
    const m = buildSectionModel(source({ datumElevation: 400 }));
    expect(m.datum).toEqual({ elevationM: 400, fromUser: true });
    expect(m.holes.find((h) => h.number === 'ZK1')?.topRiseM).toBe(100);
  });

  it('一个高程都没有：照样出图，但警告里说明高差没体现', () => {
    const m = buildSectionModel(
      source({
        holes: [hole({ id: 1, number: 'ZK1', orifice_x: 0, orifice_y: 0, orifice_elevation: null })],
      }),
    );
    expect(m.holes[0]?.elevationFromDb).toBe(false);
    expect(m.warnings.join(' ')).toContain('高程');
  });
});

describe('退化输入与人工界线：不抛错、不装得像有数据', () => {
  it('剖面线不足两点：不抛错，返回空剖面并教用户下一步做什么', () => {
    const m = buildSectionModel(source({ linePoints: [P(0, 0)] }));
    expect(m.holes).toEqual([]);
    expect(m.line.lengthM).toBe(0);
    expect(m.warnings.join('')).toContain('至少两个点');
  });

  it('没有孔 / 没有段：结构完整，extent 全 0，孔被列为空白而不是消失', () => {
    const noHoles = buildSectionModel(source({ holes: [], segments: [] }));
    expect(noHoles.extent).toEqual({ maxStationM: 0, maxDepthM: 0, maxRiseM: 0 });
    const noSegs = buildSectionModel(source({ segments: [] }));
    expect(noSegs.holes).toHaveLength(2);
    expect(noSegs.holes.every((h) => h.segmentCount === 0)).toBe(true);
    expect(noSegs.warnings.join(' ')).toContain('没有分段');
  });

  it('界线点数不足或里程越界：列出可编辑的空界线并点名，不静默少画', () => {
    const m = buildSectionModel(
      source({
        boundaries: [
          { id: 11, kind: 'polyline', points: [P(10, 500)], note: '只画了一个点', updated_at: '2026-12-17' },
          {
            id: 12,
            kind: 'polygon',
            points: [P(20, 500), P(30, 495), P(300, 490)],
            note: '跑到线外了',
            updated_at: '2026-12-17',
          },
        ],
      }),
    );
    expect(m.boundaryErrors).toHaveLength(2);
    expect(m.boundaryErrors.join(' ')).toContain('11');
    expect(m.boundaryErrors.join(' ')).toContain('12');
    expect(m.boundaries.find((b) => b.id === 11)?.points).toEqual([]);
  });

  it('口径说明随模型交付：不做地层推断与不插值两句都在', () => {
    const text = buildSectionModel(source()).notes.join('\n');
    expect(text).toContain('人工圈定');
    expect(text).toContain('不插值');
    expect(text).toContain('投影距离');
  });
});
