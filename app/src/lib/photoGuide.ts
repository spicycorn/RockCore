/**
 * AI 看岩心照片做评估的准则：唯一出处。
 *
 * 说明书「AI 识图」那一节渲染的是这里的摘要行，MCP 工具 photo_assess_guide 返回的是这里的全文——
 * 两边不是两份文件，改这一处两边一起变。准则里的专业口径（岩质—坚硬程度允许组合、完整程度等级用词）
 * 从 engine 那侧现取，不在这里抄第二份：抄了就会各说一套，最后照片评估写进库的数据被四层校验拒掉。
 */
import {
  IntegrityLevel,
  integrityLevelLabel,
  RockHardnessLevel,
  rockHardnessLabel,
  RockType,
  rockTypeLabel,
} from '../engine/enums';
import { allowedHardnessLabel } from '../engine/fieldRules';

/** 完整程度的合法用词（人判与自动都只用这几个词） */
const LEVEL_WORDS = [
  IntegrityLevel.Intact,
  IntegrityLevel.RelativelyIntact,
  IntegrityLevel.Poor,
  IntegrityLevel.RelativelyBroken,
  IntegrityLevel.Broken,
]
  .map((l) => integrityLevelLabel[l])
  .join('、');

export type PhotoRule = {
  /** 条目名：说明书摘要行与全文都用它 */
  head: string;
  /** 全文正文：给 photo_assess_guide */
  text: string;
  /** 说明书里的一行摘要（界面上不许出现成段说明，细则只在这份准则里） */
  brief?: string;
};

export const PHOTO_GUIDE_RULES: PhotoRule[] = [
  {
    head: '比例尺与定位',
    text:
      '每张照片必须能定到"哪个孔、哪一箱、哪一段"：图里有箱签/标签就照抄（箱号、回次号、起止深度），' +
      '没有就说明"无法定位"并只给描述、不给任何字段值。同一张照片里出现多段岩心时，逐段分别给图内位置' +
      '（如"左起第 3～5 根"）。没有比例尺的照片要写明"无比例尺，长度与间距均为估计"。',
    brief: '先定到孔、箱、段；没有箱签或比例尺就只描述、不填数值，并写明是估计',
  },
  {
    head: '采取率与丢失段',
    text:
      '对照回次进尺看"箱里实到多少"：岩心末端是否在箱内断齐、有没有掉块与扫入的碎屑堆、' +
      '整段缺失要直说"该回次疑似丢失 X m（依据：箱内余长/标签深度）"。碎屑不能当完整岩心计数。',
    brief: '看实到长度与丢失：掉块、碎屑堆、断齐与否都要写，碎屑不算完整岩心',
  },
  {
    head: 'RQD 目测口径',
    text:
      'RQD ＝ 长度 >100 mm 且无结构性裂缝的岩心段长度之和 ÷ 该回次进尺 × 100%。' +
      '目测结果一律标注 ±5% 误差，不得写成精确值；裂缝面、断口与破碎带处不能连读成一整段。',
    brief: 'RQD ＝ >100 mm 且无结构裂缝的段长之和 ÷ 进尺 × 100%，目测标 ±5%，不写精确值',
  },
  {
    head: '结构面观察',
    text:
      '逐段记结构面：间距、连续性（平直/波状/劈理）、张开度、充填物（泥质/钙质/无）、粗糙度与风化面。' +
      '一条结构面配一条证据（箱号 + 图内位置），不要把整箱概括成一句"裂隙发育"。',
    brief: '间距、连续性、张开度、充填物、粗糙度、风化面逐条写，一条一段证据',
  },
  {
    head: '岩质与坚硬程度线索',
    text:
      `目测线索：锤击声清脆还是发闷、碎块形态、可刻性（指甲/小刀）、断口（贝壳状/参差状/土状）、光泽与风化色。` +
      `写进软件的取值必须互相咬合：${rockTypeLabel[RockType.HardRock]}只能配${allowedHardnessLabel(RockType.HardRock)}，` +
      `${rockTypeLabel[RockType.SoftRock]}只能配${allowedHardnessLabel(RockType.SoftRock)}；` +
      `矛盾组合不得写入，软件的写入校验同样会拒。现场口头说的"极软岩"（手能掰开、捏得动、土状断口）` +
      `在软件里没有这一档，按上面的允许集合写成${rockHardnessLabel[RockHardnessLevel.SoftRock]}，` +
      `不要自造档位，也不要留空绕过去。`,
    brief: '锤击声、可刻性、断口、光泽定岩质与坚硬程度；两者必须互相咬合，矛盾组合软件会拒',
  },
  {
    head: '完整程度只给建议值',
    text:
      `按 RQD 与结构面发育程度对照表 F.0.4 给"建议等级"，用词只能是：${LEVEL_WORDS}；` +
      `措辞与阈值都以软件里的表 F.0.4 为准，不另造词、不在照片评估里改阈值。` +
      `围岩类别与分类依据由软件按当前生效方案计算，AI 不写、也不覆盖人工判级结果。`,
    brief: `完整程度只给建议值（用词只能用：${LEVEL_WORDS}）；类别与依据由软件算，AI 不写`,
  },
  {
    head: '含水只描现象',
    text:
      '能写的只有现象：表面光泽、滴水、渗水、泥化、变色，并给图内位置。' +
      '不下"有水/无水"的结论——水位埋深与地下水参与判定的口径由软件参数与人工决定。',
    brief: '只写滴水、渗水、泥化、光泽、变色等现象，不下"有水/无水"结论',
  },
];

/** 固定输出字段：让评估结果能直接进分段页，不需要人再翻译一遍 */
export const PHOTO_GUIDE_FIELDS: { name: string; means: string }[] = [
  { name: 'depth_start / depth_end', means: '该段起止深度（m），与箱签或回次记录对得上' },
  { name: 'rqd_estimate', means: '目测 RQD（%），另标 ±5%' },
  { name: 'rock_quality', means: '岩质：硬质岩 / 软质岩（用软件里的词）' },
  { name: 'hardness', means: '坚硬程度：坚硬岩 / 中硬岩 / 较软岩 / 软岩（与岩质必须咬合）' },
  { name: 'structure_type', means: '岩体结构类型：用分段页下拉里现成的那一档' },
  { name: 'integrity_suggestion', means: `完整程度建议值：${LEVEL_WORDS} 之一，只作建议` },
  { name: 'water_sign', means: '含水现象（描述，不是结论）' },
  { name: 'evidence', means: '箱号 + 图内位置，一条判断一条证据' },
  { name: 'confidence', means: '高 / 中 / 低；低或无比例尺时相应字段留空并写"需人工补测"' },
];

/** 落库方式（人定的口径，AI 不自行改） */
export const PHOTO_GUIDE_WRITEBACK: string[] = [
  '已有现场记录（原始台账、编录表）的以记录为准，照片评估只补记录里没有的东西。',
  '不设"候选确认"环节：AI 可以直接写入分段参数，但每段必须带证据（箱号 + 图内位置），写完回报段数与证据条数。',
  '改数据前本次会话内先备份成功一次（工具的固定要求），没备份就直接拒写。',
];

export const PHOTO_GUIDE_FORBIDDEN: string[] = [
  '不从照片推断坐标、水位、洞轴方位。',
  '不改写已有回次的原始记录（回次明细只读）。',
  '不写围岩类别、分类依据与阈值，也不写人工覆盖（integrity_override）之外的判级结论。',
  '一次最多写 1 个钻孔；拿不准的字段留空并写明需人工补测，不许硬填。',
];

/** 准则全文（photo_assess_guide 的返回主体） */
export const PHOTO_GUIDE_TEXT: string = [
  '给岩心照片做评估时的准则：先定位置，再谈参数；能描现象就描现象，不能定量的就留空。',
  ...PHOTO_GUIDE_RULES.map((r, i) => `${i + 1}. ${r.head}：${r.text}`),
  `9. 输出格式（固定字段）：${PHOTO_GUIDE_FIELDS.map((f) => f.name).join(' / ')}；逐字段口径随本条一起给。`,
  '10. 禁止事项：' + PHOTO_GUIDE_FORBIDDEN.join(' '),
  '怎么落库：' + PHOTO_GUIDE_WRITEBACK.join(' '),
].join('\n');

/** 说明书「AI 识图」一节的行：摘的是上面同一份数据（守卫限每节 ≤8 行、每行 ≤120 字） */
const brief = (head: string): string => {
  const hit = PHOTO_GUIDE_RULES.find((r) => r.head === head)?.brief;
  if (hit == null || hit.length === 0) throw new Error(`识图准则「${head}」没有摘要行，说明书那节会缺一条`);
  return hit;
};

export const PHOTO_GUIDE_MANUAL_LINES: string[] = [
  `位置与比例尺：${brief('比例尺与定位')}`,
  `采取率与 RQD：${brief('采取率与丢失段')}；${brief('RQD 目测口径')}`,
  `结构面：${brief('结构面观察')}`,
  `岩质与坚硬程度：${brief('岩质与坚硬程度线索')}`,
  `完整程度：${brief('完整程度只给建议值')}`,
  `含水：${brief('含水只描现象')}`,
  '落库：有现场记录的以记录为准；AI 可直接写入，但每段要带证据（箱号＋图内位置）并回报段数与证据条数。',
  '全文与逐字段口径只有一份：让 AI 调 photo_assess_guide（本节就是按它渲染的）。',
];
