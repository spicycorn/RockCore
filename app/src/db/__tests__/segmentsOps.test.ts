/**
 * 分段人工拆合与一键重算的数据层用例（计划 4·S1/S3/S5）。
 *
 * 这里不连真 SQLite：repos 只依赖最小 Sql 接口，所以用一个小桩把库"跑起来"——
 * 它能对真实发出的语句做状态迁移，于是「守恒」「seq 连续」「人工覆盖段没被写掉」
 * 这些结论是可断言的，而不是靠读代码点头。
 * 注意：INSERT..SELECT 的语义由桩按本仓库用法模拟，SQL 语法本身仍要真机跑一次才算数（台账 B 组）。
 */
import { describe, expect, it } from 'vitest';
import {
  listSegments,
  mergeSegments,
  regradeAutoIntegrity,
  saveSegmentClassifications,
  splitSegment,
  type BoreholeRow,
  type ProjectRow,
  type SegmentRow,
  type Sql,
} from '..';
import { buildRockSegments, type RockMassRunInput } from '../../engine/segments';
import { judgeIntegrity } from '../../engine/integrity';
import { defaultThresholds, type RockSpecificationConfig } from '../../engine/config';
import { builtinF02RuleSet } from '../../engine/f02Rules';
import { IntegrityLevel } from '../../engine/enums';
import { ensureSchema, SCHEMA_VERSION } from '../schema';

/** 库里的回次行（只放用例关心的列） */
interface RunRow {
  id: number;
  batch_id: number;
  run_no: number;
  part_index: number;
  part_total: number;
  depth_start: number;
  depth_end: number;
  total_pieces: number;
  rqd: number;
  broken: number;
  frag_count: number | null;
  frag_length_cm: number | null;
}

/** 只实现本用例用到的语句；其余一律抛错，防止"悄悄支持了没验证过的写法" */
class FakeDb {
  segments: SegmentRow[] = [];
  runs: RunRow[] = [];
  hole: BoreholeRow | null = null;
  project: ProjectRow | null = null;
  /** 全部写语句（含事务内的），按发生顺序 */
  writes: { sql: string; values: unknown[] }[] = [];
  private nextId = 1000;

  private norm(sql: string): string {
    return sql.replace(/\s+/g, ' ').trim();
  }

  private push(sql: string, values: unknown[]): void {
    this.writes.push({ sql: this.norm(sql), values });
  }

  /** 事务必须原子：这里先全量校验再落，任一没被支持就整组不生效 */
  private apply(sqlRaw: string, values: unknown[]): void {
    const sql = this.norm(sqlRaw);
    const v = values;
    if (
      /^UPDATE segments SET seq = seq \+ 1, updated_at = \?2 WHERE borehole_id = \?1 AND depth_start > \?3$/.test(sql)
    ) {
      for (const s of this.segments) if (s.borehole_id === v[0] && s.depth_start > Number(v[2])) s.seq += 1;
      return;
    }
    if (sql.startsWith('INSERT INTO segments (')) {
      const src = this.segments.find((s) => s.id === Number(v[0]));
      if (src == null) throw new Error('INSERT..SELECT 找不到来源段');
      this.segments.push({
        ...src,
        id: this.nextId++,
        seq: Number(v[1]),
        depth_start: Number(v[2]),
        thickness_m: Number(v[3]),
        run_count: Number(v[4]),
        total_pieces: Number(v[5]),
        spacing_cm: Number(v[6]),
        rqd: Number(v[7]),
        adjust_note: v[8] as string,
        updated_at: v[9] as string,
      });
      return;
    }
    if (
      /^UPDATE segments SET depth_end = \?2, thickness_m = \?3, run_count = \?4, total_pieces = \?5, spacing_cm = \?6, rqd = \?7, adjust_note = \?8, updated_at = \?9 WHERE id = \?1$/.test(
        sql,
      )
    ) {
      const row = this.segments.find((s) => s.id === Number(v[0]));
      if (row == null) throw new Error('UPDATE 段不存在');
      row.depth_end = Number(v[1]);
      row.thickness_m = Number(v[2]);
      row.run_count = Number(v[3]);
      row.total_pieces = Number(v[4]);
      row.spacing_cm = Number(v[5]);
      row.rqd = Number(v[6]);
      row.adjust_note = v[7] as string;
      row.updated_at = v[8] as string;
      return;
    }
    if (/^DELETE FROM segments WHERE id = \?1$/.test(sql)) {
      this.segments = this.segments.filter((s) => s.id !== Number(v[0]));
      return;
    }
    if (
      /^UPDATE segments SET seq = seq - \?2, updated_at = \?3 WHERE borehole_id = \?1 AND depth_start > \?4$/.test(sql)
    ) {
      // ?4 是第 4 个绑定值（下标 3）：这里取错下标就会静默不位移，seq 断言必须变红
      for (const s of this.segments) if (s.borehole_id === v[0] && s.depth_start > Number(v[3])) s.seq -= Number(v[1]);
      return;
    }
    if (
      /^UPDATE segments SET integrity_level = \?2, rock_class = \?3, basis = \?4, updated_at = \?5, f02_profile = \?6 WHERE id = \?1 AND integrity_override IS NULL$/.test(
        sql,
      )
    ) {
      const row = this.segments.find((s) => s.id === Number(v[0]));
      // SQLite 的 WHERE 守卫在这里同样生效：人判过的段一条都写不进去
      if (row == null || row.integrity_override != null) return;
      row.integrity_level = Number(v[1]);
      row.rock_class = v[2] as number | null;
      row.basis = v[3] as string | null;
      row.updated_at = v[4] as string;
      row.f02_profile = v[5] as string | null;
      return;
    }
    if (/^UPDATE segments SET integrity_override = \?1/.test(sql)) {
      // ?12 才是段 id（计划 10 在 ?11 处多绑了溯源列，桩必须跟着挪，否则写错行还能"通过"）
      const row = this.segments.find((s) => s.id === Number(v[11]));
      if (row == null) return;
      row.integrity_override = v[0] as number | null;
      row.rock_class = v[7] as number | null;
      row.basis = v[8] as string | null;
      row.f02_profile = v[10] as string | null;
      return;
    }
    throw new Error(`桩没实现这条写语句：${sql}`);
  }

  readonly sql: Sql = {
    execute: async (stmt: string, bind?: unknown[]) => {
      this.push(stmt, bind ?? []);
      this.apply(stmt, bind ?? []);
      return { lastInsertId: 0, rowsAffected: 1 };
    },
    select: async <T>(stmt: string, bind?: unknown[]): Promise<T[]> => {
      const sql = this.norm(stmt);
      const v = bind ?? [];
      if (/^SELECT \* FROM segments WHERE id = \?1$/.test(sql)) {
        return this.segments.filter((s) => s.id === Number(v[0])).map((s) => ({ ...s })) as unknown as T[];
      }
      if (/^SELECT \* FROM segments WHERE borehole_id = \?1 ORDER BY depth_start$/.test(sql)) {
        return this.segments
          .filter((s) => s.borehole_id === Number(v[0]))
          .sort((a, b) => a.depth_start - b.depth_start)
          .map((s) => ({ ...s })) as unknown as T[];
      }
      if (/^SELECT \* FROM segments WHERE id IN \(/.test(sql)) {
        const ids = new Set(v.map(Number));
        return this.segments
          .filter((s) => ids.has(s.id))
          .sort((a, b) => a.depth_start - b.depth_start || a.seq - b.seq)
          .map((s) => ({ ...s })) as unknown as T[];
      }
      if (sql.includes('FROM run_stats rs')) {
        // 用例里一孔一批：按孔查等价于按批查
        return (this.hole?.id === Number(v[0]) ? this.runs : []).map((r) => ({ ...r })) as unknown as T[];
      }
      if (/^SELECT \* FROM boreholes WHERE id = \?1$/.test(sql)) {
        return (this.hole != null && this.hole.id === Number(v[0]) ? [this.hole] : []) as unknown as T[];
      }
      if (/^SELECT \* FROM projects WHERE id = \?1$/.test(sql)) {
        return (this.project != null && this.project.id === Number(v[0]) ? [this.project] : []) as unknown as T[];
      }
      throw new Error(`桩没实现这条查询：${sql}`);
    },
    transaction: async (statements) => {
      const copies = statements.map((st) => ({ sql: st.sql, values: [...(st.params ?? [])] }));
      const snapshot = JSON.stringify(this.segments);
      try {
        for (const st of copies) {
          this.push(st.sql, st.values);
          this.apply(st.sql, st.values);
        }
      } catch (ex) {
        this.segments = JSON.parse(snapshot) as SegmentRow[]; // 原子性：整组回滚
        throw ex;
      }
      return 0;
    },
  };
}

function seg(partial: Partial<SegmentRow> & { id: number; depth_start: number; depth_end: number }): SegmentRow {
  const thickness = Math.round((partial.depth_end - partial.depth_start) * 10000) / 10000;
  const pieces = partial.total_pieces ?? 10;
  return {
    borehole_id: 1,
    batch_id: 1,
    seq: 1,
    thickness_m: thickness,
    run_count: 2,
    total_pieces: pieces,
    spacing_cm: pieces > 0 ? Math.round(((thickness * 100) / pieces) * 100) / 100 : 0,
    rqd: 50,
    integrity_level: IntegrityLevel.Poor,
    integrity_override: null,
    rock_type: 1,
    structure_type: 1,
    hardness: 1,
    homogeneity: 1,
    groundwater: 1,
    cave_angle_lt30: 0,
    rock_class: 3,
    basis: '自动',
    f02_profile: null,
    adjust_note: null,
    updated_at: '2026-01-01T00:00:00.000Z',
    ...partial,
  } as SegmentRow;
}

function run(partial: Partial<RunRow> & { depth_start: number; depth_end: number }): RunRow {
  return {
    id: Math.round(partial.depth_start * 1000),
    batch_id: 1,
    run_no: 1,
    part_index: 1,
    part_total: 1,
    total_pieces: 5,
    rqd: 50,
    broken: 0,
    frag_count: 0,
    frag_length_cm: 0,
    ...partial,
  } as RunRow;
}

function hole(over: Partial<BoreholeRow> = {}): BoreholeRow {
  return {
    id: 1,
    project_id: 1,
    number: 'ZK1',
    orifice_elevation: 100,
    total_depth: 20,
    measured_depth: null,
    groundwater_depth: null,
    inclination_angle: 90,
    azimuth: null,
    created_at: '',
    orifice_x: null,
    orifice_y: null,
    orifice_z: null,
    ...over,
  } as BoreholeRow;
}

function project(over: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: 1,
    project_number: 'P1',
    name: '测试',
    phase: '',
    cave_axis_azimuth: null,
    created_at: '',
    ...over,
  } as ProjectRow;
}

function config(): RockSpecificationConfig {
  return {
    thresholds: defaultThresholds(),
    integrityLevelCriteria: undefined,
    f02Rules: builtinF02RuleSet(),
  } as unknown as RockSpecificationConfig;
}

describe('splitSegment：人工拆段', () => {
  function setup(): FakeDb {
    const f = new FakeDb();
    // 段的聚合量全部从 run_stats 现算：段没挂上孔就查不到回次，必须报错而不是算出 0
    f.hole = hole();
    f.segments = [seg({ id: 11, seq: 1, depth_start: 0, depth_end: 6, total_pieces: 30, run_count: 3, rqd: 60 })];
    f.runs = [
      run({ depth_start: 0, depth_end: 2, total_pieces: 10, rqd: 60 }),
      run({ depth_start: 2, depth_end: 4, run_no: 2, total_pieces: 10, rqd: 60 }),
      run({ depth_start: 4, depth_end: 6, run_no: 3, total_pieces: 10, rqd: 60 }),
    ];
    return f;
  }

  it('拆在回次边界：两段深度首尾相接，Σ段厚与 Σn 守恒，seq 连续', async () => {
    const f = setup();
    const { first, second, prorated } = await splitSegment(f.sql, 11, 2);
    expect(prorated).toEqual([]);
    expect(second.depth_start).toBe(2);
    expect(first.depth_end).toBe(2);
    expect(Math.round((first.thickness_m + second.thickness_m) * 10000) / 10000).toBe(6);
    expect(first.total_pieces + second.total_pieces).toBe(30);
    const rows = await listSegments(f.sql, 1);
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(rows.map((r) => r.id)).toEqual([11, second.id]);
    // 新行的间距与 RQD 由聚合量现算，不能照抄原段
    expect(second.spacing_cm).toBe(20);
    expect(second.rqd).toBe(60);
  });

  it('拆在回次内部：按比例摊派并被点名，总量仍然守恒', async () => {
    const f = setup();
    const { first, second, prorated } = await splitSegment(f.sql, 11, 3);
    expect(prorated).toEqual(['2']);
    expect(first.total_pieces + second.total_pieces).toBe(30);
    expect(Math.round((first.thickness_m + second.thickness_m) * 10000) / 10000).toBe(6);
    expect(second.adjust_note ?? '').toContain('按比例摊');
    expect(first.adjust_note ?? '').toContain('人工拆分');
  });

  it('破碎回次的 RQD 分子按 0 计（与导入期同口径），段厚与段数照常累计', async () => {
    const f = new FakeDb();
    f.hole = hole();
    f.segments = [seg({ id: 12, seq: 1, depth_start: 0, depth_end: 4, total_pieces: 20, run_count: 2, rqd: 30 })];
    f.runs = [
      run({ depth_start: 0, depth_end: 2, total_pieces: 10, rqd: 60 }),
      // 破碎回次：库里也可能留着 rqd/碎屑数字，但归并口径一律按 0 参与计算
      run({
        depth_start: 2,
        depth_end: 4,
        run_no: 2,
        total_pieces: 10,
        rqd: 60,
        broken: 1,
        frag_count: 50,
        frag_length_cm: 500,
      }),
    ];
    const { first, second } = await splitSegment(f.sql, 12, 2);
    expect(first.rqd).toBe(60);
    expect(second.rqd).toBe(0);
    expect(second.thickness_m).toBe(2);
    expect(second.total_pieces).toBe(10);
  });

  it('非法深度只报错，一条写语句都不发', async () => {
    const f = setup();
    await expect(splitSegment(f.sql, 11, 6.5)).rejects.toThrow(/拆分深度/);
    await expect(splitSegment(f.sql, 11, 0)).rejects.toThrow(/拆分深度/);
    await expect(splitSegment(f.sql, 999, 3)).rejects.toThrow(/已经不存在/);
    expect(f.writes.filter((w) => /INSERT|UPDATE|DELETE/.test(w.sql))).toEqual([]);
    expect(f.segments).toHaveLength(1);
  });

  it('两半都沿用原段的人工覆盖与 F.0.2（沿用现状，不替用户改判）', async () => {
    const f = setup();
    f.segments = [
      seg({
        id: 11,
        seq: 1,
        depth_start: 0,
        depth_end: 6,
        total_pieces: 30,
        integrity_override: IntegrityLevel.Broken,
        rock_type: 2,
        hardness: 3,
      }),
    ];
    const { first, second } = await splitSegment(f.sql, 11, 2);
    expect(first.integrity_override).toBe(IntegrityLevel.Broken);
    expect(second.integrity_override).toBe(IntegrityLevel.Broken);
    expect(second.rock_type).toBe(2);
    expect(second.hardness).toBe(3);
  });

  it('两条溯源各走各的列：拆分照抄方案名、分类保存覆盖 basis 但不动 adjust_note', async () => {
    const f = setup();

    // ① 先给原段记一个判定方案，再拆分——新段是同一次判定的延续，方案名必须跟着照抄
    await saveSegmentClassifications(f.sql, [
      {
        id: 11,
        integrityOverride: null,
        rockType: 1,
        structureType: 1,
        hardness: 1,
        homogeneity: 1,
        groundwater: 1,
        caveAngleLt30: false,
        rockClass: 3,
        basis: '原段依据',
        f02Profile: '甲方案',
      },
    ]);
    const { second } = await splitSegment(f.sql, 11, 2);
    expect(second.f02_profile).toBe('甲方案');
    const before = second.adjust_note ?? '';
    expect(before.length).toBeGreaterThan(0);

    // ② 再保存分类：basis 被整段覆盖（这是既有语义），方案名进自己的列、adjust_note 一个字都不动
    await saveSegmentClassifications(f.sql, [
      {
        id: second.id,
        integrityOverride: null,
        rockType: 1,
        structureType: 1,
        hardness: 1,
        homogeneity: 1,
        groundwater: 1,
        caveAngleLt30: false,
        rockClass: 3,
        basis: '查表规则2……',
        f02Profile: '乙方案（现场改）',
      },
    ]);
    const after = f.segments.find((s) => s.id === second.id)!;
    expect(after.basis).toBe('查表规则2……');
    expect(after.f02_profile).toBe('乙方案（现场改）');
    expect(after.adjust_note).toBe(before);
  });

  it('绝不写原始记录：整场操作里没有一条针对 run_stats / import_batches 的写语句', async () => {
    const f = setup();
    await splitSegment(f.sql, 11, 3);
    await mergeSegments(f.sql, [11, ...f.segments.filter((s) => s.id !== 11).map((s) => s.id)]);
    const dirty = f.writes.filter((w) => /run_stats|import_batches/.test(w.sql) && !/FROM/.test(w.sql));
    expect(dirty).toEqual([]);
  });

  it('矛盾组合进不了库：点名报错、整批不落库，合法组合照常能存（P-01 写入层）', async () => {
    const f = setup();
    const legal = {
      id: 11,
      integrityOverride: null,
      rockType: 1, // 硬质岩
      structureType: 1, // 整体状或巨厚层状结构（两边通用）
      hardness: 1, // 坚硬岩
      homogeneity: 1,
      groundwater: 1,
      caveAngleLt30: false,
      rockClass: 3,
      basis: '自动',
      f02Profile: null,
    };
    const before = f.writes.length;

    // 报告里的病根组合：硬质岩 + 较软岩
    await expect(saveSegmentClassifications(f.sql, [{ ...legal, hardness: 3 }])).rejects.toThrow(
      /E_FIELD_CONSISTENCY｜段 #11：坚硬程度「较软岩」与岩质「硬质岩」矛盾/,
    );
    // 两段各有各的矛盾，两句都点名（不能只报第一个就放过第二个）
    await expect(
      saveSegmentClassifications(f.sql, [
        { ...legal, hardness: 3 },
        { ...legal, id: 12, structureType: 11 }, // 碎块状或碎屑状结构属软质岩
      ]),
    ).rejects.toThrow(/段 #11：[\s\S]*段 #12：[\s\S]*结构「块状或次块状结构」属软质岩/);
    expect(f.writes.length, '被拒的写语句一条都不许发出去').toBe(before);
    expect(JSON.stringify(f.segments)).toContain('"id":11'); // 原段还在，没被半写坏

    // 合法组合必须能存：否则这道断言就成了"什么都写不进"的假绿
    await saveSegmentClassifications(f.sql, [legal]);
    expect(f.writes.length).toBeGreaterThan(before);
  });
});

describe('mergeSegments：人工合并', () => {
  function setup(): FakeDb {
    const f = new FakeDb();
    f.hole = hole();
    // run_stats 与段字段口径一致：合并现算值必须等于旧断言（4 段 40 块 RQD 44）
    f.runs = [
      run({ run_no: 1, depth_start: 0, depth_end: 1.5, total_pieces: 5, rqd: 0 }),
      run({ run_no: 2, depth_start: 1.5, depth_end: 3, total_pieces: 5, rqd: 40 }),
      run({ run_no: 3, depth_start: 3, depth_end: 4, total_pieces: 15, rqd: 60 }),
      run({ run_no: 4, depth_start: 4, depth_end: 5, total_pieces: 15, rqd: 100 }),
    ];
    f.segments = [
      seg({ id: 21, seq: 1, depth_start: 0, depth_end: 3, thickness_m: 3, total_pieces: 10, run_count: 2, rqd: 20 }),
      seg({ id: 22, seq: 2, depth_start: 3, depth_end: 5, thickness_m: 2, total_pieces: 30, run_count: 2, rqd: 80 }),
      seg({
        id: 23,
        seq: 3,
        depth_start: 5.5,
        depth_end: 8,
        thickness_m: 2.5,
        total_pieces: 10,
        run_count: 1,
        rqd: 40,
      }),
    ];
    return f;
  }

  it('合并相邻两段：厚度与段数相加，RQD 按厚度加权，只留一行且 seq 连续', async () => {
    const f = setup();
    const merged = await mergeSegments(f.sql, [21, 22]);
    expect(merged.depth_end).toBe(5);
    expect(merged.thickness_m).toBe(5);
    expect(merged.total_pieces).toBe(40);
    expect(merged.run_count).toBe(4);
    expect(merged.spacing_cm).toBe(12.5);
    // (20%×300cm + 80%×200cm) / 500cm = 44 —— 直接平均会得到 50，那是错的
    expect(merged.rqd).toBe(44);
    expect(merged.adjust_note ?? '').toContain('人工合并段 #21、#22');
    const rows = await listSegments(f.sql, 1);
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(rows.map((r) => r.id)).toEqual([21, 23]);
  });

  it('深度有空洞的两段拒绝合并，且不落库', async () => {
    const f = setup();
    await expect(mergeSegments(f.sql, [22, 23])).rejects.toThrow(/有空洞/);
    expect(f.writes).toEqual([]);
    expect(f.segments).toHaveLength(3);
  });

  it('不同导入批次不合并（口径不同，硬并会混数据）', async () => {
    const f = setup();
    f.segments[1].batch_id = 2;
    await expect(mergeSegments(f.sql, [21, 22])).rejects.toThrow(/不同导入批次/);
    expect(f.writes).toEqual([]);
  });

  it('人工覆盖不一致就拒绝：合并不能替人决定沿用哪个判定', async () => {
    const f = setup();
    f.segments[1].integrity_override = IntegrityLevel.Broken;
    await expect(mergeSegments(f.sql, [21, 22])).rejects.toThrow(/人工覆盖等级不一致/);
    expect(f.writes).toEqual([]);
  });

  it('基线（重测 R-02）：6 回次段拆 7.5m 得 4+3 再合回，回次数必须回 6', async () => {
    const f = new FakeDb();
    f.hole = hole();
    f.runs = [
      run({ run_no: 1, depth_start: 0, depth_end: 2, total_pieces: 10 }),
      run({ run_no: 2, depth_start: 2, depth_end: 4, total_pieces: 12 }),
      run({ run_no: 3, depth_start: 4, depth_end: 6, total_pieces: 8 }),
      run({ run_no: 4, depth_start: 6, depth_end: 8.5, total_pieces: 15 }), // 跨 7.5m 拆分点
      run({ run_no: 5, depth_start: 8.5, depth_end: 11, total_pieces: 9 }),
      run({ run_no: 6, depth_start: 11, depth_end: 15, total_pieces: 11 }),
    ];
    f.segments = [
      seg({ id: 41, seq: 1, depth_start: 0, depth_end: 15, thickness_m: 15, total_pieces: 65, run_count: 6 }),
    ];

    const split = await splitSegment(f.sql, 41, 7.5);
    expect(split.first.run_count).toBe(4); // 旧病：这里 4，后段 3，合回去变 7
    expect(split.second.run_count).toBe(3);

    const merged = await mergeSegments(f.sql, [split.first.id, split.second.id]);
    expect(merged.run_count).toBe(6);
    expect(merged.total_pieces).toBe(65);
    expect(merged.depth_end).toBe(15);
    expect(merged.thickness_m).toBe(15);
  });
});

describe('regradeAutoIntegrity：一键重算', () => {
  /** 一段正常 + 一段人工覆盖 + 一段含破碎回次 */
  function setup(): FakeDb {
    const f = new FakeDb();
    f.hole = hole();
    f.project = project();
    f.runs = [
      run({ depth_start: 0, depth_end: 2, total_pieces: 4, rqd: 70, frag_count: 20, frag_length_cm: 100 }),
      run({ depth_start: 2, depth_end: 4, run_no: 2, total_pieces: 4, rqd: 70, frag_count: 20, frag_length_cm: 100 }),
      run({ depth_start: 4, depth_end: 6, run_no: 3, total_pieces: 4, rqd: 70, frag_count: 20, frag_length_cm: 100 }),
      run({ depth_start: 6, depth_end: 8, run_no: 4, total_pieces: 4, rqd: 70, broken: 1 }),
    ];
    f.segments = [
      seg({
        id: 31,
        seq: 1,
        depth_start: 0,
        depth_end: 4,
        thickness_m: 4,
        total_pieces: 8,
        rqd: 70,
        rock_class: 3,
        basis: '旧依据',
      }),
      seg({
        id: 32,
        seq: 2,
        depth_start: 4,
        depth_end: 6,
        thickness_m: 2,
        total_pieces: 4,
        rqd: 70,
        integrity_level: IntegrityLevel.Intact,
        integrity_override: IntegrityLevel.Intact,
        rock_class: 2,
        basis: '人判依据',
      }),
      // 破碎不是段上的列，而是"段内回次含破碎标记"推出来的：6–8m 那个回次 broken=1
      seg({ id: 33, seq: 3, depth_start: 6, depth_end: 8, thickness_m: 2, total_pieces: 4, rqd: 0 }),
    ];
    return f;
  }

  it('人工覆盖段一个字节都不写（等级、类别、依据全原样）', async () => {
    const f = setup();
    const r = await regradeAutoIntegrity(f.sql, [1], config());
    expect(r.keptOverride).toBe(1);
    const kept = f.segments.find((s) => s.id === 32)!;
    expect(kept.integrity_level).toBe(IntegrityLevel.Intact);
    expect(kept.rock_class).toBe(2);
    expect(kept.basis).toBe('人判依据');
    const written = f.writes.filter((w) => w.values[0] === 32);
    expect(written).toEqual([]);
  });

  it('每条写语句都带 override 守卫，且同时写回类别与依据（不能只改等级）', async () => {
    const f = setup();
    await regradeAutoIntegrity(f.sql, [1], config());
    const writes = f.writes.filter((w) => /UPDATE segments SET integrity_level/.test(w.sql));
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) {
      expect(w.sql).toContain('rock_class = ?3');
      expect(w.sql).toContain('basis = ?4');
      expect(w.sql).toContain('integrity_override IS NULL');
    }
  });

  it('含破碎回次的段直接判破碎，不走间距判级', async () => {
    const f = setup();
    await regradeAutoIntegrity(f.sql, [1], config());
    expect(f.segments.find((s) => s.id === 33)!.integrity_level).toBe(IntegrityLevel.Broken);
  });

  it('碎屑均值口径与导入期一致：同一段数据「重算」与「按导入路径重算」等级相同', async () => {
    const f = setup();
    await regradeAutoIntegrity(f.sql, [1], config());
    const regraded = f.segments.find((s) => s.id === 31)!.integrity_level;

    // 导入期口径：回次 → 归并器 → RockMassSegment.fragMeanSizeCm → judgeIntegrity
    const inputs: RockMassRunInput[] = f.runs.slice(0, 2).map((r, i) => ({
      key: i,
      depthStart: r.depth_start,
      depthEnd: r.depth_end,
      totalPieces: r.total_pieces,
      totalLengthCm: (r.rqd / 100) * (r.depth_end - r.depth_start) * 100,
      fragCount: r.frag_count ?? 0,
      fragLengthCm: r.frag_length_cm ?? 0,
      rockTypeKey: 0,
    }));
    const built = buildRockSegments(inputs, 0, 1)[0];
    const importLevel = judgeIntegrity(
      built.spacingCm,
      config().integrityLevelCriteria,
      built.fragMeanSizeCm,
      config().thresholds.fragMeanSizeThresholdCm,
    );
    expect(regraded).toBe(importLevel);
    expect(regraded).not.toBe(IntegrityLevel.Unknown);
  });

  it('逐孔回报进度（耗时操作不能让界面静默）', async () => {
    const f = setup();
    const seen: string[] = [];
    await regradeAutoIntegrity(f.sql, [1, 2], config(), (done, total, label) => {
      seen.push(`${done}/${total}/${label}`);
    });
    expect(seen).toEqual(['1/2/ZK1', '2/2/#2']);
  });
});

describe('溯源列、抬头列与已退出表的迁移（加列的可空性有讲究，删表只删已退出的那两张）', () => {
  it('v5 旧库一路升到当前版本：只发幂等 ADD COLUMN，删除只有剖面两张表，没有 RENAME / 改类型', async () => {
    const statements: string[] = [];
    let writtenVersion = 0;
    await ensureSchema(
      async (sql) => {
        statements.push(sql);
      },
      async () => 5,
      async (v) => {
        writtenVersion = v;
      },
    );
    const alters = statements.filter((s) => /ALTER TABLE/.test(s));
    expect(alters).toEqual([
      'ALTER TABLE segments ADD COLUMN adjust_note TEXT',
      "ALTER TABLE projects ADD COLUMN survey_unit TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN compiler TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN reviewer TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE segments ADD COLUMN f02_profile TEXT',
    ]);
    // 删除面收窄到"已退出的两张表"：多一张、少一张、或者动到改名与改类型，都算事故
    expect(statements.filter((s) => /DROP TABLE/.test(s))).toEqual([
      'DROP TABLE IF EXISTS profile_boundaries',
      'DROP TABLE IF EXISTS profile_lines',
    ]);
    expect(statements.join(' ')).not.toMatch(/RENAME|MODIFY COLUMN|DROP COLUMN|DROP DATABASE/i);
    // 抬头三列必须 NOT NULL DEFAULT ''：默认值写错的话，旧库那些行在报表里会变成第三种含义
    const header = alters.filter((s) => /ALTER TABLE projects/.test(s));
    expect(header).toHaveLength(3);
    expect(header.every((s) => /NOT NULL DEFAULT ''/.test(s))).toBe(true);
    // 溯源列正好相反：必须**可空、无默认**。改造前判的段就该是 NULL，
    // 给个默认值等于替所有历史数据谎称"当时用的是某套方案"。
    const f02 = alters.filter((s) => /f02_profile/.test(s));
    expect(f02).toEqual(['ALTER TABLE segments ADD COLUMN f02_profile TEXT']);
    expect(f02[0]).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(writtenVersion).toBe(SCHEMA_VERSION);
  });
});
