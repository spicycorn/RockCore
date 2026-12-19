/**
 * DL/T 5894-2025 表 F.0.2「围岩初步分类」查表实现
 *
 * 判定规则本体在 f02Rules.ts（可读、可在设置页编辑、可另存多套方案）；本文件只保留
 * 对外入口与"表 F.0.2 长什么样"的展示数据。
 *
 * 严格对照规范表：输入条件与表项一一对应，信息缺失就返回失败并提示补充，
 * 不做保守降级、不偷偷取默认值。
 */

import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from './enums';
import { builtinF02RuleSet, matchF02, type F02RuleSet } from './f02Rules';

export interface ClassificationResult {
  /** 是否判定成功。输入信息不完整时为 false，此时 rockClass 无意义，应查看 missingFields 提示补充。 */
  success: boolean;
  rockClass: RockClass;
  /** 人类可读的判定依据文本 */
  basis: string;
  /** 判定失败时列出的缺失字段名 */
  missingFields: string[];
}

export interface ClassifyInput {
  rockType: RockType;
  structureType: RockStructureType;
  integrityLevel: IntegrityLevel;
  groundwater: GroundwaterCondition;
  hardnessLevel: RockHardnessLevel;
  homogeneity: RockHomogeneity;
  /** 洞轴线与岩层走向夹角是否小于 30°（null = 未设置） */
  caveAxisAngleLessThan30: boolean | null;
}

/**
 * 表 F.0.2 查表入口。**计划 10·S3 起改为读规则表**：判定规则不再是写死的分支链，
 * 而是传进来的 F02RuleSet（缺省为内置 DL/T 5894-2025 那一套）。于是"换一套判定方案"
 * 只是换一份数据，不必改代码、不必重新打包。
 *
 * 与改造前的分支链逐格一致，由两处判据共同守着：
 *  · classificationSnapshot.test.ts 穷举 56,700 格取指纹（改造前记录，改造后必须相同）；
 *  · f02Rules.test.ts 里的常驻用例：内置规则表在同一片输入空间上得到同一个指纹
 *    （分支链删掉之后，等价性就由这条常驻证明）。
 *
 * @param input 分段给出的判定输入
 * @param rules 生效的规则表；缺省 = 内置规范口径（性能基线脚本与未接方案的调用点走默认）
 */
export function classify(input: ClassifyInput, rules: F02RuleSet = builtinF02RuleSet()): ClassificationResult {
  const m = matchF02(rules, input);
  // 返回值形状与改造前逐字一致。规则号不进这个公开结果：方案名与规则号在写库那层（S5）落到溯源列
  return { success: m.success, rockClass: m.rockClass, basis: m.basis, missingFields: m.missingFields };
}
