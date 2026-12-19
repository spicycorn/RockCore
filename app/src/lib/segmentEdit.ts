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
