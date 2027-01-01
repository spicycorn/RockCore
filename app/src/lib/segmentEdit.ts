/**
 * 分段编辑的共享草稿类型与小工具（计划 11·S2 从 SegmentsView 抽出来）。
 * 抽出来的原因：分段行组件（components/SegmentEditRow.tsx）要与分段页共用同一份
 * 草稿结构与下拉构造，避免两处各写一套编辑字段而漂移。
 */

import {
  GroundwaterCondition,
  IntegrityLevel,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../engine/enums';
import { rockHardnessLabel } from '../engine/enums';
import { allowedHardness } from '../engine/fieldRules';

/** 单段编辑草稿（undefined = 未改动） */
export interface Edit {
  override?: IntegrityLevel | null;
  rockType?: RockType;
  structureType?: RockStructureType;
  hardness?: RockHardnessLevel;
  homogeneity?: RockHomogeneity;
  groundwater?: GroundwaterCondition;
  caveLt30?: boolean | null;
}

/** 「（不变）」哨兵：批量应用与结构下拉共用，不能与任何枚举数值撞车 */
export const KEEP = '-1';

/** 枚举标签 → 下拉选项；withUnsetLabel 提供 value='0' 的未选档 */
export function opts(labels: Record<number, string>, withUnsetLabel?: string): { value: string; label: string }[] {
  const list = (Object.entries(labels) as [string, string][])
    .map(([k, v]) => ({ value: k, label: v }))
    .filter((o) => o.value !== '0');
  if (withUnsetLabel != null) list.unshift({ value: '0', label: withUnsetLabel });
  return list;
}

/**
 * 坚硬程度下拉（P-01）：岩质填了就只给该岩质允许的档位，没填给全部四档。
 * current（库里或草稿的现值）即使不在允许集合里也照样列出——老数据的矛盾组合显示成空白，
 * 等于替用户把问题藏起来；拒绝写入由数据层的一致性断言负责。
 */
export function hardnessOptions(rockType: RockType, current: RockHardnessLevel): { value: string; label: string }[] {
  const allowed = allowedHardness(rockType);
  const list =
    allowed.length > 0
      ? allowed.map((h) => ({ value: String(h), label: rockHardnessLabel[h] }))
      : opts(rockHardnessLabel);
  list.unshift({ value: '0', label: '未选' });
  if (current !== RockHardnessLevel.NotSet && !list.some((o) => o.value === String(current))) {
    list.push({ value: String(current), label: rockHardnessLabel[current] });
  }
  return list;
}
