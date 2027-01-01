// 分段的行读写与人工拆合。"按当前口径把类别算齐落库"那一簇在 db/regrade.ts，
// 段的结果类型留在本模块，表行类型在 rows.ts。

import { autoGroundwater, boreholeCaveAngle } from '../engine/boreholeGeometry';
import { GroundwaterCondition, RockHardnessLevel, RockHomogeneity, RockStructureType, RockType } from '../engine/enums';

import type { BoreholeRow, ProjectRow, SegmentRow } from './rows';
import type { RunAggRow, SegmentAgg } from './runAgg';
import { DEPTH_EPS, aggregateRange, appendNote, listRunAggs, rqdOf, spacingOf, stampText } from './runAgg';
import type { Sql } from './sql';
import { runOps } from './sql';
import { round } from '../engine/parse';

/** 段的 F.0.2 参数（编辑器/分类共用） */
export function segmentF02(row: SegmentRow) {
  return {
    rockType: row.rock_type as RockType,
    structureType: row.structure_type as RockStructureType,
    hardnessLevel: row.hardness as RockHardnessLevel,
    homogeneity: row.homogeneity as RockHomogeneity,
    groundwater: row.groundwater as GroundwaterCondition,
    caveAxisAngleLessThan30: row.cave_angle_lt30 == null ? null : row.cave_angle_lt30 === 1,
  };
}

/**
 * 生效 F.0.2 参数：库存覆盖值优先；
 * 地下水（0=自动）按 水位埋深+倾角+段底深度 判定，洞轴夹角（null=自动）按
 * 孔方位角+倾角+项目洞轴线方位角 计算。数据不足时保持未定，绝不伪造。
 */
export function effectiveF02(
  row: SegmentRow,
  borehole: BoreholeRow | null,
  project: ProjectRow | null,
  caveAngleThreshold = 30,
) {
  const base = segmentF02(row);
  let groundwater = base.groundwater;
  if (groundwater === GroundwaterCondition.NotSet) {
    const auto = autoGroundwater(
      row.depth_end,
      borehole?.inclination_angle ?? null,
      borehole?.groundwater_depth ?? null,
    );
    groundwater =
      auto == null ? GroundwaterCondition.NotSet : auto ? GroundwaterCondition.Wet : GroundwaterCondition.Dry;
  }
  const caveAxisAngleLessThan30 =
    base.caveAxisAngleLessThan30 ??
    (() => {
      const angle = boreholeCaveAngle(
        borehole?.azimuth ?? null,
        borehole?.inclination_angle ?? null,
        project?.cave_axis_azimuth ?? null,
      );
      return angle == null ? null : angle < caveAngleThreshold;
    })();
  return { ...base, groundwater, caveAxisAngleLessThan30 };
}
export async function listSegments(db: Sql, boreholeId: number): Promise<SegmentRow[]> {
  return db.select<SegmentRow>('SELECT * FROM segments WHERE borehole_id = ?1 ORDER BY depth_start', [boreholeId]);
}

/**
 * 项目范围内一次取回全部分段（成果报表用）。
 *
 * 必须是**一条 join 查询**：项目里几十上百个孔，逐孔 listSegments 就是几十上百次往返，
 * 报表这种"一次要全量"的场景最不该自己造 N+1。
 */
export async function listProjectSegments(db: Sql, projectId: number): Promise<SegmentRow[]> {
  return db.select<SegmentRow>(
    `SELECT s.* FROM segments s
       JOIN boreholes b ON b.id = s.borehole_id
      WHERE b.project_id = ?1
      ORDER BY s.borehole_id, s.depth_start`,
    [projectId],
  );
}

export interface SegmentSplitResult {
  /** 拆分点之前那半（沿用原 id） */
  first: SegmentRow;
  /** 拆分点之后那半（新行） */
  second: SegmentRow;
  /** 跨拆分点被按比例摊派的回次 */
  prorated: string[];
}

/**
 * 人工拆段：在 splitDepth 处把一段切成两段。
 * 只重写 segments；两段的厚/n/S/RQD 全部从 run_stats 现算，总量守恒
 * （n 按"前半 + 后半 = 原段"强制闭合，避免比例取整把 1 个段数弄丢）。
 * 两半都沿用原段的人工覆盖等级与 F.0.2 参数——这是"沿用现状"，不是替用户改判。
 * 失败一律抛错且不落库（所有写语句在同一事务里）。
 */
async function loadSegment(db: Sql, id: number): Promise<SegmentRow> {
  const rows = await db.select<SegmentRow>('SELECT * FROM segments WHERE id = ?1', [id]);
  const seg = rows[0];
  if (seg == null) throw new Error('这段已经不存在了（可能刚被删除），请刷新后重试');
  return seg;
}

/** 拆分深度合法性：不合法就给出能直接显示给用户的话，合法返回 null */
function splitDepthError(seg: SegmentRow, d: number): string | null {
  if (!Number.isFinite(d) || d <= seg.depth_start + DEPTH_EPS || d >= seg.depth_end - DEPTH_EPS) {
    return `拆分深度必须在 ${seg.depth_start}–${seg.depth_end} m 之间，并且两端各留出厚度`;
  }
  if (seg.depth_end - seg.depth_start < 0.02) {
    return '这段总厚不足 2cm，拆开后任一段都会薄到没有意义';
  }
  return null;
}

/**
 * 同孔段号统一重排（报告 D-01：拆分再合并后 seq 成了 1,3,3,4…）。
 * 不用"局部 ±1 搬"的写法——那种写法一漏边界就重号缺号（合并后下一段的 depth_start 恰好等于合并
 * 终点，被 `depth_start > end` 挡在递减之外）。这里只认一件事：按深度顺序重发 1..n。
 * 两段式（先负数暂存、再翻正）是因为 (borehole_id, seq) 上有唯一索引：直接写目标值会在中途撞上
 * 还没挪走的邻居。段号只是显示序号、不参与计算，所以不动 updated_at。
 * db/schema.ts 的 SEGMENTS_SEQ_GUARD_SQL 是这句话的纯 SQL 版，只给"迁移时没有查询能力"的旧库用。
 */
function resequenceOps(plan: readonly { id: number; seq: number; want: number }[]): {
  staged: { query: string; values: unknown[] }[];
  assigned: { query: string; values: unknown[] }[];
} {
  const set = 'UPDATE segments SET seq = ?2 WHERE id = ?1';
  const changed = plan.filter((p) => p.seq !== p.want);
  return {
    staged: changed.map((p) => ({ query: set, values: [p.id, -p.want] })),
    assigned: changed.map((p) => ({ query: set, values: [p.id, p.want] })),
  };
}

/**
 * 拆分/预览共用的聚合计算。总量守恒：后半的 n 由差值闭合
 * （比例取整最坏差 1，宁可守恒，也不要凭空多出一个段数）。
 */
function computeSplitAgg(seg: SegmentRow, runs: readonly RunAggRow[], d: number): { a: SegmentAgg; b: SegmentAgg } {
  const mine = runs.filter((r) => r.batch_id === seg.batch_id);
  const a = aggregateRange(mine, seg.depth_start, d);
  const b = aggregateRange(mine, d, seg.depth_end);
  b.totalPieces = Math.max(0, seg.total_pieces - a.totalPieces);
  return { a, b };
}

/** 拆分后一段的指标（界面预览与回执都读它） */
export interface SplitSide {
  depthStart: number;
  depthEnd: number;
  thicknessM: number;
  runCount: number;
  totalPieces: number;
  spacingCm: number;
  rqd: number;
}
export interface SplitPreview {
  /** 不合法原因；null = 可以拆 */
  error: string | null;
  first: SplitSide | null;
  second: SplitSide | null;
  /** 跨拆分点被按比例摊派的回次 */
  prorated: string[];
}
function sideOf(depthStart: number, depthEnd: number, agg: SegmentAgg): SplitSide {
  return {
    depthStart: round(depthStart, 3),
    depthEnd: round(depthEnd, 3),
    thicknessM: agg.thicknessM,
    runCount: agg.runCount,
    totalPieces: agg.totalPieces,
    spacingCm: spacingOf(agg.thicknessM, agg.totalPieces),
    rqd: rqdOf(agg.thicknessM, agg.totalLengthCm),
  };
}

/** 只读预览：界面据此显示"拆完这两段各自多厚、n 多少、间距与 RQD 是多少"，不落库 */
export async function previewSplit(db: Sql, id: number, splitDepth: number): Promise<SplitPreview> {
  const seg = await loadSegment(db, id);
  const d = Math.round(splitDepth * 1000) / 1000;
  const error = splitDepthError(seg, d);
  if (error != null) return { error, first: null, second: null, prorated: [] };
  const runs = await listRunAggs(db, seg.borehole_id);
  const { a, b } = computeSplitAgg(seg, runs, d);
  return {
    error: null,
    first: sideOf(seg.depth_start, d, a),
    second: sideOf(d, seg.depth_end, b),
    prorated: [...new Set([...a.prorated, ...b.prorated])],
  };
}
export async function splitSegment(db: Sql, id: number, splitDepth: number): Promise<SegmentSplitResult> {
  const seg = await loadSegment(db, id);
  const d = Math.round(splitDepth * 1000) / 1000;
  const error = splitDepthError(seg, d);
  if (error != null) throw new Error(error);

  const runs = await listRunAggs(db, seg.borehole_id);
  const { a, b } = computeSplitAgg(seg, runs, d);

  // 新段的最终段号：把"现有段 + 新段"按深度排一遍就知道它该占第几号。拆分点落在本段内部，
  // 不会有别的段也从同一个深度开始，所以位次是确定的。
  const rows = await listSegments(db, seg.borehole_id);
  const order = [
    ...rows.map((r) => ({ depthStart: r.depth_start, row: r as SegmentRow | null })),
    { depthStart: d, row: null },
  ]
    .sort((x, y) => x.depthStart - y.depthStart || (x.row?.id ?? 0) - (y.row?.id ?? 0))
    .map((x, i) => ({ ...x, want: i + 1 }));
  const newSeq = order.find((x) => x.row == null)!.want;
  const reseq = resequenceOps(
    order
      .filter((x): x is { depthStart: number; row: SegmentRow; want: number } => x.row != null)
      .map((x) => ({
        id: x.row.id,
        seq: x.row.seq,
        want: x.want,
      })),
  );

  const prorated = [...new Set([...a.prorated, ...b.prorated])];
  const spread = prorated.length > 0 ? `；回次 ${prorated.join('、')} 跨拆分点，按比例摊到两段` : '';
  const now = new Date().toISOString();
  const noteFirst = appendNote(seg.adjust_note, `${stampText()} 人工拆分（原段 #${seg.id} @${d}m）${spread}`);
  const noteSecond = `${stampText()} 由段 #${seg.id} 拆分而来 @${d}m${spread}`;

  await runOps(db, [
    // ① 要挪位的段先进负数暂存区，把目标段号腾出来
    ...reseq.staged,
    // ② 新行：段号就是它按深度该占的那一号；除深度与聚合量外，其余列（含人工覆盖、F.0.2、
    //    类别与依据）整段照抄原段
    {
      query: `INSERT INTO segments (borehole_id, batch_id, seq, depth_start, depth_end, thickness_m, run_count,
          total_pieces, spacing_cm, rqd, integrity_level, integrity_override, rock_type, structure_type,
          hardness, homogeneity, groundwater, cave_angle_lt30, rock_class, basis, f02_profile, adjust_note, updated_at)
        SELECT borehole_id, batch_id, ?2, ?3, depth_end, ?4, ?5, ?6, ?7, ?8, integrity_level, integrity_override,
          rock_type, structure_type, hardness, homogeneity, groundwater, cave_angle_lt30, rock_class, basis,
          f02_profile, ?9, ?10
          FROM segments WHERE id = ?1`,
      values: [
        id,
        newSeq,
        d,
        b.thicknessM,
        b.runCount,
        b.totalPieces,
        spacingOf(b.thicknessM, b.totalPieces),
        rqdOf(b.thicknessM, b.totalLengthCm),
        noteSecond,
        now,
      ],
    },
    // ③ 前半段收回深度并更新聚合量
    {
      query: `UPDATE segments SET depth_end = ?2, thickness_m = ?3, run_count = ?4, total_pieces = ?5,
          spacing_cm = ?6, rqd = ?7, adjust_note = ?8, updated_at = ?9 WHERE id = ?1`,
      values: [
        id,
        d,
        a.thicknessM,
        a.runCount,
        a.totalPieces,
        spacingOf(a.thicknessM, a.totalPieces),
        rqdOf(a.thicknessM, a.totalLengthCm),
        noteFirst,
        now,
      ],
    },
    // ④ 暂存区翻正：整孔段号重新变成 1..n 且与深度同序
    ...reseq.assigned,
  ]);

  const after = await listSegments(db, seg.borehole_id);
  const first = after.find((s) => s.id === id);
  const second = after.find((s) => s.id !== id && Math.abs(s.depth_start - d) <= DEPTH_EPS);
  if (first == null || second == null) throw new Error('拆分后没能在库里找回这两段，已停止后续操作');
  return { first, second, prorated };
}

/**
 * 人工合并：把若干段并成一段（保留最小 id 那行，其余删除）。
 * 只允许深度首尾相接的段——中间有空洞就拒绝，因为空洞代表"这段没钻到/没记录"，
 * 把它两边硬拼起来会得到一段根本不存在的连续岩体。
 * 两段的完整性人工覆盖不一致时也拒绝：合并不能替用户决定沿用哪个人工判定。
 */
export async function mergeSegments(db: Sql, ids: readonly number[]): Promise<SegmentRow> {
  const unique = [...new Set(ids)];
  if (unique.length < 2) throw new Error('合并至少要选两段');
  const marks = unique.map((_, i) => `?${i + 1}`).join(', ');
  const rows = await db.select<SegmentRow>(
    `SELECT * FROM segments WHERE id IN (${marks}) ORDER BY depth_start, seq`,
    unique,
  );
  if (rows.length !== unique.length) throw new Error('有段落已经不存在（可能刚被删除），请刷新后重试');
  if (new Set(rows.map((r) => r.batch_id)).size > 1) {
    throw new Error('不同导入批次的段不能合并：两段的原始数据来源不同，硬并会把两批口径混在一段里');
  }
  for (let i = 1; i < rows.length; i++) {
    if (Math.abs(rows[i].depth_start - rows[i - 1].depth_end) > DEPTH_EPS) {
      throw new Error(`${rows[i - 1].depth_end} m 与 ${rows[i].depth_start} m 之间有空洞，这两段不相邻，不能合并`);
    }
  }
  if (new Set(rows.map((r) => r.integrity_override ?? 'auto')).size > 1) {
    throw new Error('这些段的人工覆盖等级不一致：先把它们改成一致、或都恢复自动判级，再合并');
  }

  const kept = rows[0];
  const drop = rows.slice(1);
  const end = rows[rows.length - 1].depth_end;
  const thickness = round(
    rows.reduce((s, r) => s + r.thickness_m, 0),
    4,
  );
  // 聚合值从回次原始现算（与拆分共用 aggregateRange），不对旧段字段求和——
  // 拆过的两段共享跨拆分点的回次，直接求和会把同一个回次数两遍，所以按回次去重
  const runs = await listRunAggs(db, kept.borehole_id);
  const agg = aggregateRange(
    runs.filter((r) => r.batch_id === kept.batch_id),
    kept.depth_start,
    end,
  );
  const pieces = agg.totalPieces;
  const runCount = agg.runCount;
  const lengthCm = agg.totalLengthCm;
  const note = appendNote(kept.adjust_note, `${stampText()} 人工合并段 ${rows.map((r) => `#${r.id}`).join('、')}`);
  const now = new Date().toISOString();

  // 合并后整孔段号按深度重排（旧写法是"更深的段整体 -1"，下一段的 depth_start 恰好等于合并终点，
  // 被条件挡在门外 → 1,3,3,4 这种重号缺号就是这么来的）
  const holeRows = await listSegments(db, kept.borehole_id);
  const dropped = new Set(drop.map((r) => r.id));
  const survivors = holeRows.filter((r) => !dropped.has(r.id));
  const reseq = resequenceOps(survivors.map((r, i) => ({ id: r.id, seq: r.seq, want: i + 1 })));

  await runOps(db, [
    // 要挪位的段先进负数暂存区（唯一索引下不能直接写目标值）
    ...reseq.staged,
    {
      query: `UPDATE segments SET depth_end = ?2, thickness_m = ?3, run_count = ?4, total_pieces = ?5,
          spacing_cm = ?6, rqd = ?7, adjust_note = ?8, updated_at = ?9 WHERE id = ?1`,
      values: [
        kept.id,
        end,
        thickness,
        runCount,
        pieces,
        spacingOf(thickness, pieces),
        rqdOf(thickness, lengthCm),
        note,
        now,
      ],
    },
    ...drop.map((r) => ({ query: 'DELETE FROM segments WHERE id = ?1', values: [r.id] })),
    // 合并腾出的段号由整孔重排补齐：按深度顺序 1..n，不留重号也不跳号
    ...reseq.assigned,
  ]);

  const after = await db.select<SegmentRow>('SELECT * FROM segments WHERE id = ?1', [kept.id]);
  const merged = after[0];
  if (merged == null) throw new Error('合并后没能在库里找回这段，已停止后续操作');
  return merged;
}
