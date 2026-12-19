/**
 * 表 F.0.2「围岩初步分类」的**规则表**（计划 10）。
 *
 * 为什么要把它变成数据：规范里的 16 条规则原本写死在 classificationTable 的分支链里，
 * 现场要按工程经验微调（比如把某条的地下水影响去掉、或换一套类别取值）就只能改代码。
 * 这里把每条规则拆成可序列化、可在设置页编辑的结构，判定引擎改读规则表；
 * 内置方案（DL/T 5894-2025）作为不可删除的默认，用户可另存多套并切换。
 *
 * **口径红线**：内置规则表必须与改造前的分支链产出逐字相同的结果（类别、判定依据文本、
 * 缺失字段提示、判定优先级全部一致）。这条由 classificationSnapshot.test.ts 穷举 56,700 格
 * 取指纹守着，改这里的任何一条都会让快照变红。
 */

import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
  integrityLevelLabel,
  rockHardnessLabel,
  rockStructureLabel,
  rockTypeLabel,
} from './enums';

/** 规则可用的附加判定字段（决定"同一格条件里还要再看什么"） */
export type F02CondField = 'hardness' | 'groundwater' | 'homogeneity' | 'caveLt30';

/** 判定字段的中文名（缺失提示与 missingFields 清单都用它，与改造前逐字一致） */
export const F02_COND_LABEL: Record<F02CondField, string> = {
  hardness: '岩石坚硬程度',
  groundwater: '地下水状态',
  homogeneity: '岩质均一性',
  caveLt30: '洞轴线夹角',
};

/**
 * 分支的附加条件。 groundwater 只分 wet / notWet —— 这是**现行口径**：
 * 判定读的是 `groundwater === Wet`，所以 Damp（潮湿）在现行实现里算"无地下水"。
 * 规则表沿用同一口径，不趁机改判据（要改就明说、由维护者认可，并同步重写快照指纹）。
 */
export interface F02When {
  hardness?: RockHardnessLevel;
  groundwater?: 'wet' | 'notWet';
  homogeneity?: RockHomogeneity;
  caveLt30?: boolean;
}

export interface F02Branch {
  /** 省略 = 无条件命中（一般放在本条规则的最后，作为兜底） */
  when?: F02When;
  rockClass: RockClass;
  /**
   * 判定依据文本模板。可用占位符：{hardness} 岩石坚硬程度标签、{gw} 有/无地下水、
   * {structure} 结构类型标签、{integrity} 完整程度标签。
   */
  basis: string;
}

/** 某判定字段未填时的提示（规范里"需补充 X 以区分 Ⅳ/Ⅴ 类"） */
export interface F02Missing {
  field: F02CondField;
  basis: string;
}

/** 字段填了但取值超出本条规则覆盖范围（规则 1~4 的"应为坚硬岩或中硬岩"、规则 11 的"应为较软岩或软岩"） */
export interface F02Invalid {
  field: F02CondField;
  basis: string;
}

export interface F02Rule {
  /** 规范表里的规则序号（1~16）；同一方案内必须唯一，报告与溯源要认得出是哪条 */
  no: number;
  rock: RockType;
  structure: RockStructureType;
  integrity: IntegrityLevel;
  /** 缺失检查按数组顺序执行——顺序就是判定优先级，不能随手调 */
  missing?: F02Missing[];
  /** 按数组顺序取第一条命中的分支 */
  branches: F02Branch[];
  /** 条件齐了但取值不被本条覆盖时的失败结论 */
  invalid?: F02Invalid;
}

/** 一套完整的表 F.0.2 规则（一个判定方案就是一套） */
export interface F02RuleSet {
  /** 方案名（进溯源列，与内置方案区分） */
  name: string;
  /** 内置方案：不可删除、不可改名，只能复制成新方案再改 */
  builtin: boolean;
  rules: F02Rule[];
  /** 岩质 + 结构 + 完整程度 组合在表里找不到时的提示模板 */
  noMatch: { HardRock: string; SoftRock: string };
}

/** 分类输入（与 classificationTable.ClassifyInput 同形；这里自己声明以免反向依赖） */
export interface F02Input {
  rockType: RockType;
  structureType: RockStructureType;
  integrityLevel: IntegrityLevel;
  groundwater: GroundwaterCondition;
  hardnessLevel: RockHardnessLevel;
  homogeneity: RockHomogeneity;
  caveAxisAngleLessThan30: boolean | null;
}

const S = RockStructureType;
const L = IntegrityLevel;
const H = RockHardnessLevel;
const M = RockHomogeneity;
const C = RockClass;

/** 把基础串包成一条"缺项 → 补 X"的提示（label 由 F02_COND_LABEL 统一给，避免两处拼写漂移） */
function miss(field: F02CondField, basis: string): F02Missing {
  return { field, basis };
}

/**
 * 内置 DL/T 5894-2025 表 F.0.2 十六条规则。
 *
 * 逐条对照改造前的分支链写的：条件顺序、缺失检查顺序、判定依据文本全部一致；
 * 文本里的动态部分换成 {hardness} / {gw} 占位符（由 resolveBasis 填回，结果逐字不变）。
 */
export function builtinF02RuleSet(): F02RuleSet {
  return {
    name: 'DL/T 5894-2025（内置）',
    builtin: true,
    noMatch: {
      HardRock: '硬质岩·{structure}·{integrity} 在表 F.0.2 中无对应围岩类别，请检查岩体结构类型与完整性等级组合',
      SoftRock: '软质岩·{structure}·{integrity} 在表 F.0.2 中无对应围岩类别，请检查岩体结构类型与完整性等级组合',
    },
    rules: [
      {
        no: 1,
        rock: RockType.HardRock,
        structure: S.Massive,
        integrity: L.Intact,
        missing: [miss('hardness', '硬质岩·整体状或巨厚层状结构·完整，需补充岩石坚硬程度以区分 Ⅰ/Ⅱ 类')],
        branches: [
          {
            when: { hardness: H.StrongRock },
            rockClass: C.I,
            basis: '硬质岩·整体状或巨厚层状结构·完整·坚硬岩 → 查表规则1 → Ⅰ类',
          },
          {
            when: { hardness: H.MediumHardRock },
            rockClass: C.II,
            basis: '硬质岩·整体状或巨厚层状结构·完整·中硬岩 → 查表规则1 → Ⅱ类',
          },
        ],
        invalid: {
          field: 'hardness',
          basis: '硬质岩·整体状或巨厚层状结构·完整·{hardness}：坚硬程度应为坚硬岩或中硬岩',
        },
      },
      {
        no: 2,
        rock: RockType.HardRock,
        structure: S.Blocky,
        integrity: L.RelativelyIntact,
        missing: [miss('hardness', '硬质岩·块状结构·较完整，需补充岩石坚硬程度以区分 Ⅱ/Ⅲ 类')],
        branches: [
          {
            when: { hardness: H.StrongRock },
            rockClass: C.II,
            basis: '硬质岩·块状结构·较完整·坚硬岩 → 查表规则2 → Ⅱ类',
          },
          {
            when: { hardness: H.MediumHardRock },
            rockClass: C.III,
            basis: '硬质岩·块状结构·较完整·中硬岩 → 查表规则2 → Ⅲ类',
          },
        ],
        invalid: { field: 'hardness', basis: '硬质岩·块状结构·较完整·{hardness}：坚硬程度应为坚硬岩或中硬岩' },
      },
      {
        no: 3,
        rock: RockType.HardRock,
        structure: S.SubBlocky,
        integrity: L.RelativelyIntact,
        missing: [miss('hardness', '硬质岩·次块状结构·较完整，需补充岩石坚硬程度以区分 Ⅱ/Ⅲ 类')],
        branches: [
          {
            when: { hardness: H.StrongRock },
            rockClass: C.II,
            basis: '硬质岩·次块状结构·较完整·坚硬岩 → 查表规则3 → Ⅱ类',
          },
          {
            when: { hardness: H.MediumHardRock },
            rockClass: C.III,
            basis: '硬质岩·次块状结构·较完整·中硬岩 → 查表规则3 → Ⅲ类',
          },
        ],
        invalid: { field: 'hardness', basis: '硬质岩·次块状结构·较完整·{hardness}：坚硬程度应为坚硬岩或中硬岩' },
      },
      {
        no: 4,
        rock: RockType.HardRock,
        structure: S.ThickLayered,
        integrity: L.RelativelyIntact,
        missing: [miss('hardness', '硬质岩·厚层状或中厚层状结构·较完整，需补充岩石坚硬程度以区分 Ⅱ/Ⅲ 类')],
        branches: [
          {
            when: { hardness: H.StrongRock },
            rockClass: C.II,
            basis: '硬质岩·厚层状或中厚层状结构·较完整·坚硬岩 → 查表规则4 → Ⅱ类',
          },
          {
            when: { hardness: H.MediumHardRock },
            rockClass: C.III,
            basis: '硬质岩·厚层状或中厚层状结构·较完整·中硬岩 → 查表规则4 → Ⅲ类',
          },
        ],
        invalid: {
          field: 'hardness',
          basis: '硬质岩·厚层状或中厚层状结构·较完整·{hardness}：坚硬程度应为坚硬岩或中硬岩',
        },
      },
      {
        no: 5,
        rock: RockType.HardRock,
        structure: S.Interbedded,
        integrity: L.RelativelyIntact,
        missing: [miss('caveLt30', '硬质岩·互层状结构·较完整，需明确洞轴线与岩层走向夹角是否小于30°以区分 Ⅲ/Ⅳ 类')],
        branches: [
          {
            when: { caveLt30: true },
            rockClass: C.IV,
            basis: '硬质岩·互层状结构·较完整·洞轴线与岩层走向夹角小于30° → 查表规则5 → Ⅳ类',
          },
          {
            when: { caveLt30: false },
            rockClass: C.III,
            basis: '硬质岩·互层状结构·较完整·洞轴线与岩层走向夹角大于等于30° → 查表规则5 → Ⅲ类',
          },
        ],
      },
      {
        no: 6,
        rock: RockType.HardRock,
        structure: S.ThinLayered,
        integrity: L.Poor,
        missing: [miss('homogeneity', '硬质岩·薄层状结构·完整性差，需明确岩质均一性（有无软弱夹层）以区分 Ⅲ/Ⅳ 类')],
        branches: [
          {
            when: { homogeneity: M.HomogeneousNoWeakLayer },
            rockClass: C.III,
            basis: '硬质岩·薄层状结构·完整性差·岩质均一无软弱夹层 → 查表规则6 → Ⅲ类',
          },
          { rockClass: C.IV, basis: '硬质岩·薄层状结构·完整性差·有软弱夹层 → 查表规则6 → Ⅳ类' },
        ],
      },
      {
        no: 7,
        rock: RockType.HardRock,
        structure: S.Mosaic,
        integrity: L.Poor,
        branches: [{ rockClass: C.III, basis: '硬质岩·镶嵌结构·完整性差 → 查表规则7 → Ⅲ类' }],
      },
      {
        no: 8,
        rock: RockType.HardRock,
        structure: S.BlockyFractured,
        integrity: L.Poor,
        branches: [{ rockClass: C.IV, basis: '硬质岩·块裂结构·完整性差 → 查表规则8 → Ⅳ类' }],
      },
      {
        no: 9,
        rock: RockType.HardRock,
        structure: S.Cataclastic,
        integrity: L.RelativelyBroken,
        missing: [miss('groundwater', '硬质岩·碎裂结构·较破碎，需明确地下水状态以区分 Ⅳ/Ⅴ 类')],
        branches: [
          { when: { groundwater: 'wet' }, rockClass: C.V, basis: '硬质岩·碎裂结构·较破碎·有地下水 → 查表规则9 → Ⅴ类' },
          { rockClass: C.IV, basis: '硬质岩·碎裂结构·较破碎·无地下水 → 查表规则9 → Ⅳ类' },
        ],
      },
      {
        no: 10,
        rock: RockType.HardRock,
        structure: S.GranularHard,
        integrity: L.Broken,
        branches: [{ rockClass: C.V, basis: '硬质岩·碎块状或碎屑状结构·破碎 → 查表规则10 → Ⅴ类' }],
      },
      {
        no: 11,
        rock: RockType.SoftRock,
        structure: S.Massive,
        integrity: L.Intact,
        // 缺失检查顺序照旧：先坚硬程度，再地下水状态
        missing: [
          miss('hardness', '软质岩·整体状或巨厚层状结构·完整，需补充岩石坚硬程度（较软岩/软岩）以区分 Ⅲ/Ⅳ 类'),
          miss('groundwater', '软质岩·整体状或巨厚层状结构·完整，需明确地下水状态以区分 Ⅲ/Ⅳ 类'),
        ],
        branches: [
          {
            when: { hardness: H.RelativelySoftRock, groundwater: 'wet' },
            rockClass: C.IV,
            basis: '软质岩·整体状或巨厚层状结构·完整·较软岩·有地下水 → 查表规则11 → Ⅳ类',
          },
          {
            when: { hardness: H.RelativelySoftRock, groundwater: 'notWet' },
            rockClass: C.III,
            basis: '软质岩·整体状或巨厚层状结构·完整·较软岩·无地下水 → 查表规则11 → Ⅲ类',
          },
          {
            when: { hardness: H.SoftRock },
            rockClass: C.IV,
            basis: '软质岩·整体状或巨厚层状结构·完整·软岩 → 查表规则11 → Ⅳ类',
          },
        ],
        invalid: { field: 'hardness', basis: '软质岩·整体状或巨厚层状结构·完整·{hardness}：坚硬程度应为较软岩或软岩' },
      },
      {
        no: 12,
        rock: RockType.SoftRock,
        structure: S.BlockyOrSubBlocky,
        integrity: L.RelativelyIntact,
        missing: [miss('groundwater', '软质岩·块状或次块状结构·较完整，需明确地下水状态以区分 Ⅳ/Ⅴ 类')],
        branches: [
          {
            when: { groundwater: 'wet' },
            rockClass: C.V,
            basis: '软质岩·块状或次块状结构·较完整·有地下水 → 查表规则12 → Ⅴ类',
          },
          { rockClass: C.IV, basis: '软质岩·块状或次块状结构·较完整·无地下水 → 查表规则12 → Ⅳ类' },
        ],
      },
      {
        no: 13,
        rock: RockType.SoftRock,
        structure: S.ThickOrInterbedded,
        integrity: L.RelativelyIntact,
        missing: [miss('groundwater', '软质岩·厚层、中厚层或互层状结构·较完整，需明确地下水状态以区分 Ⅳ/Ⅴ 类')],
        branches: [
          {
            when: { groundwater: 'wet' },
            rockClass: C.V,
            basis: '软质岩·厚层、中厚层或互层状结构·较完整·有地下水 → 查表规则13 → Ⅴ类',
          },
          {
            rockClass: C.IV,
            basis: '软质岩·厚层、中厚层或互层状结构·较完整·无地下水 → 查表规则13 → Ⅳ类',
          },
        ],
      },
      {
        no: 14,
        rock: RockType.SoftRock,
        structure: S.ThinOrBlockyFractured,
        integrity: L.Poor,
        missing: [
          miss('hardness', '软质岩·薄层状或块裂结构·完整性差，需补充岩石坚硬程度（较软岩/软岩）以区分 Ⅳ/Ⅴ 类'),
          miss('groundwater', '软质岩·薄层状或块裂结构·完整性差，需明确地下水状态以区分 Ⅳ/Ⅴ 类'),
        ],
        branches: [
          {
            when: { hardness: H.RelativelySoftRock, groundwater: 'notWet' },
            rockClass: C.IV,
            basis: '软质岩·薄层状或块裂结构·完整性差·较软岩·无地下水 → 查表规则14 → Ⅳ类',
          },
          { rockClass: C.V, basis: '软质岩·薄层状或块裂结构·完整性差·{hardness}·{gw} → 查表规则14 → Ⅴ类' },
        ],
      },
      {
        no: 15,
        rock: RockType.SoftRock,
        structure: S.Cataclastic,
        integrity: L.RelativelyBroken,
        missing: [
          miss('hardness', '软质岩·碎裂结构·较破碎，需补充岩石坚硬程度（较软岩/软岩）以区分 Ⅳ/Ⅴ 类'),
          miss('groundwater', '软质岩·碎裂结构·较破碎，需明确地下水状态以区分 Ⅳ/Ⅴ 类'),
        ],
        branches: [
          {
            when: { hardness: H.RelativelySoftRock, groundwater: 'notWet' },
            rockClass: C.IV,
            basis: '软质岩·碎裂结构·较破碎·较软岩·无地下水 → 查表规则15 → Ⅳ类',
          },
          { rockClass: C.V, basis: '软质岩·碎裂结构·较破碎·{hardness}·{gw} → 查表规则15 → Ⅴ类' },
        ],
      },
      {
        no: 16,
        rock: RockType.SoftRock,
        structure: S.GranularSoft,
        integrity: L.Broken,
        branches: [{ rockClass: C.V, basis: '软质岩·碎块状或碎屑状散体结构·破碎 → 查表规则16 → Ⅴ类' }],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 判定：找规则 → 查缺项 → 取首个命中分支 → 取值越界 → 无对应规则
// ---------------------------------------------------------------------------

export interface F02Match {
  success: boolean;
  /** 判定失败时为 RockClass.I（与改造前一致：失败时该值无意义） */
  rockClass: RockClass;
  basis: string;
  missingFields: string[];
  /** 命中的规则序号（进溯源，便于回查"这条是表里第几条判的"） */
  ruleNo: number | null;
}

function hasGroundwater(gw: GroundwaterCondition): boolean {
  // 现行口径：只有 Wet 算"有地下水"，Damp（潮湿）算无。规则表不改变这一点。
  return gw === GroundwaterCondition.Wet;
}

/** 填占位符。{hardness} / {gw} / {structure} / {integrity} —— 与改造前的模板串逐字对应 */
export function resolveF02Basis(template: string, input: F02Input): string {
  return template
    .replace(/\{hardness\}/g, rockHardnessLabel[input.hardnessLevel] ?? '')
    .replace(/\{gw\}/g, hasGroundwater(input.groundwater) ? '有地下水' : '无地下水')
    .replace(/\{structure\}/g, rockStructureLabel[input.structureType] ?? '')
    .replace(/\{integrity\}/g, integrityLevelLabel[input.integrityLevel] ?? '');
}

function isFieldMissing(field: F02CondField, input: F02Input): boolean {
  switch (field) {
    case 'hardness':
      return input.hardnessLevel === RockHardnessLevel.NotSet;
    case 'groundwater':
      return input.groundwater === GroundwaterCondition.NotSet;
    case 'homogeneity':
      return input.homogeneity === RockHomogeneity.NotSet;
    case 'caveLt30':
      return input.caveAxisAngleLessThan30 == null;
  }
}

function branchMatches(when: F02When | undefined, input: F02Input): boolean {
  if (when == null) return true;
  if (when.hardness !== undefined && input.hardnessLevel !== when.hardness) return false;
  if (when.groundwater !== undefined && (hasGroundwater(input.groundwater) ? 'wet' : 'notWet') !== when.groundwater) {
    return false;
  }
  if (when.homogeneity !== undefined && input.homogeneity !== when.homogeneity) return false;
  if (when.caveLt30 !== undefined && input.caveAxisAngleLessThan30 !== when.caveLt30) return false;
  return true;
}

/** 本条规则是否要求"坚硬程度必须落在指定几个取值里"（决定 invalid 分支要不要触发） */
function allowedHardness(rule: F02Rule): RockHardnessLevel[] {
  const listed =
    (rule.branches.map((b) => b.when?.hardness).filter((v) => v !== undefined) as RockHardnessLevel[]) ?? [];
  return [...new Set(listed)];
}

export function matchF02(set: F02RuleSet, input: F02Input): F02Match {
  // 岩质没填时不谈表内规则：这句提示与缺失字段名必须与改造前逐字一致，
  // 所以把它放在匹配器最前面，让"规则表单独用"也成立（不然调用方还得自己补一遍判断）
  if (input.rockType !== RockType.HardRock && input.rockType !== RockType.SoftRock) {
    return {
      success: false,
      rockClass: RockClass.I,
      basis: '岩质类型未设置',
      missingFields: ['岩质类型'],
      ruleNo: null,
    };
  }

  const rule = set.rules.find(
    (r) => r.rock === input.rockType && r.structure === input.structureType && r.integrity === input.integrityLevel,
  );

  if (rule == null) {
    const tmpl = input.rockType === RockType.HardRock ? set.noMatch.HardRock : set.noMatch.SoftRock;
    return {
      success: false,
      rockClass: RockClass.I,
      basis: resolveF02Basis(tmpl, input),
      missingFields: ['岩体结构类型/完整性等级'],
      ruleNo: null,
    };
  }

  for (const m of rule.missing ?? []) {
    if (isFieldMissing(m.field, input)) {
      return {
        success: false,
        rockClass: RockClass.I,
        basis: resolveF02Basis(m.basis, input),
        missingFields: [F02_COND_LABEL[m.field]],
        ruleNo: rule.no,
      };
    }
  }

  const hit = rule.branches.find((b) => branchMatches(b.when, input));
  if (hit != null) {
    return {
      success: true,
      rockClass: hit.rockClass,
      basis: resolveF02Basis(hit.basis, input),
      missingFields: [],
      ruleNo: rule.no,
    };
  }

  if (rule.invalid != null) {
    return {
      success: false,
      rockClass: RockClass.I,
      basis: resolveF02Basis(rule.invalid.basis, input),
      missingFields: [F02_COND_LABEL[rule.invalid.field]],
      ruleNo: rule.no,
    };
  }

  // 规则存在、必填都齐、但没有分支命中（多半是用户编辑时删掉了兜底分支）
  return {
    success: false,
    rockClass: RockClass.I,
    basis: `规则${rule.no} 的条件都不满足，无法判定围岩类别（该方案可能删掉了兜底分支）`,
    missingFields: ['规则条件'],
    ruleNo: rule.no,
  };
}

// ---------------------------------------------------------------------------
// 校验：规则表要能在保存前挡住自相矛盾的编辑
// ---------------------------------------------------------------------------

export interface F02Validation {
  /** 有错就不许保存：会导致判定不确定或永远判不出 */
  errors: string[];
  /** 不挡保存，但要说清（被遮蔽的分支等） */
  warnings: string[];
}

function domain(e: Record<string, string | number>): Set<number> {
  return new Set(Object.values(e).filter((v): v is number => typeof v === 'number'));
}
const ROCK_DOMAIN = domain(RockType);
const STRUCTURE_DOMAIN = domain(RockStructureType);
const INTEGRITY_DOMAIN = domain(IntegrityLevel);
const CLASS_DOMAIN = domain(RockClass);
const HARDNESS_DOMAIN = domain(RockHardnessLevel);
const HOMO_DOMAIN = domain(RockHomogeneity);

/** 人话说明一条规则管的是哪一格（冲突提示要指出具体是哪一格，光给编号没人看得懂） */
export function describeF02Rule(r: F02Rule): string {
  return `${rockTypeLabel[r.rock]}·${rockStructureLabel[r.structure]}·${integrityLevelLabel[r.integrity]}`;
}

function condFieldOk(f: unknown): f is F02CondField {
  return f === 'hardness' || f === 'groundwater' || f === 'homogeneity' || f === 'caveLt30';
}

function isSubset(small: F02When, big: F02When): boolean {
  // big 的条件是 small 的子集 ⇒ big 会在 small 之前命中，small 就被遮蔽
  if (big.hardness !== undefined && small.hardness !== big.hardness) return false;
  if (big.groundwater !== undefined && small.groundwater !== big.groundwater) return false;
  if (big.homogeneity !== undefined && small.homogeneity !== big.homogeneity) return false;
  if (big.caveLt30 !== undefined && small.caveLt30 !== big.caveLt30) return false;
  return true;
}

/**
 * 校验一套规则。挡的是"判定结果不再确定"或"某条永远用不上"这类会静默改变口径的问题：
 * 同一格出现两条规则、规则序号重复、枚举取值非法、分支为空、分支被前面的分支遮蔽、
 * 缺项检查引用了未知字段。
 */
export function validateF02RuleSet(set: F02RuleSet): F02Validation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (set.name.trim() === '') errors.push('方案名不能为空（它要进分段的溯源列）');
  if (!set.noMatch || typeof set.noMatch.HardRock !== 'string' || typeof set.noMatch.SoftRock !== 'string') {
    errors.push('缺少「无对应规则」提示文本（两种岩质各一条）');
  }
  if (!Array.isArray(set.rules) || set.rules.length === 0) {
    errors.push('规则表为空：所有分段都会被判"无对应围岩类别"');
  }

  const seenKey = new Map<string, number>();
  const seenNo = new Map<number, number>();

  for (const [i, r] of (set.rules ?? []).entries()) {
    const where = `第 ${i + 1} 条（规则${r?.no ?? '?'}）`;
    if (!ROCK_DOMAIN.has(Number(r?.rock))) errors.push(`${where}：岩质取值非法`);
    if (!STRUCTURE_DOMAIN.has(Number(r?.structure))) errors.push(`${where}：岩体结构类型取值非法`);
    if (!INTEGRITY_DOMAIN.has(Number(r?.integrity))) errors.push(`${where}：完整程度取值非法`);
    if (!Number.isInteger(r?.no) || (r?.no ?? 0) <= 0) errors.push(`${where}：规则序号必须是正整数`);

    const dupNo = seenNo.get(r.no);
    if (dupNo != null) errors.push(`${where}：规则序号与第 ${dupNo + 1} 条重复（溯源与报告要认得出是哪条）`);
    else seenNo.set(r.no, i);

    const key = `${r.rock}|${r.structure}|${r.integrity}`;
    const dup = seenKey.get(key);
    if (dup != null) {
      errors.push(
        `${where} 与第 ${dup + 1} 条（规则${set.rules[dup].no}）管同一格「${describeF02Rule(r)}」：` +
          `同一条件会得出两个类别，判定结果只剩顺序说了算——先删掉或改掉其中一条`,
      );
    } else seenKey.set(key, i);

    if (!Array.isArray(r.branches) || r.branches.length === 0) {
      errors.push(`${where}：至少要有 1 个结论分支，否则这一格永远判不出类别`);
      continue;
    }
    for (const [bi, b] of r.branches.entries()) {
      if (!CLASS_DOMAIN.has(Number(b.rockClass))) errors.push(`${where} 的第 ${bi + 1} 个分支：围岩类别取值非法`);
      if (typeof b.basis !== 'string' || b.basis.trim() === '')
        errors.push(`${where} 的第 ${bi + 1} 个分支：判定依据文本不能为空`);
      if (b.when != null) {
        if (b.when.hardness !== undefined && !HARDNESS_DOMAIN.has(Number(b.when.hardness))) {
          errors.push(`${where} 的第 ${bi + 1} 个分支：坚硬程度条件取值非法`);
        }
        if (b.when.homogeneity !== undefined && !HOMO_DOMAIN.has(Number(b.when.homogeneity))) {
          errors.push(`${where} 的第 ${bi + 1} 个分支：均一性条件取值非法`);
        }
        if (b.when.groundwater !== undefined && b.when.groundwater !== 'wet' && b.when.groundwater !== 'notWet') {
          errors.push(`${where} 的第 ${bi + 1} 个分支：地下水条件只能写 wet 或 notWet`);
        }
        for (const prior of r.branches.slice(0, bi)) {
          if (isSubset(b.when, prior.when ?? {})) {
            warnings.push(`${where} 的第 ${bi + 1} 个分支永远轮不到（前面已有更宽或相同的条件）`);
            break;
          }
        }
      }
    }
    for (const m of r.missing ?? []) {
      if (!condFieldOk(m.field)) errors.push(`${where}：缺项检查引用了未知判定字段`);
      if (typeof m.basis !== 'string' || m.basis.trim() === '') errors.push(`${where}：缺项提示文本不能为空`);
    }
    if (r.invalid != null) {
      if (!condFieldOk(r.invalid.field)) errors.push(`${where}：越界提示引用了未知判定字段`);
      const allowed = allowedHardness(r);
      if (r.invalid.field === 'hardness' && allowed.length === 0) {
        warnings.push(`${where}：写了坚硬程度越界提示，但没有任何分支限定坚硬程度（永远不会触发）`);
      }
    }
  }

  return { errors, warnings };
}

/** 深复制（另存为新方案、编辑前避免改到内置对象） */
export function cloneF02RuleSet(set: F02RuleSet): F02RuleSet {
  return {
    name: set.name,
    builtin: set.builtin,
    noMatch: { HardRock: set.noMatch.HardRock, SoftRock: set.noMatch.SoftRock },
    rules: set.rules.map((r) => ({
      ...r,
      missing: r.missing?.map((m) => ({ ...m })),
      invalid: r.invalid ? { ...r.invalid } : undefined,
      branches: r.branches.map((b) => ({ ...b, when: b.when ? { ...b.when } : undefined })),
    })),
  };
}
