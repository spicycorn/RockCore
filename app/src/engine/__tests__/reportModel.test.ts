/**
 * 成果报表装配层的用例（计划 6·S4 的验收依据）。
 *
 * 报表最容易被吐槽的两件事都在这盯着：
 * ① 抬头取哪一层的值说不清（同一个工程三个表三种编写人）；
 * ② 占比算法偷偷从"按厚度加权"变成"按段数平均"——薄段会劫持结论，
 *    而这两种算法在段数差不多时结果看着都"合理"，没人会当场发现。
 * 所以这里既断言数字，也断言"来源标注"和"口径说明有没有跟着表走"。
 */

import { describe, expect, it } from 'vitest';
import {
  buildReportModel,
  formatReportHeaderPrefs,
  parseReportHeaderPrefs,
  resolveReportHeader,
  DEFAULT_REPORT_HEADER_PREFS,
  REPORT_TITLE,
  type ReportBoreholeInput,
  type ReportSegmentInput,
  type ReportSource,
} from '../reportModel';
import { IntegrityLevel, RockClass, integrityLevelLabel, rockClassNumeral, rockClassText } from '../enums';

// ---------------------------------------------------------------------------
// 造数据
// ---------------------------------------------------------------------------

function seg(o: Partial<ReportSegmentInput> & { borehole_id: number; seq: number }): ReportSegmentInput {
  return {
    depth_start: 0,
    depth_end: 0,
    thickness_m: 1,
    rock_class: RockClass.II,
    integrity_level: IntegrityLevel.RelativelyIntact,
    integrity_override: null,
    rqd: 50,
    spacing_cm: 20,
    total_pieces: 3,
    run_count: 2,
    adjust_note: null,
    ...o,
  };
}

function hole(id: number, number: string, totalDepth: number | null = 30): ReportBoreholeInput {
  return {
    id,
    number,
    total_depth: totalDepth,
    orifice_x: 100,
    orifice_y: 200,
    orifice_elevation: 500,
    groundwater_depth: 5,
    azimuth: 90,
    inclination_angle: -80,
  };
}

function source(over: Partial<ReportSource> = {}): ReportSource {
  return {
    scope: 'project',
    project: { project_number: 'P-01', name: '某电站', phase: '可行性研究' },
    globals: { ...DEFAULT_REPORT_HEADER_PREFS },
    boreholes: [hole(1, 'ZK1'), hole(2, 'ZK2')],
    segments: [
      seg({ borehole_id: 2, seq: 1, depth_start: 0, depth_end: 4, thickness_m: 4 }),
      seg({ borehole_id: 1, seq: 2, depth_start: 4, depth_end: 10, thickness_m: 6 }),
      seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 4, thickness_m: 4 }),
    ],
    generatedAt: '2026-12-17',
    signMode: 'printed',
    ...over,
  };
}

// ---------------------------------------------------------------------------
// 抬头：三层兜底
// ---------------------------------------------------------------------------

describe('报表抬头的三层兜底（项目 > 全局默认 > 留空手签）', () => {
  it('项目字段覆盖全局默认，并且每个字段都标出自己来自哪一层', () => {
    const h = resolveReportHeader(
      { survey_unit: '甲勘察院', compiler: '  张三  ', reviewer: '' },
      { surveyUnit: '乙勘察院', compiler: '李四', reviewer: '王五' },
    );
    expect(h.surveyUnit).toBe('甲勘察院');
    expect(h.source.surveyUnit).toBe('project');
    expect(h.compiler).toBe('张三'); // 顺手把首尾空格吃掉，别把"张三 "签进表里
    expect(h.source.compiler).toBe('project');
    expect(h.reviewer).toBe('王五');
    expect(h.source.reviewer).toBe('global');
  });

  it('两边都没有就是空串并标 blank：软件不替你决定谁编的、谁审的', () => {
    const h = resolveReportHeader(
      { survey_unit: null, compiler: '', reviewer: undefined },
      DEFAULT_REPORT_HEADER_PREFS,
    );
    expect(h).toMatchObject({ surveyUnit: '', compiler: '', reviewer: '' });
    expect(h.source).toEqual({ surveyUnit: 'blank', compiler: 'blank', reviewer: 'blank' });
    const noProject = resolveReportHeader(null, { surveyUnit: '', compiler: '全局编', reviewer: '' });
    expect(noProject.compiler).toBe('全局编');
    expect(noProject.source.compiler).toBe('global');
  });

  it('settings 里存的偏好：坏 JSON、缺字段、写成数字、写成数组都回落空串，不抛错', () => {
    expect(parseReportHeaderPrefs(null)).toEqual(DEFAULT_REPORT_HEADER_PREFS);
    expect(parseReportHeaderPrefs('')).toEqual(DEFAULT_REPORT_HEADER_PREFS);
    expect(parseReportHeaderPrefs('不是 JSON')).toEqual(DEFAULT_REPORT_HEADER_PREFS);
    expect(parseReportHeaderPrefs('[]')).toEqual(DEFAULT_REPORT_HEADER_PREFS);
    expect(parseReportHeaderPrefs('{"surveyUnit":甲院}')).toEqual(DEFAULT_REPORT_HEADER_PREFS);
    const half = parseReportHeaderPrefs('{"compiler":"李四","reviewer":123}');
    expect(half.compiler).toBe('李四');
    expect(half.reviewer).toBe('123'); // 数字是人手填错，读成字符串而不是丢掉
    expect(half.surveyUnit).toBe('');
    // 存进去再读出来不能丢字段（设置页与报表共用这一份读写）
    expect(
      parseReportHeaderPrefs(formatReportHeaderPrefs({ surveyUnit: '甲院', compiler: '张', reviewer: '王' })),
    ).toEqual({ surveyUnit: '甲院', compiler: '张', reviewer: '王' });
  });
});

// ---------------------------------------------------------------------------
// 装配
// ---------------------------------------------------------------------------

describe('成果表逐段行装配', () => {
  it('行按输入的孔顺序分组、组内按深度排序，孔号与段号都带上', () => {
    const m = buildReportModel(source());
    expect(m.rows.map((r) => `${r.boreholeNumber}-${r.seq}@${r.depthStart}`)).toEqual([
      'ZK1-1@0',
      'ZK1-2@4',
      'ZK2-1@0',
    ]);
    expect(m.totals).toEqual({ boreholeCount: 2, segmentCount: 3, thicknessM: 14 });
    expect(m.title).toBe(REPORT_TITLE);
  });

  it('未分类段印「未分类」而不是空白，类别列不会看起来像漏印', () => {
    const m = buildReportModel(
      source({
        segments: [seg({ borehole_id: 1, seq: 1, rock_class: null })],
        boreholes: [hole(1, 'ZK1')],
      }),
    );
    expect(m.rows[0]?.classLabel).toBe('未分类');
    expect(m.rows[0]?.classNumeral).toBe('');
    expect(m.rows[0]?.classKey).toBeNull();
  });

  it('人工覆盖过完整性的段带标记，且等级取覆盖值（报表不能把人判的说成软件判的）', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK1')],
        segments: [
          seg({
            borehole_id: 1,
            seq: 1,
            integrity_level: IntegrityLevel.RelativelyIntact,
            integrity_override: IntegrityLevel.Broken,
          }),
          seg({ borehole_id: 1, seq: 2, integrity_level: IntegrityLevel.Intact }),
        ],
      }),
    );
    expect(m.rows[0]?.overridden).toBe(true);
    expect(m.rows[0]?.integrityLabel).toBe(integrityLevelLabel[IntegrityLevel.Broken]);
    expect(m.rows[1]?.overridden).toBe(false);
    expect(m.rows[1]?.integrityLabel).toBe(integrityLevelLabel[IntegrityLevel.Intact]);
  });

  it('孔深没入库时用 Σ段厚代填，并写进缺项让人核对', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK9', null)],
        segments: [
          seg({ borehole_id: 1, seq: 1, depth_start: 0, depth_end: 6, thickness_m: 6 }),
          seg({ borehole_id: 1, seq: 2, depth_start: 6, depth_end: 11, thickness_m: 5 }),
        ],
      }),
    );
    const block = m.boreholes[0];
    expect(block?.depthFromDb).toBe(false);
    expect(block?.depthM).toBe(11);
    expect(m.missing.join(' ')).toContain('ZK9');
    expect(m.missing.join(' ')).toContain('11.00');
  });

  it('空项目 / 空孔返回空结构不抛错，占比一律 0 而不是除零出来的 NaN', () => {
    const m = buildReportModel(source({ boreholes: [], segments: [] }));
    expect(m.rows).toEqual([]);
    expect(m.classShares).toEqual([]);
    expect(m.totals).toEqual({ boreholeCount: 0, segmentCount: 0, thicknessM: 0 });
    expect(m.unclassified).toEqual({ count: 0, thicknessM: 0, sharePct: 0 });
    const noSegments = buildReportModel(source({ segments: [] }));
    expect(noSegments.rows).toEqual([]);
    expect(noSegments.missing.join(' ')).toContain('没有分段');
    const stillEmpty = buildReportModel(source({ boreholes: [hole(1, 'ZK1')], segments: [] }));
    expect(Number.isNaN(stillEmpty.totals.thicknessM)).toBe(false);
  });
});

describe('占比与缺项：口径必须是按厚度加权', () => {
  it('一段 0.3m 与一段 8m 的类别占比按厚度加权，不是段数平均', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK1')],
        segments: [
          seg({ borehole_id: 1, seq: 1, thickness_m: 8, rock_class: RockClass.III }),
          seg({ borehole_id: 1, seq: 2, thickness_m: 0.3, rock_class: RockClass.V }),
        ],
      }),
    );
    const third = m.classShares.find((s) => s.key === `class-${RockClass.III}`);
    const fifth = m.classShares.find((s) => s.key === `class-${RockClass.V}`);
    expect(third?.thicknessM).toBe(8);
    expect(third?.sharePct).toBe(96.39); // 8 / 8.3；按段数平均会得出 50 / 50
    expect(fifth?.sharePct).toBe(3.61);
    expect(third?.label).toBe(rockClassText(RockClass.III));
    expect((third?.sharePct ?? 0) + (fifth?.sharePct ?? 0)).toBeCloseTo(100, 1);
  });

  it('报表文本快照：类别名只拼一次，绝不出现「Ⅲ Ⅲ类」这种叠字（报告 D-04）', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK1')],
        segments: [
          seg({ borehole_id: 1, seq: 1, thickness_m: 1, rock_class: RockClass.I }),
          seg({ borehole_id: 1, seq: 2, thickness_m: 1, rock_class: RockClass.II }),
          seg({ borehole_id: 1, seq: 3, thickness_m: 1, rock_class: RockClass.III }),
          seg({ borehole_id: 1, seq: 4, thickness_m: 1, rock_class: RockClass.IV }),
          seg({ borehole_id: 1, seq: 5, thickness_m: 1, rock_class: RockClass.V }),
          seg({ borehole_id: 1, seq: 6, thickness_m: 1, rock_class: null }),
        ],
      }),
    );
    // 逐字快照：这五行就是「占比统计」页要印出来的样子
    expect(m.classShares.map((s) => s.label)).toEqual(['Ⅰ类', 'Ⅱ类', 'Ⅲ类', 'Ⅳ类', 'Ⅴ类', '未分类']);
    for (const s of m.classShares) {
      expect(s.label).not.toMatch(/(\d|[ⅠⅡⅢⅣⅤ])\s+\1/); // 罗马数字不许出现两遍（中间隔空格也不行）
      expect(s.label).not.toContain('  ');
    }
    // 逐段行的两列各管各的：类别列印「Ⅲ类」，短号列印「Ⅲ」，不是同一句话印两遍
    const third = m.rows.find((r) => r.classKey === RockClass.III)!;
    expect(third.classLabel).toBe('Ⅲ类');
    expect(third.classNumeral).toBe(rockClassNumeral(RockClass.III));
  });

  it('未分类不计入类别占比，但单独统计并点名到具体段', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK1')],
        segments: [
          seg({ borehole_id: 1, seq: 1, thickness_m: 9, rock_class: RockClass.II }),
          seg({ borehole_id: 1, seq: 2, thickness_m: 1, rock_class: null }),
          seg({ borehole_id: 1, seq: 3, thickness_m: 1, rock_class: null }),
        ],
      }),
    );
    // 类别占比的分母是全部厚度（含未分类的 2m），但未分类自己不算"某一类"
    expect(m.classShares.some((s) => s.key === `class-${RockClass.II}` && s.sharePct === 81.82)).toBe(true);
    expect(m.unclassified).toEqual({ count: 2, thicknessM: 2, sharePct: 18.18 });
    const note = m.missing.find((t) => t.includes('未分类'));
    expect(note).toBeDefined();
    expect(note ?? '').toContain('ZK1 第 2 段');
    expect(note ?? '').toContain('ZK1 第 3 段');
    // 未分类在类别列表里永远排最后：它是"另有情况"，不是第六类围岩
    expect(m.classShares[m.classShares.length - 1]?.key).toBe('unclassified');
  });

  it('完整性占比同样按厚度加权，且与类别占比各算一份', () => {
    const m = buildReportModel(
      source({
        boreholes: [hole(1, 'ZK1')],
        segments: [
          seg({ borehole_id: 1, seq: 1, thickness_m: 3, integrity_level: IntegrityLevel.Intact }),
          seg({ borehole_id: 1, seq: 2, thickness_m: 1, integrity_level: IntegrityLevel.Broken }),
        ],
      }),
    );
    expect(m.integrityShares).toHaveLength(2);
    expect(m.integrityShares.find((s) => s.label === integrityLevelLabel[IntegrityLevel.Intact])?.sharePct).toBe(75);
    expect(m.classShares).toHaveLength(1);
  });
});

describe('交付物自带的口径与签字模式', () => {
  it('签字栏两种模式都进模型；选了打印姓名却取不到人时给缺项提示', () => {
    const printed = buildReportModel(source({ signMode: 'printed' }));
    expect(printed.signMode).toBe('printed');
    expect(printed.missing.join(' ')).toContain('打印姓名'); // 抬头里没人，等于印了个空栏

    const blank = buildReportModel(
      source({
        signMode: 'blank',
        project: { project_number: 'P', name: '工程', phase: '', compiler: '张三', reviewer: '李四' },
      }),
    );
    expect(blank.signMode).toBe('blank');
    expect(blank.missing.join(' ')).not.toContain('打印姓名');
    expect(blank.header.compiler).toBe('张三');
  });

  it('口径说明跟着表走：岩性未录入、未记录区间不插值、按厚度加权三句都在', () => {
    const text = buildReportModel(source()).notes.join('\n');
    expect(text).toContain('不录入岩性');
    expect(text).toContain('不插值');
    expect(text).toContain('段厚度加权');
    expect(text).toContain('表 F.0.2');
  });

  it('范围影响表头那一行：单孔写孔号，项目写孔数', () => {
    const one = buildReportModel(
      source({ scope: 'borehole', boreholes: [hole(1, 'ZK7')], segments: [seg({ borehole_id: 1, seq: 1 })] }),
    );
    expect(one.projectLines.find((l) => l.label === '范围')?.value).toBe('单孔（ZK7）');
    const all = buildReportModel(source());
    expect(all.projectLines.find((l) => l.label === '范围')?.value).toBe('本项目（2 个钻孔）');
  });
});
