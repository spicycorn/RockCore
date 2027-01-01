/**
 * AI 识图准则的单一出处守卫：准则全文、说明书那一节、MCP 工具的返回、以及"矛盾组合软件会拒"这句话，
 * 必须都指向同一份数据。这里锁的都是"分了家就没人发现"的那类事。
 */
import { describe, expect, it } from 'vitest';
import { MANUAL } from '../../manual/manual';
import {
  PHOTO_GUIDE_FIELDS,
  PHOTO_GUIDE_FORBIDDEN,
  PHOTO_GUIDE_MANUAL_LINES,
  PHOTO_GUIDE_RULES,
  PHOTO_GUIDE_TEXT,
  PHOTO_GUIDE_WRITEBACK,
} from '../photoGuide';
import { fieldConsistencyErrors } from '../../engine/fieldRules';
import {
  IntegrityLevel,
  integrityLevelLabel,
  RockHardnessLevel,
  RockStructureType,
  RockType,
} from '../../engine/enums';

const opsSource = (
  import.meta.glob('../mcp/opsAttachments.ts', { query: '?raw', import: 'default', eager: true }) as Record<
    string,
    string
  >
)['../mcp/opsAttachments.ts'];

describe('AI 识图准则只有一份出处', () => {
  const section = MANUAL.flatMap((c) => c.sections).find((s) => s.title.startsWith('AI 识图'));

  it('说明书那一节渲染的就是这份准则的摘要行', () => {
    expect(section, '说明书里没有「AI 识图」那一节').toBeDefined();
    expect(section!.lines).toEqual(PHOTO_GUIDE_MANUAL_LINES);
    expect(new Set(section!.lines).size, '说明书那节有重复行').toBe(section!.lines.length);
  });

  it('每条准则都要有摘要行，摘要不许长过一行', () => {
    for (const r of PHOTO_GUIDE_RULES) {
      expect(r.brief, `准则「${r.head}」缺摘要行`).toBeTruthy();
      expect(r.text.length, `准则「${r.head}」正文太短，说不清口径`).toBeGreaterThan(40);
    }
    for (const l of PHOTO_GUIDE_MANUAL_LINES)
      expect(l.length, `摘要行过长：${l.slice(0, 16)}`).toBeLessThanOrEqual(120);
  });

  it('MCP 那边只许引用这份文本，不许再抄一遍准则', () => {
    expect(opsSource, '没读到 opsAttachments.ts').toBeTruthy();
    expect(opsSource).toContain('PHOTO_GUIDE_TEXT');
    // 准则里独有的措辞一旦出现在工具文件里，就是第二份准则落地了
    for (const dead of ['锤击声', '贝壳状', '滴水', '需人工补测']) {
      expect(opsSource.includes(dead), `工具文件里抄了准则原文「${dead}」`).toBe(false);
    }
  });
});

describe('准则里的专业口径与写入校验同源（写了不被拒才算说得对）', () => {
  it('岩质—坚硬程度的允许组合按标准写死在断言里，改了集合就红', () => {
    expect(PHOTO_GUIDE_TEXT).toContain('硬质岩只能配坚硬岩或中硬岩');
    expect(PHOTO_GUIDE_TEXT).toContain('软质岩只能配较软岩或软岩');
  });

  it('现场说的「极软岩」要说清归到哪一档，不能留空绕过', () => {
    expect(PHOTO_GUIDE_TEXT).toContain('极软岩');
    expect(PHOTO_GUIDE_TEXT).toMatch(/极软岩[^。]*没有这一档[^。]*软岩/);
  });

  it('准则推荐的组合真能写进去；准则说会被拒的组合确实被拒', () => {
    const ok = fieldConsistencyErrors({
      rockType: RockType.HardRock,
      structureType: RockStructureType.Massive,
      hardness: RockHardnessLevel.StrongRock,
    });
    expect(ok).toEqual([]);
    const rejected = fieldConsistencyErrors({
      rockType: RockType.HardRock,
      structureType: RockStructureType.Massive,
      hardness: RockHardnessLevel.RelativelySoftRock,
    });
    expect(rejected.length, '「硬质岩 + 较软岩」必须仍被写入校验拒掉（准则那句话才不是空话）').toBeGreaterThan(0);
    expect(rejected.join('\n')).toContain('矛盾');
  });

  it('完整程度的建议用词只能取自软件枚举，且围岩类别不归 AI 写', () => {
    const words = [
      IntegrityLevel.Intact,
      IntegrityLevel.RelativelyIntact,
      IntegrityLevel.Poor,
      IntegrityLevel.RelativelyBroken,
      IntegrityLevel.Broken,
    ].map((l) => integrityLevelLabel[l]);
    for (const w of words) expect(PHOTO_GUIDE_TEXT).toContain(w);
    expect(integrityLevelLabel[IntegrityLevel.UserOverride]).toBeTruthy();
    const suggestion = PHOTO_GUIDE_FIELDS.find((f) => f.name === 'integrity_suggestion');
    expect(suggestion!.means).toContain(words.join('、'));
    expect(PHOTO_GUIDE_TEXT).toMatch(/围岩类别[^。]*由软件[^。]*计算/);
  });

  it('落库口径照人定的三条：以记录为准、不设候选确认、每段带证据', () => {
    const all = PHOTO_GUIDE_WRITEBACK.join('\n');
    for (const needle of ['以记录为准', '不设', '证据', '备份']) expect(all).toContain(needle);
    expect(PHOTO_GUIDE_FORBIDDEN.join('\n')).toContain('不改写已有回次的原始记录');
    expect(PHOTO_GUIDE_FORBIDDEN.length).toBeGreaterThanOrEqual(4);
  });
});
