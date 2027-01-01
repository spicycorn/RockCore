/**
 * 字段之间的专业一致性：唯一出处。
 *
 * 导入预览、分段编辑器、数据层写入（界面保存与 MCP 的 segment_save_edits 同一个入口）都从这里
 * 取判定与文案；随包模板的下拉档位由 scripts/make-template.mjs 按同一份允许集合生成，模板里
 * 那几列与这里的集合是否同源由 scripts/validate-template.mjs 逐列核对（它是 CI 门禁的一条）。
 * 任何一层自己抄一份就是第二套口径，迟早分家。
 *
 * 为什么一致性要由写入侧兜住：表 F.0.2 的判级分支只在**部分**规则里约束坚硬程度（规则 8 之类
 * 压根不看坚硬程度），所以「硬质岩 + 较软岩」这种矛盾组合在判级引擎里可能被照常判出一个类别。
 * 判级口径文件不动，拦截放在数据进库之前——合法路径进来的数据不可能带矛盾组合。
 */
import {
  hardRockOnlyStructures,
  IntegrityLevel,
  integrityLevelLabel,
  RockHardnessLevel,
  rockHardnessLabel,
  RockStructureType,
  rockStructureLabel,
  RockType,
  rockTypeLabel,
  softRockOnlyStructures,
} from './enums';
import type { F02RuleSet } from './f02Rules';

/** 岩质 → 允许的坚硬程度。与表 F.0.2 规则 1~4 的「应为坚硬岩或中硬岩」、规则 11 的「应为较软岩或软岩」同一句话 */
const HARDNESS_ALLOWED: Readonly<Partial<Record<RockType, readonly RockHardnessLevel[]>>> = {
  [RockType.HardRock]: [RockHardnessLevel.StrongRock, RockHardnessLevel.MediumHardRock],
  [RockType.SoftRock]: [RockHardnessLevel.RelativelySoftRock, RockHardnessLevel.SoftRock],
};

/** 一段分段的三个专业字段（数据层行、编辑器草稿、MCP 入参都满足这个形状） */
export type FieldTriple = {
  rockType: RockType;
  structureType: RockStructureType;
  hardness: RockHardnessLevel;
};

/** 该岩质允许的坚硬程度取值；岩质未填时为空数组（调用方据此不设限） */
export function allowedHardness(rockType: RockType): readonly RockHardnessLevel[] {
  return HARDNESS_ALLOWED[rockType] ?? [];
}

/** 「硬质岩只能配坚硬岩或中硬岩」里那半句话：界面向导、AI 识图准则与拒写文案都用它，不各抄一份 */
export function allowedHardnessLabel(rockType: RockType): string {
  return allowedHardness(rockType)
    .map((h) => rockHardnessLabel[h])
    .join('或');
}

/** 坚硬程度与岩质矛盾 → 点名的一句话；一致、未填或岩质未填 → null */
export function hardnessMismatch(rockType: RockType, hardness: RockHardnessLevel): string | null {
  if (hardness === RockHardnessLevel.NotSet || allowedHardness(rockType).includes(hardness)) return null;
  const names = allowedHardnessLabel(rockType);
  if (names === '') return null;
  return `坚硬程度「${rockHardnessLabel[hardness]}」与岩质「${rockTypeLabel[rockType]}」矛盾：${rockTypeLabel[rockType]}的坚硬程度应为${names}，请核对下拉选择`;
}

/** 结构类型与岩质矛盾（导入预览早就在查这条，现在与坚硬程度同处一地，措辞不变） */
export function structureMismatch(rockType: RockType, structure: RockStructureType): string | null {
  if (rockType === RockType.NotSet || structure === RockStructureType.NotSet) return null;
  if (rockType === RockType.HardRock && softRockOnlyStructures.has(structure)) {
    return `结构「${rockStructureLabel[structure]}」属软质岩，与岩质「${rockTypeLabel[rockType]}」矛盾，请核对下拉选择`;
  }
  if (rockType === RockType.SoftRock && hardRockOnlyStructures.has(structure)) {
    return `结构「${rockStructureLabel[structure]}」属硬质岩，与岩质「${rockTypeLabel[rockType]}」矛盾，请核对下拉选择`;
  }
  return null;
}

/**
 * 表 F.0.2 里这个组合（岩质 + 结构 + 完整程度）到底有没有行：只读现成规则表，不重复判级、不改口径。
 * 导入预览用它点名预警（P-02）。分段编辑器不再另加一句提示：那一行末列本来就显示
 * 「未分类（… 在表 F.0.2 中无对应围岩类别 …）」并带琥珀底色，重复一遍就是第二套话。
 */
export function f02HasRow(
  set: F02RuleSet,
  rockType: RockType,
  structure: RockStructureType,
  integrity: IntegrityLevel,
): boolean {
  return set.rules.some((r) => r.rock === rockType && r.structure === structure && r.integrity === integrity);
}

/**
 * 三个字段都已填、但表里没有这一行时的那句话；否则返回 null。
 *
 * 措辞刻意复用判级引擎 noMatch 的原句（「… 在表 F.0.2 中无对应围岩类别」）：同一件事在预览里
 * 和导入后必须是同一句话，否则用户会以为遇上了两个不同的问题。同源核对写在用例里。
 */
export function f02NoRowHint(
  set: F02RuleSet,
  seg: Pick<FieldTriple, 'rockType' | 'structureType'> & { integrity: IntegrityLevel },
): string | null {
  if (
    seg.rockType === RockType.NotSet ||
    seg.structureType === RockStructureType.NotSet ||
    seg.integrity === IntegrityLevel.Unknown
  ) {
    return null;
  }
  if (f02HasRow(set, seg.rockType, seg.structureType, seg.integrity)) return null;
  const combo = `${rockTypeLabel[seg.rockType]}·${rockStructureLabel[seg.structureType]}·${integrityLevelLabel[seg.integrity]}`;
  return `${combo} 在表 F.0.2 中无对应围岩类别：这段导入后会是未分类，请核对岩质与岩体结构类型`;
}

/** 三字段一次查完：数据层与 MCP 写入前的断言只用这一个入口 */
export function fieldConsistencyErrors(seg: FieldTriple): string[] {
  return [structureMismatch(seg.rockType, seg.structureType), hardnessMismatch(seg.rockType, seg.hardness)].filter(
    (m): m is string => m != null,
  );
}
