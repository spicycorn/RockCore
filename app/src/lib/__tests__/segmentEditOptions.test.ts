/**
 * 分段编辑器下拉的构造规则（P-01 第三层：不给矛盾组合留入口）。
 *
 * 这里只钉"下拉给了哪几档"；真正拦住写入的是数据层 saveSegmentFieldsAndRegrade 的一致性断言
 * （用例在 db/__tests__/segmentsOps.test.ts）。两层用同一份允许集合（engine/fieldRules.ts）。
 */
import { describe, expect, it } from 'vitest';
import { RockHardnessLevel, rockHardnessLabel, RockType } from '../../engine/enums';
import { hardnessOptions } from '../segmentEdit';

const H = RockType.HardRock;
const S = RockType.SoftRock;
const labels = (list: { value: string; label: string }[]): string[] => list.map((o) => o.label);

describe('hardnessOptions：坚硬程度下拉随岩质收窄', () => {
  it('硬质岩只给坚硬岩/中硬岩；软质岩只给较软岩/软岩', () => {
    expect(labels(hardnessOptions(H, RockHardnessLevel.NotSet))).toEqual(['未选', '坚硬岩', '中硬岩']);
    expect(labels(hardnessOptions(S, RockHardnessLevel.NotSet))).toEqual(['未选', '较软岩', '软岩']);
    // 报告里的病根组合根本不在选项里，选不出来
    expect(labels(hardnessOptions(H, RockHardnessLevel.NotSet))).not.toContain(
      rockHardnessLabel[RockHardnessLevel.RelativelySoftRock],
    );
  });

  it('岩质没填时给全部四档（选填列不填是合法输入，不能逼用户先选岩质）', () => {
    expect(labels(hardnessOptions(RockType.NotSet, RockHardnessLevel.NotSet))).toEqual([
      '未选',
      '坚硬岩',
      '中硬岩',
      '较软岩',
      '软岩',
    ]);
  });

  it('库里现值不在允许集合里也照样列出：老数据的矛盾组合不许显示成空白，且不会重复出现两次', () => {
    const legacy = hardnessOptions(H, RockHardnessLevel.RelativelySoftRock);
    expect(labels(legacy)).toEqual(['未选', '坚硬岩', '中硬岩', '较软岩']);
    expect(labels(legacy).filter((l) => l === '较软岩')).toHaveLength(1);
    // 合法现值不会被追加成第二份
    expect(labels(hardnessOptions(H, RockHardnessLevel.MediumHardRock))).toEqual(['未选', '坚硬岩', '中硬岩']);
  });

  it('value 用枚举数值字符串：与 onPatch 的 Number(e.target.value) 口径对齐', () => {
    expect(hardnessOptions(S, RockHardnessLevel.SoftRock).map((o) => o.value)).toEqual(['0', '3', '4']);
  });
});
