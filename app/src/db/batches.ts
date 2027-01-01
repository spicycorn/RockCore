// 导入批次与回次台账：一次导入写一批回次，批次列表供追溯与撤销。

import type { ImportRow, ImportSegment } from '../engine/excelImport';
import type { RockSpecificationConfig } from '../engine/config';

import { regradeHoleSegments } from './regrade';
import type { BatchRow, ImportBatchInput, RunStatRow } from './rows';
import type { Sql } from './sql';
import { runOps } from './sql';

/**
 * 导入落库：同钻孔旧批次整体替换（对齐 1.x 语义）。
 * 事务一：删旧数据 + 插新批次（原子替换，取回 batchId）；
 * 事务二：批次明细（回次统计 + 完整性分段）；
 * 收尾：按当前口径把这一孔的完整程度、围岩类别与判定依据算齐落库。
 * 收尾这步不能省（报告 D-02）：分段页在内存里就能看出类别，库里若是空的，紧接着导出的
 * 成果就会是"界面看着有类别、报表全未分类"这种静默产物错误。
 */
export async function saveImport(
  db: Sql,
  boreholeId: number,
  batch: ImportBatchInput,
  rows: readonly ImportRow[],
  segments: readonly ImportSegment[],
  config: RockSpecificationConfig,
): Promise<number> {
  // 孔深 = 起始深度 + Σ回次进尺（出图深度一律以进尺为准，测量深度仅核对）
  const autoTotalDepth =
    batch.startDepth +
    rows.reduce((a, r) => (r.runNo != null && (r.runLengthM ?? 0) > 0 ? a + (r.runLengthM ?? 0) : a), 0);
  const batchId = await db.transaction([
    { sql: 'DELETE FROM segments WHERE borehole_id = ?1', params: [boreholeId] },
    {
      sql: 'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id = ?1)',
      params: [boreholeId],
    },
    { sql: 'DELETE FROM import_batches WHERE borehole_id = ?1', params: [boreholeId] },
    {
      sql: `INSERT INTO import_batches (borehole_id, file_name, imported_at, start_depth, run_count)
            VALUES (?1, ?2, ?3, ?4, ?5)`,
      params: [boreholeId, batch.fileName, new Date().toISOString(), batch.startDepth, batch.runCount],
    },
    { sql: 'UPDATE boreholes SET total_depth = ?1 WHERE id = ?2', params: [autoTotalDepth, boreholeId] },
  ]);

  const ops: { query: string; values?: unknown[] }[] = [];
  for (const r of rows) {
    if (r.runNo == null || (r.runLengthM ?? 0) <= 0) continue; // 阻断/空行不入库
    ops.push({
      query: `INSERT INTO run_stats (batch_id, run_no, part_index, part_total, depth_start, depth_end,
          run_length_m, run_total_length_m, frag_count, frag_length_cm, pieces,
          total_pieces, joint_count, rqd, avg_spacing_cm, recovery, broken)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
      values: [
        batchId,
        r.runNo,
        r.runPartIndex,
        r.runRowCount,
        r.depthStart,
        r.depthEnd,
        r.runLengthM,
        r.runTotalLengthM,
        r.fragCount,
        r.fragLengthCm,
        JSON.stringify(r.pieces),
        r.totalPieces,
        r.jointCount,
        r.rqd,
        r.avgSpacingCm,
        r.recoveryPct,
        r.broken ? 1 : 0,
      ],
    });
  }
  for (const s of segments) {
    ops.push({
      query: `INSERT INTO segments (borehole_id, batch_id, seq, depth_start, depth_end, thickness_m,
          run_count, total_pieces, spacing_cm, rqd, integrity_level,
          rock_type, structure_type, hardness, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
      values: [
        boreholeId,
        batchId,
        s.no,
        s.depthStart,
        s.depthEnd,
        s.thicknessM,
        s.runCount,
        s.totalPieces,
        s.spacingCm,
        s.rqd,
        s.level,
        s.rockType,
        s.structureType,
        s.hardness,
        new Date().toISOString(),
      ],
    });
  }
  if (ops.length > 0) await runOps(db, ops);
  await regradeHoleSegments(db, [boreholeId], config);
  return batchId;
}

// ---------------------------------------------------------------------------
// 查询 / 编辑
// ---------------------------------------------------------------------------

export async function listBatches(db: Sql, boreholeId: number): Promise<BatchRow[]> {
  return db.select<BatchRow>('SELECT * FROM import_batches WHERE borehole_id = ?1 ORDER BY id DESC', [boreholeId]);
}
export async function listRunStats(db: Sql, boreholeId: number): Promise<RunStatRow[]> {
  return db.select<RunStatRow>(
    `SELECT ${RUN_STAT_COLUMNS} FROM run_stats rs
     JOIN import_batches b ON b.id = rs.batch_id
     WHERE b.borehole_id = ?1
     ORDER BY rs.depth_start, rs.part_index`,
    [boreholeId],
  );
}

/**
 * 回次明细页用到的列（计划 11·S4）。
 * 不写 SELECT rs.* 的原因：标尺是单孔上千行，表以后加列就会把用不上的数据整列拖进前端
 * （序列化 + 反序列化都按行数收费），显式列清单让"取多少"与"用多少"始终一致。
 */
const RUN_STAT_COLUMNS = [
  'rs.id',
  'rs.batch_id',
  'rs.run_no',
  'rs.part_index',
  'rs.part_total',
  'rs.depth_start',
  'rs.depth_end',
  'rs.run_length_m',
  'rs.run_total_length_m',
  'rs.frag_count',
  'rs.frag_length_cm',
  'rs.pieces',
  'rs.total_pieces',
  'rs.joint_count',
  'rs.rqd',
  'rs.avg_spacing_cm',
  'rs.recovery',
  'rs.broken',
].join(', ');

/**
 * 记录段条数（计划 11·S4）：导入流程只显示一个数字，
 * 不该为它把上千行（含 pieces JSON）拉进内存，所以单独一条 COUNT。
 */
export async function countRunStats(db: Sql, boreholeId: number): Promise<number> {
  const rows = await db.select<{ n: number }>(
    `SELECT COUNT(*) AS n FROM run_stats rs
     JOIN import_batches b ON b.id = rs.batch_id
     WHERE b.borehole_id = ?1`,
    [boreholeId],
  );
  return rows[0]?.n ?? 0;
}
