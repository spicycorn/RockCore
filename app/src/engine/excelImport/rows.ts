// 记录段与岩体段生成：一个回次的格子 → 记录段（破碎格独立成段）→ 岩体段归并（口径见 engine/segments.ts）。

import {
  IntegrityLevel,
  RockHardnessLevel,
  RockStructureType,
  RockType,
  parseHardnessLabel,
  parseRockTypeLabel,
  parseStructureLabel,
} from '../enums';
import { f02NoRowHint, hardnessMismatch, structureMismatch } from '../fieldRules';
import { judgeIntegrity } from '../integrity';
import { buildOnePerRun, buildRockSegments, type RockMassRunInput } from '../segments';
import type { RockSpecificationConfig } from '../config';

import { fmtMax, parseBrokenText, rqdNumeratorCm } from './cells';
import { CLOSURE_TOL_CM, FIRST_PIECE_COL, RQD_MIN_PIECE_CM, SHEET_MAIN } from './layout';
import type { ImportPreview, ImportRow, ImportSegment } from './types';

// ---------------------------------------------------------------------------
// 内部结构
// ---------------------------------------------------------------------------

/** 「岩心记录」的一行（一个回次） */
export interface RunEntry {
  row: number;
  runNo: number | null;
  runLengthM: number | null;
  /** 非空的岩心段格（按列序 = 由浅到深） */
  cells: Array<{ col: number; num: number | null; text: string }>;
  /** 选填三列的原始文本（解析与报错在 emitRun 逐回次做） */
  rockText: string;
  structText: string;
  hardText: string;
}

/** 回次自动拆出的一个记录段：正常段（pieces）或破碎段（broken）。 */
interface SubSeg {
  pieces: number[];
  /** true = 破碎段：直接判破碎，不参与 n/S/RQD */
  broken: boolean;
  /** 本段 <10cm 短段格数；无短段 = null */
  fragCount: number | null;
  /** 本段 <10cm 短段累计长度（cm）；无短段 = null */
  fragLengthCm: number | null;
  thicknessCm: number;
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
}
export function newImportRow(rowNumber: number): ImportRow {
  const row: ImportRow = {
    rowNumber,
    runNo: null,
    runLengthM: null,
    runTotalLengthM: null,
    fragCount: null,
    fragLengthCm: null,
    broken: false,
    pieces: [],
    runRowCount: 1,
    runPartIndex: 1,
    pieceCount: 0,
    totalLengthCm: 0,
    rqd: null,
    recoveryPct: null,
    depthStart: 0,
    depthEnd: 0,
    totalPieces: 0,
    jointCount: 0,
    avgSpacingCm: 0,
    level: IntegrityLevel.Unknown,
    status: 'ok',
    messages: [],
    segmentNo: 0,
    rockType: RockType.NotSet,
    structureType: RockStructureType.NotSet,
    hardness: RockHardnessLevel.NotSet,
  };
  // pieceCount / totalLengthCm 由 pieces 派生（对齐 C# 只读属性）
  Object.defineProperty(row, 'pieceCount', { get: () => row.pieces.length, enumerable: true });
  Object.defineProperty(row, 'totalLengthCm', {
    get: () => Math.round(row.pieces.reduce((s, p) => s + p, 0) * 100) / 100,
    enumerable: true,
  });
  return row;
}

// ---------------------------------------------------------------------------
// 回次解析：校验 → 拆记录段 → 重算指标
// ---------------------------------------------------------------------------

export function emitRun(
  preview: ImportPreview,
  run: RunEntry,
  config: RockSpecificationConfig,
  depthCursor: number,
): void {
  const errors: string[] = [];
  const warns: string[] = [];
  const runLabel = `回次 ${run.runNo ?? `?(第${run.row}行)`}`;

  if (run.runNo == null) errors.push(`「${SHEET_MAIN}」第 ${run.row} 行缺少回次号`);
  if (run.runLengthM == null) errors.push(`${runLabel} 缺少进尺（B 列）`);
  else if (run.runLengthM <= 0) errors.push(`${runLabel} 进尺必须大于 0`);

  // ===== 选填三列（回次级）：只认模板下拉的中文标签，认不出即阻断（宁停不错）=====
  const rockType = parseRockTypeLabel(run.rockText);
  const structureType = parseStructureLabel(run.structText);
  const hardness = parseHardnessLabel(run.hardText);
  if (run.rockText.length > 0 && rockType == null) {
    errors.push(`${runLabel}：岩质「${run.rockText}」无法识别（下拉选：硬质岩/软质岩）`);
  }
  if (run.structText.length > 0 && structureType == null) {
    errors.push(`${runLabel}：岩体结构类型「${run.structText}」无法识别（选岩质后从下拉选择）`);
  }
  if (run.hardText.length > 0 && hardness == null) {
    errors.push(`${runLabel}：坚硬程度「${run.hardText}」无法识别（下拉选：坚硬岩/中硬岩/较软岩/软岩）`);
  }
  // 岩质↔结构、岩质↔坚硬程度这两条专业一致性都在 engine/fieldRules.ts 一处定义，
  // 这里只负责把点名结果落到具体回次上（措辞与导入前一字不变，改了会被既有用例抓到）。
  for (const msg of [
    structureMismatch(rockType ?? RockType.NotSet, structureType ?? RockStructureType.NotSet),
    hardnessMismatch(rockType ?? RockType.NotSet, hardness ?? RockHardnessLevel.NotSet),
  ]) {
    if (msg) errors.push(`${runLabel}：${msg}`);
  }
  const params = {
    rockType: rockType ?? RockType.NotSet,
    structureType: structureType ?? RockStructureType.NotSet,
    hardness: hardness ?? RockHardnessLevel.NotSet,
  };

  // ===== 逐格解析岩心段：纯数字 = 正常段（不限长短）；「长度，破碎」= 破碎段 =====
  const intervals: Array<{
    isPiece: boolean;
    lengthCm: number;
    label: string;
    rockType: RockType;
    structureType: RockStructureType;
    hardness: RockHardnessLevel;
  }> = [];
  let sumAll = 0; // Σ全部段长（含破碎），闭合校验与取芯率的分子
  let pieceCount = 0; // 正常段格数 n（破碎段不计）
  let brokenCount = 0;
  let prevCol = FIRST_PIECE_COL - 1;
  for (const cell of run.cells) {
    const label = `${runLabel} 岩心段${cell.col - FIRST_PIECE_COL + 1}`;
    if (cell.col > prevCol + 1) {
      warns.push(`${runLabel}：岩心段${prevCol + 1 - FIRST_PIECE_COL + 1} 为空但后面还有段，其后各段按顺序连续处理`);
    }
    prevCol = cell.col;

    if (cell.num != null) {
      // 正常段（纯数字，v13 起 <10cm 的短段也直接填数字）
      if (cell.num <= 0) {
        errors.push(`${label}：段长必须大于 0`);
        continue;
      }
      const lenCm = Math.round(cell.num * 100 * 100) / 100;
      intervals.push({ isPiece: true, lengthCm: lenCm, label, ...params });
      sumAll += lenCm;
      pieceCount++;
      continue;
    }

    // 文本格：只认「长度，破碎」
    const parsed = parseBrokenText(cell.text);
    if (parsed.kind === 'broken') {
      intervals.push({ isPiece: false, lengthCm: parsed.lengthCm, label, ...params });
      sumAll += parsed.lengthCm;
      brokenCount++;
      continue;
    }
    if (parsed.kind === 'oldFrag') {
      errors.push(
        `${label}：「${cell.text}」是旧版碎屑写法——v13 起逐段记录长度（短于10厘米也直接填数字）；压碎到无法逐块记录的破碎段填「长度，破碎」（如 1.8，破碎）`,
      );
      continue;
    }
    errors.push(`${label}：无法识别「${cell.text}」——正常段填长度（米，如 0.35），破碎段填 长度，破碎（如 1.8，破碎）`);
  }

  const runLenPositive = run.runLengthM != null && run.runLengthM > 0;
  if (runLenPositive && pieceCount === 0 && brokenCount === 0 && errors.length === 0) {
    errors.push(`${runLabel} 没有任何岩心记录（G 列起全空），无法判级`);
  }

  // ===== 深度闭合校验：多记阻断；少记为正常取芯损耗（取芯率），不警告 =====
  const targetCm = runLenPositive ? (run.runLengthM as number) * 100 : 0;
  const diff = sumAll - targetCm;
  if (runLenPositive && errors.length === 0 && run.cells.length > 0 && diff > CLOSURE_TOL_CM) {
    errors.push(`段长合计 ${fmtMax(sumAll, 1)}cm 超过进尺 ${fmtMax(targetCm, 1)}cm（多记 ${fmtMax(diff, 1)}cm）`);
  }
  // 取芯率（%）：现场记录长度 < 进尺属正常（取芯损耗），只记录不警告
  const recoveryPct =
    runLenPositive && run.cells.length > 0 && sumAll > 0
      ? Math.min(100, Math.round((sumAll / targetCm) * 100 * 100) / 100)
      : null;

  // ===== 拆记录段：连续正常段并成一段；每个破碎段独立 =====
  // v13 选填参数是回次级，回次内不存在并段冲突；跨回次冲突由 rebuildSegments 取先填值。
  const subs: SubSeg[] = [];
  let cur: number[] = [];
  const flushPieces = (): void => {
    if (cur.length === 0) return;
    const frags = cur.filter((p) => p < RQD_MIN_PIECE_CM);
    subs.push({
      pieces: cur,
      broken: false,
      fragCount: frags.length > 0 ? frags.length : null,
      fragLengthCm: frags.length > 0 ? Math.round(frags.reduce((s, p) => s + p, 0) * 100) / 100 : null,
      thicknessCm: Math.round(cur.reduce((s, p) => s + p, 0) * 100) / 100,
      ...params,
    });
    cur = [];
  };
  for (const iv of intervals) {
    if (iv.isPiece) {
      cur.push(iv.lengthCm);
      continue;
    }
    flushPieces();
    subs.push({ pieces: [], broken: true, fragCount: null, fragLengthCm: null, thicknessCm: iv.lengthCm, ...params });
  }
  flushPieces();
  if (subs.length === 0) {
    subs.push({
      pieces: [],
      broken: false,
      fragCount: null,
      fragLengthCm: null,
      thicknessCm: targetCm,
      rockType: RockType.NotSet,
      structureType: RockStructureType.NotSet,
      hardness: RockHardnessLevel.NotSet,
    });
  }
  if (runLenPositive && subs.length > 0) {
    // 深度链严格等于进尺：差额计入回次底部
    subs[subs.length - 1].thicknessCm += targetCm - subs.reduce((s, x) => s + x.thicknessCm, 0);
  }

  let d = depthCursor;
  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    const row = newImportRow(run.row);
    row.runNo = run.runNo;
    row.runLengthM = Math.round((sub.thicknessCm / 100) * 10000) / 10000;
    row.runTotalLengthM = run.runLengthM;
    row.fragCount = sub.fragCount;
    row.fragLengthCm = sub.fragLengthCm;
    row.broken = sub.broken;
    row.runRowCount = subs.length;
    row.runPartIndex = i + 1;
    row.pieces.push(...sub.pieces);
    row.rockType = sub.rockType;
    row.structureType = sub.structureType;
    row.hardness = sub.hardness;

    const sn = row.pieces.length; // n = 正常段格数（破碎段不计）
    row.totalPieces = sn;
    row.jointCount = Math.max(0, sn - 1);
    const thkCm = sub.thicknessCm;
    // 小数位与判定口径一致：RQD、平均间距均保留 2 位
    row.rqd = thkCm > 0 ? Math.round((rqdNumeratorCm(row.pieces) / thkCm) * 100 * 100) / 100 : 0;
    row.recoveryPct = recoveryPct;
    row.avgSpacingCm = sn > 0 && thkCm > 0 ? Math.round((thkCm / sn) * 100) / 100 : 0;
    row.depthStart = Math.round(d * 1000) / 1000;
    row.depthEnd = Math.round((d + (row.runLengthM as number)) * 1000) / 1000;
    d += row.runLengthM as number;

    if (sub.broken) {
      // 破碎段：不经判级，按 F.0.4 破碎行（无序结构）直接取「破碎」
      row.level = IntegrityLevel.Broken;
    } else {
      // 碎屑平均块径（cm）：本段 <10cm 短段的平均值；无短段 → NaN
      const fragMean =
        (row.fragCount ?? 0) > 0 && row.fragLengthCm != null
          ? row.fragLengthCm / (row.fragCount as number)
          : Number.NaN;
      row.level = judgeIntegrity(
        row.avgSpacingCm,
        config.integrityLevelCriteria,
        fragMean,
        config.thresholds.fragMeanSizeThresholdCm,
      );
      if (row.avgSpacingCm > 500 && errors.length === 0) {
        row.messages.push('平均间距 >500cm，疑似长度按 cm 误填（模板单位米）');
      }
    }

    // 无 F.0.2 行的组合：预览阶段就点名预警（完整程度已按表 F.0.4 算在上面，这里只查表，
    // 不重复判级、不改口径）。不预警的话，这些段要等重算后才显出"未分类"。
    const noRow = f02NoRowHint(config.f02Rules, {
      rockType: row.rockType,
      structureType: row.structureType,
      integrity: row.level,
    });
    if (noRow) warns.push(`${runLabel}：${noRow}`);

    row.messages.push(...errors);
    row.messages.push(...warns);
    row.status = errors.length > 0 ? 'blocked' : warns.length > 0 || row.messages.length > 0 ? 'warning' : 'ok';

    preview.rows.push(row);
  }
}

// ---------------------------------------------------------------------------
// 归并：记录段 → 完整性分段
// ---------------------------------------------------------------------------

/**
 * 把参与入库的记录段归并成完整性分段，并回填每行的段号。
 * 归并只在"将入库的行"之间进行：被排除/阻断的行留下深度空洞，天然成为分界。
 * 预览与导入各调用一次（导入时深度锚点可能已改，需按新深度重算）。
 */
export function rebuildSegments(
  preview: ImportPreview,
  groupable: readonly ImportRow[],
  config: RockSpecificationConfig,
): void {
  preview.segments = [];
  for (const row of preview.rows) row.segmentNo = 0;

  const thresholds = config.thresholds;

  // 一个回次拆出的多个子段共用 rowNumber，归并回填改用列表序号做键
  const sources = groupable.filter((r) => (r.runLengthM ?? 0) > 0);
  const byKey = new Map<number, ImportRow>();
  const inputs: RockMassRunInput[] = [];
  for (let i = 0; i < sources.length; i++) {
    const r = sources[i];
    byKey.set(i, r);
    inputs.push({
      key: i,
      depthStart: r.depthStart,
      depthEnd: r.depthEnd,
      totalPieces: r.totalPieces,
      // RQD 分子只算 ≥10cm 段；破碎段贡献 0
      totalLengthCm: r.broken ? 0 : rqdNumeratorCm(r.pieces),
      // <10cm 短段参与碎屑平均块径；破碎段不参与（它自成一档）
      fragCount: r.broken ? 0 : (r.fragCount ?? 0),
      fragLengthCm: r.broken ? 0 : (r.fragLengthCm ?? 0),
      // 破碎段强制与正常段分界
      broken: r.broken,
      // Excel 选填列带来的岩质参与强制分界（未填=0 不设限）
      rockTypeKey: r.rockType,
    });
  }

  const built = thresholds.mergeRunsIntoRockSegments
    ? buildRockSegments(inputs, thresholds.rockSegmentMinThicknessM, thresholds.rockSegmentSpacingToleranceRatio)
    : buildOnePerRun(inputs);

  let no = 0;
  for (const seg of built) {
    no++;
    const srcRows = seg.runs.map((run) => byKey.get(run.key)).filter((r): r is ImportRow => r != null);
    const model: ImportSegment = {
      no,
      depthStart: seg.depthStart,
      depthEnd: seg.depthEnd,
      thicknessM: seg.thicknessM,
      runCount: seg.runCount,
      totalPieces: seg.totalPieces,
      spacingCm: seg.spacingCm,
      rqd: seg.rqd,
      // 破碎段不经判级（F.0.4 破碎行无间距判据），归并含破碎段即整段判破碎
      level: seg.hasBroken
        ? IntegrityLevel.Broken
        : judgeIntegrity(
            seg.spacingCm,
            config.integrityLevelCriteria,
            seg.fragMeanSizeCm,
            config.thresholds.fragMeanSizeThresholdCm,
          ),
      rockType: srcRows.find((r) => r.rockType !== RockType.NotSet)?.rockType ?? RockType.NotSet,
      structureType:
        srcRows.find((r) => r.structureType !== RockStructureType.NotSet)?.structureType ?? RockStructureType.NotSet,
      hardness: srcRows.find((r) => r.hardness !== RockHardnessLevel.NotSet)?.hardness ?? RockHardnessLevel.NotSet,
      minRqd: (() => {
        const rs = srcRows.map((r) => r.rqd).filter((v): v is number => v != null);
        return rs.length > 0 ? Math.min(...rs) : seg.rqd;
      })(),
      minSpacingCm: (() => {
        const normal = srcRows.filter((r) => !r.broken && r.avgSpacingCm != null).map((r) => r.avgSpacingCm as number);
        return normal.length > 0 ? Math.min(...normal) : seg.spacingCm;
      })(),
    };
    for (const run of seg.runs) {
      const src = byKey.get(run.key);
      if (src != null) src.segmentNo = no;
    }
    preview.segments.push(model);
  }

  // 回次数：未拆段的行各计 1，拆段的多行按其回次号只计 1
  const runCount =
    sources.filter((r) => r.runRowCount === 1).length +
    new Set(sources.filter((r) => r.runRowCount > 1).map((r) => r.runNo)).size;

  preview.segmentNote = !thresholds.mergeRunsIntoRockSegments
    ? '未启用归并（一个记录段 = 一个完整性分段）'
    : `${runCount} 个回次 / ${sources.length} 个记录段 → ${preview.segments.length} 个完整性分段` +
      `（最小段厚 ${fmtMax(thresholds.rockSegmentMinThicknessM, 2)}m，` +
      `间距容差 ${Math.round(thresholds.rockSegmentSpacingToleranceRatio * 100)}%）`;
}

/**
 * 深度锚点重排：导入对话框设定起始深度后，按最终深度重算各行深度
 * （预览锚点为 0）。调用后需再调 rebuildSegments 按新深度重算归并。
 */
export function applyDepthAnchor(preview: ImportPreview, startDepth: number): void {
  let cursor = startDepth;
  for (const row of preview.rows) {
    if ((row.runLengthM ?? 0) <= 0) continue;
    row.depthStart = Math.round(cursor * 1000) / 1000;
    row.depthEnd = Math.round((cursor + (row.runLengthM as number)) * 1000) / 1000;
    cursor += row.runLengthM as number;
  }
}
