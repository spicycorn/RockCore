// 回次聚合与派生量（平均间距、RQD、碎屑块径）：拆分与归并算的聚合值都出自这里。

import type { Sql } from './sql';
import { round } from '../engine/parse';

// ---------------------------------------------------------------------------
// 分段的人工拆合与一键重算（计划 4）
//
// 三条规矩写死在这里，不靠调用方自觉：
// ① 只动 segments，绝不写 run_stats / import_batches —— 回次是原始钻探记录，
//    人工能调整的只有"岩体段怎么划"这一层解释；
// ② 段的全部聚合量（厚 / n / S / RQD / 碎屑）一律从 run_stats 只读还原；
//    拆分点落在某个回次内部时按比例摊派，并把这件事写进 adjust_note 讲给用户，
//    绝不静默编数；
// ③ 溯源只进专用列 adjust_note，绝不进 basis ——
//    分段页 Ctrl+S 会把分类依据整段写进 basis，混进去第二天就被冲掉了。
// ---------------------------------------------------------------------------

/** 深度连续性容差（m），与归并器 engine/segments.ts 的 DEPTH_EPSILON 同值同语义 */
export const DEPTH_EPS = 0.0015;

/** 从 run_stats 读来的段聚合输入（刻意不带 pieces JSON：单孔上千行时它最占传输体积） */
export interface RunAggRow {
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

/** 某个深度区间的段聚合量 */
export interface SegmentAgg {
  thicknessM: number;
  totalPieces: number;
  runCount: number;
  /** ≥10cm 岩心累计长度（cm）：RQD 的分子 */
  totalLengthCm: number;
  fragCount: number;
  fragLengthCm: number;
  hasBroken: boolean;
  /** 被按比例摊派（而非整段归属）的回次名，界面必须原样复述给用户 */
  prorated: string[];
}

/**
 * 把 [start,end] 区间内的回次聚合成段指标，口径与导入期归并器 RockMassSegment 一致：
 * 厚 = Σ进尺；n = Σ段数；S = round(厚×100÷n, 2)；RQD 分子 = Σ(回次 RQD × 回次进尺)；
 * 碎屑 = Σ碎屑长 ÷ Σ碎屑块数，**破碎段一律按 0 计**（与 rebuildSegments 同式）。
 * 回次被区间切断时按比例摊派并记名，这样两段加起来仍是原来的总量。
 */
export function aggregateRange(runs: readonly RunAggRow[], start: number, end: number): SegmentAgg {
  let thickness = 0;
  let pieces = 0;
  let lengthCm = 0;
  let fragCount = 0;
  let fragLength = 0;
  let runCount = 0;
  let hasBroken = false;
  const prorated: string[] = [];

  for (const r of runs) {
    const overlap = Math.min(r.depth_end, end) - Math.max(r.depth_start, start);
    if (overlap <= DEPTH_EPS) continue;
    const runLen = r.depth_end - r.depth_start;
    const full = runLen > 0 && Math.abs(overlap - runLen) <= DEPTH_EPS;
    const f = runLen > 0 ? overlap / runLen : 0;
    const broken = r.broken === 1;

    thickness += overlap;
    pieces += full ? r.total_pieces : Math.round(r.total_pieces * f);
    // RQD 分子由回次 RQD 反推（库里没有裸的 ≥10cm 累计长度列）；破碎段贡献 0
    const runLengthCm = (r.rqd / 100) * runLen * 100;
    lengthCm += broken ? 0 : full ? runLengthCm : runLengthCm * f;
    if (!broken) {
      fragCount += full ? (r.frag_count ?? 0) : Math.round((r.frag_count ?? 0) * f);
      fragLength += full ? (r.frag_length_cm ?? 0) : (r.frag_length_cm ?? 0) * f;
    }
    if (broken) hasBroken = true;
    runCount += 1;
    if (!full) prorated.push(`${r.run_no}${r.part_total > 1 ? `#${r.part_index}` : ''}`);
  }

  return {
    thicknessM: round(thickness, 4),
    totalPieces: pieces,
    runCount,
    totalLengthCm: round(lengthCm, 2),
    fragCount,
    fragLengthCm: round(fragLength, 2),
    hasBroken,
    prorated,
  };
}

/** 平均间距（cm），口径同 RockMassSegment.spacingCm */
export function spacingOf(thicknessM: number, totalPieces: number): number {
  return totalPieces > 0 ? round((thicknessM * 100) / totalPieces, 2) : 0;
}

/** 段 RQD（%），口径同 RockMassSegment.rqd */
export function rqdOf(thicknessM: number, totalLengthCm: number): number {
  return thicknessM > 0 ? round((totalLengthCm / (thicknessM * 100)) * 100, 2) : 0;
}

/** 碎屑平均块径（cm）；无碎屑 → NaN（≤10cm 档按 2~3 组，与导入期一致） */
export function fragMeanOf(fragCount: number, fragLengthCm: number): number {
  return fragCount > 0 ? round(fragLengthCm / fragCount, 2) : Number.NaN;
}

/** 读某孔全部回次的聚合输入（不含 pieces JSON） */
export async function listRunAggs(db: Sql, boreholeId: number): Promise<RunAggRow[]> {
  return db.select<RunAggRow>(
    `SELECT rs.batch_id, rs.run_no, rs.part_index, rs.part_total, rs.depth_start, rs.depth_end,
            rs.total_pieces, rs.rqd, rs.broken, rs.frag_count, rs.frag_length_cm
       FROM run_stats rs JOIN import_batches b ON b.id = rs.batch_id
      WHERE b.borehole_id = ?1
      ORDER BY rs.depth_start, rs.part_index`,
    [boreholeId],
  );
}

/** 溯源文本追加（保留既有链，最多留 3 段历史，避免反复拆合把字段撑爆） */
export function appendNote(base: string | null, extra: string): string {
  const parts = (base ?? '').split(' | ').filter((p) => p.trim() !== '');
  parts.push(extra);
  return parts.slice(-3).join(' | ');
}
export function stampText(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}
