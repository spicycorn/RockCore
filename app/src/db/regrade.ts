// 分段判级的落库入口：保存并重算、一键重算、导出前对账。
// 与 db/segments.ts 的分工：那边只管"段的行怎么读写、边界怎么拆合"，这边只管"按当前口径把
// 完整程度、围岩类别与判定依据算齐并落库"。派生字段只有这一处能写（报告 D-02/D-03 的病根
// 就是谁都能替软件填一个类别）。
import { classifySegments, type ClassifiableSegment, type SegmentF02 } from '../engine/classify';
import type { RockSpecificationConfig } from '../engine/config';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../engine/enums';
import { fieldConsistencyErrors } from '../engine/fieldRules';
import { judgeIntegrity } from '../engine/integrity';
import type { BoreholeRow, ProjectRow, SegmentRow } from './rows';
import { aggregateRange, fragMeanOf, listRunAggs, spacingOf } from './runAgg';
import { effectiveF02, listSegments } from './segments';
import type { Sql } from './sql';
import { runOps } from './sql';

/**
 * 分段编辑的写入项：只有"人（或 AI）填得出来的输入字段"。
 * 围岩类别与判定依据不在这里——那是软件按当前口径算出来的，谁替它填，报表就会自相矛盾
 * （报告 D-03：MCP 单写 integrity_override 之后，成果里"完整程度=完整性差"配着"依据=较完整…"）。
 */
export interface SegmentFieldWrite {
  id: number;
  integrityOverride: IntegrityLevel | null;
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
  homogeneity: RockHomogeneity;
  groundwater: GroundwaterCondition;
  caveAngleLt30: boolean | null;
}

/**
 * 「保存并重算」的唯一入口（报告 D-02/D-03）：界面 Ctrl+S 与 MCP 的 segment_save_edits 都走这里。
 * 写进去的只有输入字段；完整程度、围岩类别与判定依据一律由 regradeHoleSegments 现算落库，
 * 所以库里不可能出现"改了覆盖、类别还是上一轮的"这种半成品状态。
 */
export async function saveSegmentFieldsAndRegrade(
  db: Sql,
  writes: readonly SegmentFieldWrite[],
  config: RockSpecificationConfig,
): Promise<RegradeResult> {
  // 写入前的一致性断言（P-01）：矛盾组合一律拒写，整批不落库。
  // 为什么必须拦在这里：表 F.0.2 只有一部分规则看坚硬程度，「硬质岩 + 较软岩」这种组合判级引擎
  // 照样能给出一个类别，靠判级本身拦不住；而界面保存与 MCP 都汇到这一个入口。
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
        hardness = ?4, homogeneity = ?5, groundwater = ?6, cave_angle_lt30 = ?7, updated_at = ?8
      WHERE id = ?9`,
      values: [
        w.integrityOverride,
        w.rockType,
        w.structureType,
        w.hardness,
        w.homogeneity,
        w.groundwater,
        w.caveAngleLt30 == null ? null : w.caveAngleLt30 ? 1 : 0,
        now,
        w.id,
      ],
    })),
  );

  // 只重算被改到的那些孔：类别与依据必须由同一段代码算，才能保证界面、统计与报表三处同一句话
  const ids = writes.map((w) => w.id);
  const marks = ids.map((_, i) => `?${i + 1}`).join(', ');
  const holes = ids.length
    ? await db.select<{ borehole_id: number }>(`SELECT DISTINCT borehole_id FROM segments WHERE id IN (${marks})`, ids)
    : [];
  return regradeHoleSegments(
    db,
    holes.map((h) => h.borehole_id),
    config,
  );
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
 * 人工覆盖过的段也重算，但**只重算类别与依据**：完整程度等级是人判的，重算没资格改它；
 * 可类别必须跟着人判的那个等级走，否则报表会印出「完整程度=完整性差、类别=按较完整判的 Ⅲ 类」
 * 这种自相矛盾的成果（报告 D-03）。
 * 不参与重算的是：段边界、F.0.2 参数、原始回次记录——一个都不动（边界由归并阈值决定，改了仍要重新导入）。
 *
 * 逐孔处理并回报进度：单孔上百段、项目上百孔时，界面必须看得见在算哪个孔。
 */
export async function regradeHoleSegments(
  db: Sql,
  boreholeIds: readonly number[],
  config: RockSpecificationConfig,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<RegradeResult> {
  const result: RegradeResult = { scanned: 0, updated: 0, keptOverride: 0, levelChanged: 0, classChanged: 0 };
  if (boreholeIds.length === 0) return result;

  const { holes, projects } = await loadHoleContext(db, boreholeIds);
  let done = 0;

  for (const holeId of boreholeIds) {
    const hole = holes.get(holeId) ?? null;
    const project = hole == null ? null : (projects.get(hole.project_id) ?? null);
    const plans = await planHole(db, holeId, hole, project, config);
    const now = new Date().toISOString();
    const ops = plans.map((p) => {
      result.scanned++;
      // 两边都收成裸 number 再比：库里存的是整数、p.level 是 IntegrityLevel 枚举，
      // 直接比会被 lint 判成"跨枚举比较"，而这里要的正是同一个完整程度等级的数值比较
      const dbLevel: number = p.row.integrity_level;
      if (p.level == null) result.keptOverride++;
      else {
        const newLevel: number = p.level;
        if (newLevel !== dbLevel) result.levelChanged++;
      }
      if ((p.row.rock_class ?? null) !== p.rockClass) result.classChanged++;
      return p.level == null
        ? {
            // 人判段：等级那一列一个字节都不动，只把类别与依据按人判的等级重算
            query: `UPDATE segments SET rock_class = ?2, basis = ?3, updated_at = ?4, f02_profile = ?5
            WHERE id = ?1 AND integrity_override IS NOT NULL`,
            values: [p.row.id, p.rockClass, p.basis, now, p.profile],
          }
        : {
            query: `UPDATE segments SET integrity_level = ?2, rock_class = ?3, basis = ?4, updated_at = ?5,
            f02_profile = ?6
            WHERE id = ?1 AND integrity_override IS NULL`,
            values: [p.row.id, p.level, p.rockClass, p.basis, now, p.profile],
          };
    });
    await runOps(db, ops);
    result.updated += ops.length;

    done++;
    onProgress?.(done, boreholeIds.length, hole?.number ?? `#${holeId}`);
  }

  return result;
}

/** 钻孔与项目行：分类的自动地下水 / 自动洞轴夹角都靠它们，缺一个就只能"未定" */
async function loadHoleContext(db: Sql, boreholeIds: readonly number[]): Promise<HoleContext> {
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
  return { holes, projects };
}

interface HoleContext {
  holes: Map<number, BoreholeRow>;
  projects: Map<number, ProjectRow>;
}

/** 一孔里每段「按当前口径该写成什么样」 */
interface SegmentPlan {
  row: SegmentRow;
  /** 自动段该用的完整程度；人判段为 null = 库里那一列不动 */
  level: IntegrityLevel | null;
  rockClass: RockClass | null;
  basis: string;
  /** 本次算账用的方案名（与分段页同源：都取 config.f02Rules.name） */
  profile: string;
}

/**
 * 按当前口径把一孔逐段算一遍。重算落库（regradeHoleSegments）与导出前对账
 * （countStaleClasses）共用这一份算法——两处各算一遍就是第二套口径，迟早分家。
 */
async function planHole(
  db: Sql,
  holeId: number,
  hole: BoreholeRow | null,
  project: ProjectRow | null,
  config: RockSpecificationConfig,
): Promise<SegmentPlan[]> {
  const segs = await listSegments(db, holeId);
  const runs = await listRunAggs(db, holeId);
  const caveThreshold = config.thresholds.caveAxisAngleThreshold;
  const fineFragMeanCm = config.thresholds.fragMeanSizeThresholdCm;

  const classifiable: ClassifiableSegment[] = [];
  const levels = new Map<number, IntegrityLevel>();
  const f02s = new Map<number, SegmentF02>();
  const autoLevel = new Map<number, IntegrityLevel>();

  for (const row of segs) {
    let level: IntegrityLevel;
    if (row.integrity_override != null) {
      level = row.integrity_override;
    } else {
      const agg = aggregateRange(
        runs.filter((r) => r.batch_id === row.batch_id),
        row.depth_start,
        row.depth_end,
      );
      level = agg.hasBroken
        ? IntegrityLevel.Broken
        : judgeIntegrity(
            spacingOf(row.thickness_m, row.total_pieces),
            config.integrityLevelCriteria,
            fragMeanOf(agg.fragCount, agg.fragLengthCm),
            fineFragMeanCm,
          );
      autoLevel.set(row.id, level);
    }
    classifiable.push({ depthStart: row.depth_start, depthEnd: row.depth_end, runs: [{ key: row.id }] });
    levels.set(row.id, level);
    f02s.set(row.id, effectiveF02(row, hole, project, caveThreshold));
  }

  // 规则表与分段页同源：都取当前生效方案那一套。一键重算若用了另一套规则，
  // 分段页、统计页与报表的围岩类别就会互相矛盾（计划 4 定下的红线）
  const summary = classifySegments(classifiable, levels, (s) => f02s.get(s.runs[0].key)!, config.f02Rules);
  const byId = new Map(segs.map((r) => [r.id, r] as const));
  return summary.classifications.flatMap((c) => {
    const row = byId.get(c.segmentKey);
    if (row == null) return [];
    return [
      {
        row,
        level: autoLevel.get(c.segmentKey) ?? null,
        rockClass: c.result.success ? c.result.rockClass : null,
        basis: c.result.basis,
        profile: config.f02Rules.name,
      },
    ];
  });
}

/**
 * 导出前对账（报告 D-02）：库里存的类别 / 依据 / 所用方案与"当前口径算出来的"不一致的段数。
 * 只要有一段不一致就别出成果：那正是"界面看着有类别、报表全未分类"这种静默产物错误。
 */
export async function countStaleClasses(
  db: Sql,
  boreholeIds: readonly number[],
  config: RockSpecificationConfig,
): Promise<number> {
  const { holes, projects } = await loadHoleContext(db, boreholeIds);
  let stale = 0;
  for (const holeId of new Set(boreholeIds)) {
    const hole = holes.get(holeId) ?? null;
    const project = hole == null ? null : (projects.get(hole.project_id) ?? null);
    for (const p of await planHole(db, holeId, hole, project, config)) {
      if (
        (p.row.rock_class ?? null) !== p.rockClass ||
        (p.row.basis ?? '') !== p.basis ||
        (p.row.f02_profile ?? '') !== p.profile
      ) {
        stale++;
      }
    }
  }
  return stale;
}

/**
 * 成果报表的硬闸（报告 D-02）：库里类别与当前口径不一致就拒发成果，并把"怎么修"一并说清。
 * 界面导出与 MCP 的 report_export 都过这一道，两处不许各有各的判断。
 */
export async function assertClassesUpToDate(
  db: Sql,
  boreholeIds: readonly number[],
  config: RockSpecificationConfig,
): Promise<void> {
  const stale = await countStaleClasses(db, boreholeIds, config);
  if (stale > 0) {
    throw new Error(
      `E_STALE_CLASS｜${stale} 段的围岩类别或判定依据与当前判定口径不一致（还没按现在的方案重算）。` +
        '到「分段」页点「重算」之后再导出：否则成果表里的类别与你在分段页看到的对不上。',
    );
  }
}
