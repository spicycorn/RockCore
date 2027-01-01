/**
 * 字段一致性单一出处的回归锁（P-01 / P-02）。
 *
 * 除了"该拒的拒、该放的放"，这里最重要的一条是**与判级表同源核对**：表 F.0.2 自己就在说
 * 「坚硬程度应为坚硬岩或中硬岩」「应为较软岩或软岩」，本模块的允许集合必须与它逐字一致——
 * 谁改了哪一侧都会红。（判级口径文件是只读的，所以只能这样从它那边取出来比。）
 */
import { describe, expect, it } from 'vitest';
import {
  IntegrityLevel,
  integrityLevelLabel,
  RockHardnessLevel,
  rockHardnessLabel,
  RockStructureType,
  rockStructureLabel,
  RockType,
  rockTypeLabel,
} from '../enums';
import { builtinF02RuleSet } from '../f02Rules';
import {
  allowedHardness,
  f02HasRow,
  f02NoRowHint,
  fieldConsistencyErrors,
  hardnessMismatch,
  structureMismatch,
} from '../fieldRules';

const H = RockType.HardRock;
const S = RockType.SoftRock;

describe('P-01 岩质 ↔ 坚硬程度', () => {
  it('报告里的病根组合必须被拒：硬质岩配较软岩 / 软岩', () => {
    for (const bad of [RockHardnessLevel.RelativelySoftRock, RockHardnessLevel.SoftRock]) {
      const msg = hardnessMismatch(H, bad);
      expect(msg, `${rockHardnessLabel[bad]} 居然能配硬质岩`).toBeTruthy();
      expect(msg).toContain('矛盾');
      expect(msg).toContain(rockHardnessLabel[bad]);
      expect(msg).toContain('坚硬岩或中硬岩');
    }
    // 反方向同理：软质岩配坚硬岩/中硬岩
    for (const bad of [RockHardnessLevel.StrongRock, RockHardnessLevel.MediumHardRock]) {
      expect(hardnessMismatch(S, bad)).toContain(rockHardnessLabel[bad]);
    }
  });

  it('合法组合与"留空"都不拦：选填列不填是合法输入', () => {
    for (const ok of [RockHardnessLevel.StrongRock, RockHardnessLevel.MediumHardRock]) {
      expect(hardnessMismatch(H, ok)).toBeNull();
    }
    for (const ok of [RockHardnessLevel.RelativelySoftRock, RockHardnessLevel.SoftRock]) {
      expect(hardnessMismatch(S, ok)).toBeNull();
    }
    expect(hardnessMismatch(H, RockHardnessLevel.NotSet)).toBeNull();
    expect(hardnessMismatch(RockType.NotSet, RockHardnessLevel.RelativelySoftRock)).toBeNull();
  });

  it('与判级表同源：表里那句「应为…」点名的取值，必须正好是本模块的允许集合', () => {
    const namedByRock = new Map<RockType, Set<string>>();
    for (const r of builtinF02RuleSet().rules) {
      if (r.invalid?.field !== 'hardness') continue;
      const m = /坚硬程度应为(.+)$/.exec(r.invalid.basis);
      expect(m, `规则 ${r.no} 的 invalid 文案读不出取值清单：${r.invalid.basis}`).toBeTruthy();
      const acc = namedByRock.get(r.rock) ?? new Set<string>();
      for (const label of m![1].split('或')) acc.add(label);
      namedByRock.set(r.rock, acc);
    }
    // 防空转：两个岩质在表里都得有说法，否则这个锁其实什么都没比
    expect([...namedByRock.keys()].sort()).toEqual([H, S].sort());
    for (const [rock, labels] of namedByRock) {
      expect(
        allowedHardness(rock)
          .map((h) => rockHardnessLabel[h])
          .sort(),
        `${rockTypeLabel[rock]}：fieldRules 与表 F.0.2 说的不是一回事`,
      ).toEqual([...labels].sort());
    }
  });
});

describe('岩质 ↔ 结构（措辞与迁移前一字不差）', () => {
  it('两句既有的点名文案原样保留', () => {
    expect(structureMismatch(H, RockStructureType.BlockyOrSubBlocky)).toBe(
      '结构「块状或次块状结构」属软质岩，与岩质「硬质岩」矛盾，请核对下拉选择',
    );
    expect(structureMismatch(S, RockStructureType.Blocky)).toBe(
      '结构「块状结构」属硬质岩，与岩质「软质岩」矛盾，请核对下拉选择',
    );
    // 共享结构两边通用；任一侧未填不设限
    expect(structureMismatch(H, RockStructureType.Cataclastic)).toBeNull();
    expect(structureMismatch(RockType.NotSet, RockStructureType.Blocky)).toBeNull();
    expect(structureMismatch(H, RockStructureType.NotSet)).toBeNull();
  });

  it('两个矛盾同时存在时都报出来（写入断言要一次说全，别让人改一遍再撞第二次）', () => {
    const errs = fieldConsistencyErrors({
      rockType: H,
      structureType: RockStructureType.GranularSoft,
      hardness: RockHardnessLevel.SoftRock,
    });
    expect(errs).toHaveLength(2);
    expect(errs.join('\n')).toContain('属软质岩');
    expect(errs.join('\n')).toContain('坚硬程度');
  });

  it('合法组合一条都不报', () => {
    expect(
      fieldConsistencyErrors({
        rockType: H,
        structureType: RockStructureType.Massive,
        hardness: RockHardnessLevel.MediumHardRock,
      }),
    ).toEqual([]);
  });
});

describe('P-02 表 F.0.2 有没有这一行', () => {
  const set = builtinF02RuleSet();

  it('硬质岩·碎裂结构只有「较破碎」一行：这一档之外都算无对应类别', () => {
    expect(f02HasRow(set, H, RockStructureType.Cataclastic, IntegrityLevel.RelativelyBroken)).toBe(true);
    for (const level of [IntegrityLevel.Intact, IntegrityLevel.RelativelyIntact, IntegrityLevel.Broken]) {
      expect(f02HasRow(set, H, RockStructureType.Cataclastic, level)).toBe(false);
      const hint = f02NoRowHint(set, {
        rockType: H,
        structureType: RockStructureType.Cataclastic,
        integrity: level,
      });
      expect(hint).toContain('碎裂结构');
      // 文案与判级引擎的 noMatch 原句同源：把模板里的占位符换成实际标签后，
      // 预警句必须以它开头——同一件事在预览里和导入后不许有两种说法。
      const sameSource = set.noMatch.HardRock.split('，')[0]
        .replace('{structure}', rockStructureLabel[RockStructureType.Cataclastic])
        .replace('{integrity}', integrityLevelLabel[level]);
      expect(hint?.startsWith(sameSource), `预警句与导入后显示的不是同一句话：${hint}`).toBe(true);
    }
  });

  it('有行的组合不提示；字段没填齐也不瞎提示（等填齐了再说）', () => {
    expect(
      f02NoRowHint(set, {
        rockType: H,
        structureType: RockStructureType.Cataclastic,
        integrity: IntegrityLevel.RelativelyBroken,
      }),
    ).toBeNull();
    expect(
      f02NoRowHint(set, {
        rockType: RockType.NotSet,
        structureType: RockStructureType.Cataclastic,
        integrity: IntegrityLevel.Intact,
      }),
    ).toBeNull();
    expect(
      f02NoRowHint(set, {
        rockType: H,
        structureType: RockStructureType.Cataclastic,
        integrity: IntegrityLevel.Unknown,
      }),
    ).toBeNull();
  });
});
