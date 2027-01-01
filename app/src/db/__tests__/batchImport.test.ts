/**
 * 批量逐孔提交的硬要求测试（计划 3·S3 的验收依据）。
 *
 * 不连真库：注入假 Sql 记录真实 SQL 与绑定值，直接验证两件最容易出事的事——
 * ① 孔与孔不串数据（最严重的失败模式：把 A 孔的回次写进 B 孔）；
 * ② 某一孔入库失败不中断其余孔（失败隔离），且失败原因原样进汇总。
 */
import { describe, expect, it } from 'vitest';
import { commitBatchItems, type BatchCommitItem } from '../batchImport';
import { defaultConfig } from '../../engine/config';
import { IntegrityLevel, RockHardnessLevel, RockStructureType, RockType } from '../../engine/enums';
import type { ImportPreview, ImportRow } from '../../engine/excelImport';
import { countStaleClasses, type Sql } from '..';

const config = defaultConfig();

function mkRow(rowNumber: number, runNo: number, depthStart: number, runLengthM: number): ImportRow {
  return {
    rowNumber,
    runNo,
    runLengthM,
    runTotalLengthM: runLengthM,
    fragCount: null,
    fragLengthCm: null,
    broken: false,
    pieces: [runLengthM * 100],
    runRowCount: 1,
    runPartIndex: 1,
    pieceCount: 1,
    totalLengthCm: runLengthM * 100,
    rqd: 100,
    recoveryPct: 100,
    depthStart,
    depthEnd: depthStart + runLengthM,
    totalPieces: 1,
    jointCount: 1,
    avgSpacingCm: runLengthM * 100,
    level: IntegrityLevel.RelativelyIntact,
    status: 'ok',
    messages: [],
    segmentNo: 0,
    rockType: RockType.NotSet,
    structureType: RockStructureType.NotSet,
    hardness: RockHardnessLevel.NotSet,
  };
}

function mkPreview(boreholeNo: string, rows: ImportRow[]): ImportPreview {
  return {
    error: null,
    rows,
    segments: [],
    segmentNote: '',
    boreholeNo,
    holeParams: {},
    holeParamIssues: [],
    dataQualityNotes: [],
  };
}

interface FakeLog {
  db: Sql;
  /** 每次 saveImport 的入库事务：目标孔 + 该批次的 batch_id */
  importTx: Array<{ hole: unknown; batchId: number }>;
  runInserts: unknown[][];
  segInserts: unknown[][];
  holeInserts: unknown[][];
  paramUpdates: string[];
}

/** 假 Sql：failOnHole 让指定孔的入库事务抛错，用来验证失败隔离 */
function fakeSql(failOnHole?: number): FakeLog {
  const log: FakeLog = {
    db: null as unknown as Sql,
    importTx: [],
    runInserts: [],
    segInserts: [],
    holeInserts: [],
    paramUpdates: [],
  };
  let nextBatch = 100;
  const db: Sql = {
    execute: async (sql, values) => {
      const v = values ?? [];
      if (sql.startsWith('INSERT INTO run_stats')) log.runInserts.push(v);
      else if (sql.startsWith('INSERT INTO segments')) log.segInserts.push(v);
      else if (sql.startsWith('INSERT INTO boreholes')) log.holeInserts.push(v);
      else if (sql.startsWith('UPDATE boreholes SET')) log.paramUpdates.push(sql);
      return { lastInsertId: 900 + log.holeInserts.length, rowsAffected: 1 };
    },
    select: async () => [],
    transaction: async (statements) => {
      const head = statements[0];
      // 明细行与分段是 runOps 走事务批量写的，这里也要按语句归类记录
      for (const st of statements) {
        const v = st.params ?? [];
        if (st.sql.startsWith('INSERT INTO run_stats')) log.runInserts.push(v);
        else if (st.sql.startsWith('INSERT INTO segments')) log.segInserts.push(v);
        else if (st.sql.startsWith('UPDATE boreholes SET') && !st.sql.startsWith('UPDATE boreholes SET total_depth')) {
          log.paramUpdates.push(st.sql);
        }
      }
      // saveImport 的入库事务固定以 DELETE FROM segments 开头，据此与其它批写事务区分
      const isImportTx = head != null && head.sql.startsWith('DELETE FROM segments');
      const hole = head?.params?.[0];
      if (isImportTx && failOnHole != null && hole === failOnHole) {
        throw new Error(`模拟入库失败：孔 ${hole}`);
      }
      const batchId = ++nextBatch;
      if (isImportTx) log.importTx.push({ hole, batchId });
      return batchId;
    },
  };
  log.db = db;
  return log;
}

const item = (over: Partial<BatchCommitItem> & { fileName: string }): BatchCommitItem => ({
  preview: mkPreview('ZK1', []),
  boreholeId: null,
  createNumber: null,
  writeParams: true,
  ...over,
});

describe('commitBatchItems：逐孔提交与失败隔离', () => {
  it('两个孔一批提交：每个孔只写自己的回次与分段，绝不串数据', async () => {
    const log = fakeSql();
    const a = mkPreview('ZK7', [mkRow(4, 1, 0, 2), mkRow(5, 2, 2, 2)]);
    const b = mkPreview('ZK9', [mkRow(4, 5, 0, 3), mkRow(5, 6, 3, 3)]);
    const results = await commitBatchItems(log.db, 1, config, [
      item({ fileName: 'zk7.xlsx', preview: a, boreholeId: 7 }),
      item({ fileName: 'zk9.xlsx', preview: b, boreholeId: 9 }),
    ]);

    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(log.importTx.map((t) => t.hole)).toEqual([7, 9]);

    const batchA = log.importTx[0].batchId;
    const batchB = log.importTx[1].batchId;
    const runsA = log.runInserts.filter((v) => v[0] === batchA).map((v) => v[1]);
    const runsB = log.runInserts.filter((v) => v[0] === batchB).map((v) => v[1]);
    expect(runsA).toEqual([1, 2]); // A 孔的回次绝不能带上 B 孔的 5、6
    expect(runsB).toEqual([5, 6]);
    // 分段插入的第一列是 borehole_id、第二列是 batch_id：两列必须同时对上，才算各写各的孔
    expect(log.segInserts.filter((v) => v[0] === 7).every((v) => v[1] === batchA)).toBe(true);
    expect(log.segInserts.filter((v) => v[0] === 9).every((v) => v[1] === batchB)).toBe(true);
    expect(log.segInserts.some((v) => (v[0] === 7 && v[1] === batchB) || (v[0] === 9 && v[1] === batchA))).toBe(false);
  });

  it('中间那个孔入库失败：前后两个孔照常入库，失败原因原样进汇总', async () => {
    const log = fakeSql(9);
    const mk = (no: number) => mkPreview(`ZK${no}`, [mkRow(4, no, 0, 2)]);
    const results = await commitBatchItems(log.db, 1, config, [
      item({ fileName: 'zk7.xlsx', preview: mk(1), boreholeId: 7 }),
      item({ fileName: 'zk9.xlsx', preview: mk(5), boreholeId: 9 }),
      item({ fileName: 'zk11.xlsx', preview: mk(9), boreholeId: 11 }),
    ]);

    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1].message).toContain('模拟入库失败');
    expect(results[1].message).toContain('孔 9');
    expect(results[1].fileName).toBe('zk9.xlsx');
    expect(log.importTx.map((t) => t.hole)).toEqual([7, 11]); // 第 2 孔失败，第 3 孔仍提交
    expect(results.map((r) => r.boreholeId)).toEqual([7, null, 11]);
  });

  it('陌生孔号没勾选建孔：一个字节都不写库，原因写清"未勾选"', async () => {
    const log = fakeSql();
    const results = await commitBatchItems(log.db, 1, config, [
      item({
        fileName: 'unknown.xlsx',
        preview: mkPreview('ZK99', [mkRow(4, 1, 0, 2)]),
        boreholeId: null,
        createNumber: null,
      }),
    ]);
    expect(results[0].ok).toBe(false);
    expect(results[0].message).toContain('未勾选');
    expect(log.holeInserts).toHaveLength(0);
    expect(log.importTx).toHaveLength(0);
    expect(log.runInserts).toHaveLength(0);
  });

  it('勾选按孔号新建：先建孔（带上参数区填的值），再把数据写进新建出来的孔', async () => {
    const log = fakeSql();
    const preview = mkPreview('ZK99', [mkRow(4, 1, 0, 2)]);
    preview.holeParams = { collarX: 512345, collarY: 3812345, dip: 88 };
    const results = await commitBatchItems(log.db, 1, config, [
      item({ fileName: 'new.xlsx', preview, boreholeId: null, createNumber: 'ZK99' }),
    ]);
    expect(results[0].ok).toBe(true);
    expect(results[0].created).toBe(true);
    expect(log.holeInserts).toHaveLength(1);
    expect(log.holeInserts[0][1]).toBe('ZK99'); // number
    expect(log.holeInserts[0][8]).toBe(512345); // orifice_x
    expect(log.holeInserts[0][9]).toBe(3812345); // orifice_y
    expect(log.holeInserts[0][7]).toBe(88); // inclination_angle（库里存倾角，不换算）
    // 新建出来的孔 id 由 execute 返回，随后入库事务必须用它
    expect(log.importTx.map((t) => t.hole)).toEqual([results[0].boreholeId]);
    expect(results[0].boreholeId).toBe(901);
  });

  it('已有孔且勾选随表写入参数：只发一次参数 UPDATE；不勾选就不发', async () => {
    const preview = mkPreview('ZK7', [mkRow(4, 1, 0, 2)]);
    preview.holeParams = { waterDepth: 12.3 };

    const withWrite = fakeSql();
    await commitBatchItems(withWrite.db, 1, config, [
      item({ fileName: 'a.xlsx', preview, boreholeId: 7, writeParams: true }),
    ]);
    expect(withWrite.paramUpdates).toHaveLength(1);
    expect(withWrite.paramUpdates[0]).toContain('groundwater_depth');
    expect(withWrite.paramUpdates[0]).not.toContain('orifice_x'); // 模板没填的字段不进 SQL

    const withoutWrite = fakeSql();
    await commitBatchItems(withoutWrite.db, 1, config, [
      item({ fileName: 'b.xlsx', preview, boreholeId: 7, writeParams: false }),
    ]);
    expect(withoutWrite.paramUpdates).toHaveLength(0);
  });
});

describe('commitBatchItems：取消门控（计划 11·S6/S7）', () => {
  it('在第 2 个孔之前取消：已提交的孔保留，其余一个都不写，并写明"已取消，未写入"', async () => {
    const log = fakeSql();
    const results = await commitBatchItems(
      log.db,
      1,
      config,
      [
        item({ fileName: 'zk7.xlsx', boreholeId: 7, preview: mkPreview('ZK7', [mkRow(4, 1, 0, 2)]) }),
        item({ fileName: 'zk9.xlsx', boreholeId: 9, preview: mkPreview('ZK9', [mkRow(4, 1, 0, 2)]) }),
        item({ fileName: 'zk11.xlsx', boreholeId: 11, preview: mkPreview('ZK11', [mkRow(4, 1, 0, 2)]) }),
      ],
      // 第一个孔一落库，用户就点了取消（onProgress 是在处理下一个孔之前回报的，不能拿它当已提交数）
      undefined,
      () => log.importTx.length < 1,
    );

    expect(results).toHaveLength(3);
    expect(results[0].ok).toBe(true);
    expect(results.slice(1).map((r) => r.message)).toEqual(['已取消，未写入', '已取消，未写入']);
    // 取消之后没有再多写一个孔：入库事务只发生过一次
    expect(log.importTx.map((t) => t.hole)).toEqual([7]);
  });

  it('不传取消门控时行为不变：三个孔全部提交', async () => {
    const log = fakeSql();
    const results = await commitBatchItems(log.db, 1, config, [
      item({ fileName: 'zk7.xlsx', boreholeId: 7, preview: mkPreview('ZK7', [mkRow(4, 1, 0, 2)]) }),
      item({ fileName: 'zk9.xlsx', boreholeId: 9, preview: mkPreview('ZK9', [mkRow(4, 1, 0, 2)]) }),
      item({ fileName: 'zk11.xlsx', boreholeId: 11, preview: mkPreview('ZK11', [mkRow(4, 1, 0, 2)]) }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(log.importTx.map((t) => t.hole)).toEqual([7, 9, 11]);
  });
});

describe('导入即持久化类别（报告 D-02：界面有类别、报表全未分类）', () => {
  /** 会记事的小库：saveImport 插进去的分段留下来，收尾的重算再把它读回去、写回类别与依据 */
  function stateful(): { db: Sql; rows: Record<string, unknown>[] } {
    const rows: Record<string, unknown>[] = [];
    let nextId = 1;
    const db: Sql = {
      execute: async () => ({ lastInsertId: 0, rowsAffected: 1 }),
      select: async <T>(sql: string, bind?: unknown[]): Promise<T[]> => {
        const v = (bind ?? []).map(Number);
        if (/^SELECT \* FROM boreholes WHERE id = \?1$/.test(sql)) {
          return [
            {
              id: v[0],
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
            },
          ] as unknown as T[];
        }
        if (/^SELECT \* FROM projects WHERE id = \?1$/.test(sql)) {
          return [
            {
              id: 1,
              project_number: 'P1',
              name: '测试',
              phase: '',
              cave_axis_azimuth: null,
              created_at: '',
              survey_unit: '',
              compiler: '',
              reviewer: '',
            },
          ] as unknown as T[];
        }
        return rows.map((r) => ({ ...r })) as unknown as T[];
        return [];
      },
      transaction: async (statements) => {
        let batchId = 500;
        for (const st of statements) {
          const q = st.params ?? [];
          if (st.sql.startsWith('INSERT INTO segments')) {
            batchId = Number(q[1]);
            rows.push({
              id: nextId++,
              borehole_id: Number(q[0]),
              batch_id: Number(q[1]),
              seq: Number(q[2]),
              depth_start: Number(q[3]),
              depth_end: Number(q[4]),
              thickness_m: Number(q[5]),
              run_count: Number(q[6]),
              total_pieces: Number(q[7]),
              spacing_cm: Number(q[8]),
              rqd: Number(q[9]),
              integrity_level: Number(q[10]),
              integrity_override: null,
              rock_type: Number(q[11]),
              structure_type: Number(q[12]),
              hardness: Number(q[13]),
              homogeneity: 1,
              groundwater: 1,
              cave_angle_lt30: 0,
              rock_class: null,
              basis: null,
              f02_profile: null,
              adjust_note: null,
              updated_at: '',
            });
          } else if (/^UPDATE segments SET integrity_level = \?2/.test(st.sql)) {
            const row = rows.find((r) => r.id === Number(q[0]));
            if (row != null) {
              row.integrity_level = Number(q[1]);
              row.rock_class = q[2] as number | null;
              row.basis = q[3] as string;
              row.f02_profile = q[5] as string;
            }
          }
        }
        return batchId;
      },
    };
    return { db, rows };
  }

  it('提交导入后库里就带着判定依据与方案名，紧接着导报表不会被闸门拦下', async () => {
    const { db, rows } = stateful();
    const row = {
      ...mkRow(4, 1, 0, 2),
      rockType: RockType.HardRock,
      structureType: RockStructureType.Massive,
      hardness: RockHardnessLevel.StrongRock,
    };
    const results = await commitBatchItems(db, 1, config, [
      item({ fileName: 'zk7.xlsx', preview: mkPreview('ZK1', [row]), boreholeId: 7 }),
    ]);
    expect(results[0].ok).toBe(true);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].basis).length, '库里没写依据，报表就只能全"未分类"').toBeGreaterThan(0);
    expect(rows[0].f02_profile).toBe(config.f02Rules.name);
    // 这一孔的库与当前口径已经一致：导出前的对账不再点名（报告 D-02 的验收口径）
    expect(await countStaleClasses(db, [7], config)).toBe(0);
  });
});
