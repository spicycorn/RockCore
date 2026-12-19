/**
 * 表 F.0.2 分类的**等价性快照**（计划 10·S1）。
 *
 * 为什么要先立这个：本计划最硬的一条约束是"默认口径零变化"——把写死的判定分支换成
 * 可读可编辑的规则表之后，同一批输入必须得到**逐字相同**的结果。挑几条代表用例不够，
 * 因为回归往往发生在没人想到的那格（比如某条规则的条件顺序被换、判定文本少了一个顿号）。
 * 所以这里把整个输入空间穷举一遍，把每条输入的判定四元组
 * （是否成功、围岩类别、判定依据文本、缺失字段清单）连成一条规范串取哈希存死。
 *
 * 后续步骤（S3 改造分类读规则表）跑完，这条哈希必须一字不变；
 * 它红了只有两种可能：判定口径真的被动过（那就是 bug），或者确实要改口径
 * （那必须先在计划里说清并由维护者认可，再重写这里的常量）。
 */

import { describe, expect, it } from 'vitest';
import { classify, type ClassifyInput } from '../classificationTable';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockHomogeneity,
  RockHardnessLevel,
  RockStructureType,
  RockType,
} from '../enums';

/** 枚举成员按**数值**排序取：不该依赖对象属性的书写顺序，改枚举顺序不该让快照变红 */
function values(e: Record<string, string | number>): number[] {
  const nums = Object.values(e).filter((v): v is number => typeof v === 'number');
  return [...new Set(nums)].sort((a, b) => a - b);
}

/**
 * 32 位 FNV-1a，两个独立种子拼成 16 位十六进制指纹。
 * 为什么不用 node:crypto：应用侧 tsconfig 不带 node 类型，测试里 import 'node:crypto' 会被
 * `tsc -b` 判成找不到模块（门禁立刻红）。这里的用途只是"这 56700 格判定有没有被改动过"的
 * 等价性比对，不是安全用途，所以用无依赖的定长指纹；双种子已经把碰撞风险压到可忽略。
 */
function fnv1a(seed: number, s: string): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const SEED_A = 0x811c9dc5;
const SEED_B = 0x9e3779b9;

const hex = (v: number): string => (v >>> 0).toString(16).padStart(8, '0');

/** 快照基线：2026-12-18 由 classify() 当前实现穷举记录，S3 改造前后必须相同 */
const BASELINE = {
  /** 3 岩质 × 15 结构 × 7 完整程度 × 4 地下水 × 5 坚硬程度 × 3 均一性 × 3 洞轴夹角（含未定） */
  combos: 56700,
  /**
   * 判定成功 / 失败的条数分布。为什么要一起锁死：只看哈希的话，
   * "把所有规则改成一律判失败"也会得到一个新的稳定哈希——加分布就把这种偷懒改法堵死。
   */
  succeeded: 1923,
  failed: 54777,
  /** 全部四元组串起来的指纹（2026-12-18 由改造前的 classify() 记录） */
  hash: '636aaa2f708a6e1b',
};

describe('表 F.0.2 分类等价性快照（改造前后必须逐字一致）', () => {
  const caveAxis: (boolean | null)[] = [null, false, true];

  function run(): { hash: string; succeeded: number; failed: number; combos: number } {
    let a = SEED_A;
    let b = SEED_B;
    let succeeded = 0;
    let failed = 0;
    let combos = 0;

    for (const rockType of values(RockType)) {
      for (const structureType of values(RockStructureType)) {
        for (const integrityLevel of values(IntegrityLevel)) {
          for (const groundwater of values(GroundwaterCondition)) {
            for (const hardnessLevel of values(RockHardnessLevel)) {
              for (const homogeneity of values(RockHomogeneity)) {
                for (const cave of caveAxis) {
                  const input: ClassifyInput = {
                    rockType: rockType as RockType,
                    structureType: structureType as RockStructureType,
                    integrityLevel: integrityLevel as IntegrityLevel,
                    groundwater: groundwater as GroundwaterCondition,
                    hardnessLevel: hardnessLevel as RockHardnessLevel,
                    homogeneity: homogeneity as RockHomogeneity,
                    caveAxisAngleLessThan30: cave,
                  };
                  const r = classify(input);
                  combos++;
                  if (r.success) succeeded++;
                  else failed++;
                  // 四元组里带分隔符拼接：任何一处文本、类别或条件顺序变化都会换掉后面的指纹
                  const line =
                    `${rockType}|${structureType}|${integrityLevel}|${groundwater}|${hardnessLevel}|${homogeneity}|${cave}|` +
                    `${r.success ? 1 : 0}|${r.rockClass}|${r.basis}|${r.missingFields.join(',')}\n`;
                  a = fnv1a(a, line);
                  b = fnv1a(b, line);
                }
              }
            }
          }
        }
      }
    }
    return { hash: `${hex(a)}${hex(b)}`, succeeded, failed, combos };
  }

  it('穷举整个输入空间，条数与成功/失败分布不得漂移', () => {
    const got = run();
    expect(got.combos).toBe(BASELINE.combos);
    expect(got.succeeded).toBe(BASELINE.succeeded);
    expect(got.failed).toBe(BASELINE.failed);
  });

  it('判定结果哈希与基线完全相同（默认口径零变化的硬证据）', () => {
    const got = run();
    // 失败时把实测哈希打出来，方便确认"是口径被改了"而不是环境差异
    expect(got.hash, `实测哈希=${got.hash} 基线=${BASELINE.hash}`).toBe(BASELINE.hash);
  });
});
