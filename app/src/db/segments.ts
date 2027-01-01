// 分段的读写、拆段/并段/重判级。段的结果类型留在本模块，表行类型在 rows.ts。

import { autoGroundwater, boreholeCaveAngle } from '../engine/boreholeGeometry';
import { classifySegments, type ClassifiableSegment, type SegmentF02 } from '../engine/classify';
import type { RockSpecificationConfig } from '../engine/config';
import { judgeIntegrity } from '../engine/integrity';
import { fieldConsistencyErrors } from '../engine/fieldRules';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../engine/enums';

import type { BoreholeRow, ProjectRow, SegmentClassificationWrite, SegmentRow } from './rows';
import type { RunAggRow, SegmentAgg } from './runAgg';
import { DEPTH_EPS, aggregateRange, appendNote, fragMeanOf, listRunAggs, rqdOf, spacingOf, stampText } from './runAgg';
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
export async function saveSegmentClassifications(
  db: Sql,
  writes: readonly SegmentClassificationWrite[],
): Promise<void> {
  if (writes.length === 0) return;

  // 写入前的一致性断言（P-01）：矛盾组合一律拒写，整批不落库。
  // 为什么必须拦在这里：表 F.0.2 只有一部分规则看坚硬程度，「硬质岩 + 较软岩」这种组合判级引擎
  // 照样能给出一个类别，靠判级本身拦不住；而界面保存与 MCP 的 segment_save_edits 都汇到这一个入口。
  const conflict: string[] = [];
  for (const w of writes) {
    for (const msg of fieldConsistencyErrors(w)) conflict.push(`段 #${w.id}：${msg}`);
  }
  if (conflict.length > 0) throw new Error(`E_FIELD_CONSISTENCY｜${conflict.join('；')}`);

  const now = new Date().toISOString();
  await runOps(
    db,
    writes.map((w) => ({
      query: `UPDATE segments SET integrity_override = ?1, rock_type = ?2, structure_type = ?3,
        hardness = ?4, homogeneity = ?5, groundwater = ?6, cave_angle_lt30 = ?7,
        rock_class = ?8, basis = ?9, updated_at = ?10, f02_profile = ?11
      WHERE id = ?12`,
      values: [
        w.integrityOverride,
        w.rockType,
        w.structureType,
        w.hardness,
        w.homogeneity,
        w.groundwater,
        w.caveAngleLt30 == null ? null : w.caveAngleLt30 ? 1 : 0,
        w.rockClass,
        w.basis,
        now,
        w.f02Profile,
        w.id,
      ],
    })),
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

  const prorated = [...new Set([...a.prorated, ...b.prorated])];
  const spread = prorated.length > 0 ? `；回次 ${prorated.join('、')} 跨拆分点，按比例摊到两段` : '';
  const now = new Date().toISOString();
  const noteFirst = appendNote(seg.adjust_note, `${stampText()} 人工拆分（原段 #${seg.id} @${d}m）${spread}`);
  const noteSecond = `${stampText()} 由段 #${seg.id} 拆分而来 @${d}m${spread}`;

  await runOps(db, [
    // ① 先给新行腾 seq（更深的段整体后移一位）
    {
      query: 'UPDATE segments SET seq = seq + 1, updated_at = ?2 WHERE borehole_id = ?1 AND depth_start > ?3',
      values: [seg.borehole_id, now, d],
    },
    // ② 新行：除深度与聚合量外，其余列（含人工覆盖、F.0.2、类别与依据）整段照抄原段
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
        seg.seq + 1,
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

  await runOps(db, [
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
    // 合并腾出的序号补回来，保持同孔内 seq 连续
    {
      query: 'UPDATE segments SET seq = seq - ?2, updated_at = ?3 WHERE borehole_id = ?1 AND depth_start > ?4',
      values: [kept.borehole_id, drop.length, now, end],
    },
  ]);

  const after = await db.select<SegmentRow>('SELECT * FROM segments WHERE id = ?1', [kept.id]);
  const merged = after[0];
  if (merged == null) throw new Error('合并后没能在库里找回这段，已停止后续操作');
  return merged;
}
export interface RegradeResult {
  /** 扫过的段数 */
  scanned: number;
  /** 实际写回的段数 */
  updated: number;
  /** 因人工覆盖而整段跳过的段数 */
  keptOverride: number;
  /** 完整性等级发生变化的段数 */
  levelChanged: number;
  /** 围岩类别发生变化的段数 */
  classChanged: number;
}

/**
 * 重算前的影响面统计：让用户先看清"会动多少段、多少段因人工覆盖不动"，
 * 而不是点下去之后才知道范围。
 */
export async function countRegradeTargets(
  db: Sql,
  boreholeIds: readonly number[],
): Promise<{ total: number; auto: number; override: number }> {
  if (boreholeIds.length === 0) return { total: 0, auto: 0, override: 0 };
  const marks = boreholeIds.map((_, i) => `?${i + 1}`).join(', ');
  const rows = await db.select<{ total: number; auto: number; override: number }>(
    `SELECT count(*) AS total,
            COALESCE(sum(CASE WHEN integrity_override IS NULL THEN 1 ELSE 0 END), 0) AS auto,
            COALESCE(sum(CASE WHEN integrity_override IS NOT NULL THEN 1 ELSE 0 END), 0) AS override
       FROM segments WHERE borehole_id IN (${marks})`,
    [...boreholeIds],
  );
  const r = rows[0];
  return { total: r?.total ?? 0, auto: r?.auto ?? 0, override: r?.override ?? 0 };
}

/**
 * 一键重算既有分段的自动判级（改了判定表 / 完整性阈值后用，不必重新导入）。
 *
 * 关键：绝不只是改 integrity_level。围岩类别 rock_class 与判定依据 basis 是分段页保存时
 * 按"当时"的完整性算出来的，完整性一变类别必须同步重算，否则分段、三维、DXF、报表
 * 四处数字互相矛盾。分类要用 effectiveF02(段, 钻孔, 项目, 洞轴夹角阈值) 取生效参数
 * （含自动地下水与自动洞轴夹角），所以这里必须同时拿到钻孔行与项目行，不能只传 config。
 *
 * 不参与重算的两类：
 * ① integrity_override 非空的段——那是人判的，一键重算没资格覆盖；
 * ② 段边界、F.0.2 参数、原始回次记录，一个都不动（边界由归并阈值决定，改了仍要重新导入）。
 *
 * 逐孔处理并回报进度：单孔上百段、项目上百孔时，界面必须看得见在算哪个孔。
 */
export async function regradeAutoIntegrity(
  db: Sql,
  boreholeIds: readonly number[],
  config: RockSpecificationConfig,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<RegradeResult> {
  const result: RegradeResult = { scanned: 0, updated: 0, keptOverride: 0, levelChanged: 0, classChanged: 0 };
  if (boreholeIds.length === 0) return result;

  // 钻孔与项目行先批量备好：分类的自动地下水/自动洞轴夹角都要靠它们，缺一个就只能"未定"
  const holes = new Map<number, BoreholeRow>();
  const projects = new Map<number, ProjectRow>();
  for (const id of new Set(boreholeIds)) {
    const hs = await db.select<BoreholeRow>('SELECT * FROM boreholes WHERE id = ?1', [id]);
    const hole = hs[0];
    if (hole == null) continue;
    holes.set(id, hole);
    if (!projects.has(hole.project_id)) {
      const ps = await db.select<ProjectRow>('SELECT * FROM projects WHERE id = ?1', [hole.project_id]);
      if (ps[0] != null) projects.set(hole.project_id, ps[0]);
    }
  }

  const caveThreshold = config.thresholds.caveAxisAngleThreshold;
  const fineFragMeanCm = config.thresholds.fragMeanSizeThresholdCm;
  let done = 0;

  for (const holeId of boreholeIds) {
    const hole = holes.get(holeId) ?? null;
    const project = hole == null ? null : (projects.get(hole.project_id) ?? null);
    const segs = await listSegments(db, holeId);
    const runs = await listRunAggs(db, holeId);

    const classifiable: ClassifiableSegment[] = [];
    const levels = new Map<number, IntegrityLevel>();
    const f02s = new Map<number, SegmentF02>();
    const pending = new Map<number, { row: SegmentRow; level: IntegrityLevel }>();

    for (const row of segs) {
      result.scanned++;
      if (row.integrity_override != null) {
        // 人判过的段：等级、类别、依据一律原样保留
        result.keptOverride++;
        continue;
      }
      const agg = aggregateRange(
        runs.filter((r) => r.batch_id === row.batch_id),
        row.depth_start,
        row.depth_end,
      );
      const spacing = spacingOf(row.thickness_m, row.total_pieces);
      const level = agg.hasBroken
        ? IntegrityLevel.Broken
        : judgeIntegrity(
            spacing,
            config.integrityLevelCriteria,
            fragMeanOf(agg.fragCount, agg.fragLengthCm),
            fineFragMeanCm,
          );
      classifiable.push({ depthStart: row.depth_start, depthEnd: row.depth_end, runs: [{ key: row.id }] });
      levels.set(row.id, level);
      f02s.set(row.id, effectiveF02(row, hole, project, caveThreshold));
      pending.set(row.id, { row, level });
    }

    // 规则表与分段页同源：都取当前生效方案那一套。一键重算若用了另一套规则，
    // 分段、三维、DXF、报表四处的围岩类别就会互相矛盾（计划 4 定下的红线）
    const summary = classifySegments(classifiable, levels, (s) => f02s.get(s.runs[0].key)!, config.f02Rules);
    const now = new Date().toISOString();
    const ops = summary.classifications.flatMap((c) => {
      const e = pending.get(c.segmentKey);
      if (e == null) return [];
      const rockClass = c.result.success ? c.result.rockClass : null;
      // 两边都收成裸 number 再比：库里存的是整数、e.level 是 IntegrityLevel 枚举，
      // 直接比会被 lint 判成"跨枚举比较"，而这里要的正是同一个完整程度等级的数值比较，语义一字未动
      const dbLevel: number = e.row.integrity_level;
      const newLevel: number = e.level;
      if (dbLevel !== newLevel) result.levelChanged++;
      if ((e.row.rock_class ?? null) !== rockClass) result.classChanged++;
      // WHERE 再挡一次 integrity_override：即使上层判断被改错，也不会把人判的结果写掉
      return [
        {
          query: `UPDATE segments SET integrity_level = ?2, rock_class = ?3, basis = ?4, updated_at = ?5,
          f02_profile = ?6
          WHERE id = ?1 AND integrity_override IS NULL`,
          // 溯源记的是"这次重算用的哪套规则"，与分段页保存同源（都取 config.f02Rules.name）
          values: [e.row.id, e.level, rockClass, c.result.basis, now, config.f02Rules.name],
        },
      ];
    });
    await runOps(db, ops);
    result.updated += ops.length;

    done++;
    onProgress?.(done, boreholeIds.length, hole?.number ?? `#${holeId}`);
  }

  return result;
}
