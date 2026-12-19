/**
 * 表 F.0.2 规则表与判定方案的用例（计划 10·S6）。
 *
 * 关心的三件事：
 * ① 内置方案与改造前的写死分支链**判定完全一致**（指纹常驻用例，数字与
 *    classificationSnapshot.test.ts 同源：那片空间在改造前记录，改后必须相同）；
 * ② 规则表不是摆设——改一条分支、删一条规则，判定立刻跟着变（证明"可编辑"是真生效）；
 * ③ 冲突与脏数据在保存前就被挡住（同一格两条规则、空分支、非法枚举、内置方案删不掉）。
 */

import { describe, expect, it } from 'vitest';
import {
  builtinF02RuleSet,
  cloneF02RuleSet,
  describeF02Rule,
  matchF02,
  validateF02RuleSet,
  type F02Input,
  type F02Rule,
  type F02RuleSet,
} from '../f02Rules';
import {
  builtinProfileName,
  ensureProfiles,
  isBuiltinProfile,
  removeProfile,
  serializeProfiles,
  upsertProfile,
} from '../config';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../enums';

/** 与 classificationSnapshot.test.ts 同一片输入空间与同一个指纹算法（那边是改造前记录的基线） */
const BASELINE_HASH = '636aaa2f708a6e1b';
const BASELINE_OK = 1923;

function fnv1a(seed: number, s: string): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function values(e: Record<string, string | number>): number[] {
  return [...new Set(Object.values(e).filter((v): v is number => typeof v === 'number'))].sort((a, b) => a - b);
}

/** 穷举整个输入空间，按与快照用例完全一致的拼接方式取指纹 */
function fingerprint(set: F02RuleSet): { hash: string; succeeded: number; combos: number } {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  let succeeded = 0;
  let combos = 0;
  for (const rockType of values(RockType)) {
    for (const structureType of values(RockStructureType)) {
      for (const integrityLevel of values(IntegrityLevel)) {
        for (const groundwater of values(GroundwaterCondition)) {
          for (const hardnessLevel of values(RockHardnessLevel)) {
            for (const homogeneity of values(RockHomogeneity)) {
              for (const cave of [null, false, true]) {
                const input: F02Input = {
                  rockType: rockType as RockType,
                  structureType: structureType as RockStructureType,
                  integrityLevel: integrityLevel as IntegrityLevel,
                  groundwater: groundwater as GroundwaterCondition,
                  hardnessLevel: hardnessLevel as RockHardnessLevel,
                  homogeneity: homogeneity as RockHomogeneity,
                  caveAxisAngleLessThan30: cave,
                };
                const m = matchF02(set, input);
                combos++;
                if (m.success) succeeded++;
                const line =
                  `${rockType}|${structureType}|${integrityLevel}|${groundwater}|${hardnessLevel}|${homogeneity}|${cave}|` +
                  `${m.success ? 1 : 0}|${m.rockClass}|${m.basis}|${m.missingFields.join(',')}\n`;
                a = fnv1a(a, line);
                b = fnv1a(b, line);
              }
            }
          }
        }
      }
    }
  }
  const hex = (v: number): string => (v >>> 0).toString(16).padStart(8, '0');
  return { hash: `${hex(a)}${hex(b)}`, succeeded, combos };
}

const S = RockStructureType;
const L = IntegrityLevel;
const H = RockHardnessLevel;
const G = GroundwaterCondition;
const M = RockHomogeneity;

function input(partial: Partial<F02Input>): F02Input {
  return {
    rockType: RockType.HardRock,
    structureType: S.Blocky,
    integrityLevel: L.RelativelyIntact,
    groundwater: G.Dry,
    hardnessLevel: H.StrongRock,
    homogeneity: M.NotSet,
    caveAxisAngleLessThan30: null,
    ...partial,
  };
}

/** 取内置方案里某条规则的副本（按规范序号找） */
function rule(set: F02RuleSet, no: number): F02Rule {
  const r = set.rules.find((x) => x.no === no);
  if (r == null) throw new Error(`内置方案里没有规则 ${no}`);
  return structuredClone(r);
}

function withRules(set: F02RuleSet, next: F02Rule[]): F02RuleSet {
  return { ...cloneF02RuleSet(set), name: '测试方案', builtin: false, rules: next };
}

describe('内置方案与改造前判定完全一致', () => {
  it('穷举 56,700 格：指纹与基线相同、成功条数相同（分支链已删，这条是常驻等价证据）', () => {
    const got = fingerprint(builtinF02RuleSet());
    expect(got.combos).toBe(56700);
    expect(got.succeeded).toBe(BASELINE_OK);
    expect(got.hash, `实测=${got.hash}`).toBe(BASELINE_HASH);
  });

  it('内置方案 16 条规则齐全，序号 1~16 不重不漏', () => {
    const set = builtinF02RuleSet();
    expect(set.rules).toHaveLength(16);
    expect(set.rules.map((r) => r.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(validateF02RuleSet(set).errors).toEqual([]);
  });

  it('每条规则都描述成一句人话（冲突提示靠它指出是哪一格）', () => {
    expect(describeF02Rule(rule(builtinF02RuleSet(), 9))).toBe('硬质岩·碎裂结构·较破碎');
    expect(describeF02Rule(rule(builtinF02RuleSet(), 16))).toBe('软质岩·碎块状或碎屑状散体结构·破碎');
  });
});

describe('规则表是活的：改一条，判定立刻跟着变', () => {
  it('规则 9 去掉"有地下水 → Ⅴ类"分支后，同一条输入判成 Ⅳ 类', () => {
    const base = builtinF02RuleSet();
    const hit = input({ structureType: S.Cataclastic, integrityLevel: L.RelativelyBroken, groundwater: G.Wet });
    expect(matchF02(base, hit).rockClass).toBe(RockClass.V);
    expect(matchF02(base, hit).basis).toContain('查表规则9');

    const r9 = rule(base, 9);
    const set = withRules(
      base,
      base.rules.map((r) =>
        r.no === 9 ? { ...r9, branches: r9.branches.filter((b) => b.when?.groundwater !== 'wet') } : r,
      ),
    );
    const after = matchF02(set, hit);
    expect(after.success).toBe(true);
    expect(after.rockClass).toBe(RockClass.IV);
  });

  it('缺项检查的顺序就是判定优先级：先问坚硬程度，再问地下水（规则 14 原文如此）', () => {
    const set = builtinF02RuleSet();
    // 两个字段都不填，才轮到"先点名哪一个"这件事
    const both = input({
      rockType: RockType.SoftRock,
      structureType: S.ThinOrBlockyFractured,
      integrityLevel: L.Poor,
      hardnessLevel: H.NotSet,
      groundwater: G.NotSet,
    });
    const r1 = matchF02(set, both);
    expect(r1.success).toBe(false);
    expect(r1.missingFields).toEqual(['岩石坚硬程度']); // 两个都缺时先点名坚硬程度

    const flipped = withRules(
      set,
      set.rules.map((r) => (r.no === 14 ? { ...rule(set, 14), missing: [...rule(set, 14).missing!].reverse() } : r)),
    );
    expect(matchF02(flipped, both).missingFields).toEqual(['地下水状态']);
  });

  it('补一条规则就能覆盖原本"表里无对应类别"的组合（可扩展性）', () => {
    const set = builtinF02RuleSet();
    const gap = input({ structureType: S.Mosaic, integrityLevel: L.Broken });
    const before = matchF02(set, gap);
    expect(before.success).toBe(false);
    expect(before.missingFields).toEqual(['岩体结构类型/完整性等级']);

    const extended = withRules(set, [
      ...set.rules,
      {
        no: 17,
        rock: RockType.HardRock,
        structure: S.Mosaic,
        integrity: L.Broken,
        branches: [{ rockClass: RockClass.V, basis: '自定义：镶嵌结构·破碎 → Ⅴ类' }],
      },
    ]);
    const after = matchF02(extended, gap);
    expect(after.success).toBe(true);
    expect(after.rockClass).toBe(RockClass.V);
    expect(after.ruleNo).toBe(17);
  });

  it('岩质没填时不谈表内规则：提示与缺失字段名与改造前逐字一致', () => {
    const m = matchF02(builtinF02RuleSet(), input({ rockType: RockType.NotSet }));
    expect(m.basis).toBe('岩质类型未设置');
    expect(m.missingFields).toEqual(['岩质类型']);
  });

  it('潮湿（Damp）在现行口径里算"无地下水"——规则表没顺手改判据', () => {
    const m = matchF02(
      builtinF02RuleSet(),
      input({ structureType: S.Cataclastic, integrityLevel: L.RelativelyBroken, groundwater: G.Damp }),
    );
    expect(m.rockClass).toBe(RockClass.IV);
    expect(m.basis).toContain('无地下水');
  });
});

describe('冲突与脏数据在保存前就被挡住', () => {
  it('同一格两条规则：报冲突并点名是哪一格（判定不能再靠顺序碰运气）', () => {
    const set = builtinF02RuleSet();
    const dup = withRules(set, [...set.rules, { ...rule(set, 2), no: 99 }]);
    const v = validateF02RuleSet(dup);
    expect(v.errors).toHaveLength(1);
    expect(v.errors[0]).toContain('管同一格');
    expect(v.errors[0]).toContain('硬质岩·块状结构·较完整');
  });

  it('规则序号重复、分支为空、非法枚举、缺项文本为空，逐项都被挡', () => {
    const set = builtinF02RuleSet();
    const broken = withRules(set, [
      { ...rule(set, 1), no: 2 }, // 与下一条序号撞
      { ...rule(set, 3), no: 2, structure: 999 as RockStructureType }, // 序号再撞 + 非法枚举
      { ...rule(set, 7), branches: [] }, // 没结论
      { ...rule(set, 12), missing: [{ field: 'groundwater' as const, basis: '  ' }] }, // 空提示
    ]);
    const errs = validateF02RuleSet(broken).errors.join('\n');
    expect(errs).toContain('规则序号与');
    expect(errs).toContain('岩体结构类型取值非法');
    expect(errs).toContain('至少要有 1 个结论分支');
    expect(errs).toContain('缺项提示文本不能为空');
  });

  it('被前面分支遮蔽的分支只警告不挡保存（判定仍然确定，只是那条永远轮不到）', () => {
    const set = builtinF02RuleSet();
    const shadow = withRules(set, [
      {
        no: 50,
        rock: RockType.HardRock,
        structure: S.Blocky,
        integrity: L.RelativelyIntact,
        branches: [
          { rockClass: RockClass.II, basis: '无条件先命中' },
          { when: { hardness: H.StrongRock }, rockClass: RockClass.V, basis: '这条轮不到' },
        ],
      },
    ]);
    const v = validateF02RuleSet(shadow);
    expect(v.errors).toEqual([]);
    expect(v.warnings.some((w) => w.includes('永远轮不到'))).toBe(true);
  });

  it('空规则表直接挡住：否则所有分段都判不出类别', () => {
    expect(validateF02RuleSet(withRules(builtinF02RuleSet(), [])).errors.some((e) => e.includes('规则表为空'))).toBe(
      true,
    );
  });
});

describe('判定方案的增删改与内置保护', () => {
  it('内置方案永远在第一位，由代码现生成，不来自存档', () => {
    const { profiles } = ensureProfiles(null);
    expect(profiles).toHaveLength(1);
    expect(profiles[0].builtin).toBe(true);
    expect(profiles[0].name).toBe(builtinProfileName());
    expect(isBuiltinProfile(profiles[0])).toBe(true);
  });

  it('存档里的自定义方案读回来；结构不完整的条目丢弃但计数上报，不静默吞', () => {
    const { profiles, dropped } = ensureProfiles([
      {
        name: '甲工程习惯',
        builtin: false,
        noMatch: { HardRock: 'a', SoftRock: 'b' },
        rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [{ rockClass: 2, basis: 'x' }] }],
      },
      { name: '', rules: [] }, // 空名 + 空规则
      { rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [] }] }, // 无名
      {
        name: '乙方案',
        builtin: false,
        noMatch: { HardRock: 'a', SoftRock: 'b' },
        rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [{ rockClass: 3, basis: 'y' }] }],
      },
    ]);
    expect(profiles.map((p) => p.name)).toEqual([builtinProfileName(), '甲工程习惯', '乙方案']);
    expect(dropped).toBe(2);
  });

  it('同名脏数据只留第一份，其余计数上报（绝不同时摆两套同名方案，溯源列会分不清）', () => {
    const one = {
      name: '重名',
      builtin: false,
      noMatch: { HardRock: 'a', SoftRock: 'b' },
      rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [{ rockClass: 2, basis: 'x' }] }],
    };
    const { profiles, dropped } = ensureProfiles([one, { ...one }]);
    expect(profiles.filter((p) => p.name === '重名')).toHaveLength(1);
    expect(dropped).toBe(1);
  });

  it('落盘的 JSON 不含内置方案：内置口径由代码单点决定，不复制成一份会过期的死档', () => {
    const { profiles } = ensureProfiles([
      {
        name: '甲',
        builtin: false,
        noMatch: { HardRock: 'a', SoftRock: 'b' },
        rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [{ rockClass: 2, basis: 'x' }] }],
      },
    ]);
    expect(serializeProfiles(profiles).map((p) => p.name)).toEqual(['甲']);
  });

  it('内置方案删不掉；删自定义方案只删那一条', () => {
    const { profiles } = ensureProfiles([
      {
        name: '甲',
        builtin: false,
        noMatch: { HardRock: 'a', SoftRock: 'b' },
        rules: [{ no: 1, rock: 1, structure: 1, integrity: 1, branches: [{ rockClass: 2, basis: 'x' }] }],
      },
    ]);
    const refused = removeProfile(profiles, builtinProfileName());
    expect(refused.refused).toContain('不可删除');
    expect(refused.profiles).toHaveLength(2);

    const ok = removeProfile(profiles, '甲');
    expect(ok.refused).toBeNull();
    expect(ok.profiles.map((p) => p.name)).toEqual([builtinProfileName()]);
  });

  it('另存/重命名拒绝空名与撞内置名；同名则覆盖更新', () => {
    const { profiles } = ensureProfiles(null);
    const src = cloneF02RuleSet(builtinF02RuleSet());
    expect(upsertProfile(profiles, { ...src, name: '  ' }).refused).toContain('不能为空');
    expect(upsertProfile(profiles, { ...src, name: builtinProfileName() }).refused).toContain('内置方案名');

    const added = upsertProfile(profiles, { ...src, name: '甲', builtin: false });
    expect(added.refused).toBeNull();
    expect(added.profiles).toHaveLength(2);

    const again = upsertProfile(added.profiles, { ...src, name: '甲', builtin: false, rules: src.rules.slice(0, 3) });
    expect(again.refused).toBeNull();
    expect(again.profiles).toHaveLength(2);
    expect(again.profiles[1].rules).toHaveLength(3);
  });

  it('深复制真的复制：改副本不会污染内置对象（否则一次编辑就把规范口径带歪）', () => {
    const a = cloneF02RuleSet(builtinF02RuleSet());
    a.rules[0].branches[0].rockClass = RockClass.V;
    a.rules[0].missing![0].basis = '被改过';
    const fresh = builtinF02RuleSet();
    expect(fresh.rules[0].branches[0].rockClass).toBe(RockClass.I);
    expect(fresh.rules[0].missing![0].basis).not.toBe('被改过');
  });
});
