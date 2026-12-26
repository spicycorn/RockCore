/**
 * 视图导航元数据的唯一来源（计划 12·S3 立，计划 5·S4 加柱状图，计划 6·S6 加成果表，计划 7·S4 加剖面图）：
 * 标签页、视图菜单、面包屑都从这里取，
 * 不再各处手写一遍六元组——以前 App.tsx 里 Tabs 与「视图」菜单各有一份，
 * 加一个视图要改两处，漏一处就出现"菜单里有、标签页没有"。
 *
 * PLAN-my4f8lpv（页签 9→5）：九个视图**一个不少**，只是顶部一排改按"同类合并"显示五个组，
 * 组内用子标签条切换。三条铁律：
 * ① VIEW_TABS 的九键与顺序**一字不动**——它是 Ctrl+1..9 与 MCP switch_view 的契约真源；
 * ② 每个视图必须归属唯一 topGroup（漏一个键，功能就从子条上消失了——uiTheme 守卫盯这条）；
 * ③ 组的默认子视图=组内第一个，点顶层签必落有内容的页。
 */

import type { IconName } from '../components/icons';
import type { TabKey } from '../store/app';

export interface ViewMeta {
  key: TabKey;
  /** 标签页上的短名 */
  label: string;
  /** 图标（线描，跟随字号档位） */
  icon: IconName;
  /** 悬停说明：这个页能干什么 */
  hint: string;
  /** 分组：菜单按组分隔，也用于面包屑 */
  group: '录入' | '查看' | '配置';
  /** 顶层页签归属（PLAN-my4f8lpv）：9→5 的"同类合并"分组；每个 key 恰好属于一组 */
  topGroup: TopGroupKey;
}

/** 顶层五组的键（顺序即顶部页签顺序） */
export type TopGroupKey = 'import' | 'data' | 'graphics' | 'deliverables' | 'settings';

export interface TopTabMeta {
  key: TopGroupKey;
  label: string;
  icon: IconName;
  hint: string;
}

/** 顶部一排：导入｜数据｜图件｜统计与成果｜设置 */
export const TOP_TABS: TopTabMeta[] = [
  { key: 'import', label: '导入', icon: 'import', hint: '读入 v14 台账：逐行校验、红阻断黄警告，确认后入库' },
  { key: 'data', label: '数据', icon: 'runs', hint: '回次明细（只读追数）与分段围岩分类（编辑重算）' },
  { key: 'graphics', label: '图件', icon: 'chart', hint: '标准柱状图 / 多孔剖面图 / 三维模型与平面布置图' },
  {
    key: 'deliverables',
    label: '统计与成果',
    icon: 'stats',
    hint: '本孔与全项目统计、《围岩分类分段成果表》预览与导出',
  },
  {
    key: 'settings',
    label: '设置',
    icon: 'settings',
    hint: '判据阈值与表 F.0.4 判定表、字号档位、AI 接入说明书与备份提醒',
  },
];

/** 顺序即标签页顺序 = Ctrl+1..9 的顺序 */
export const VIEW_TABS: ViewMeta[] = [
  {
    key: 'import',
    label: '导入',
    icon: 'import',
    group: '录入',
    topGroup: 'import',
    hint: '读入 v14 台账：逐行校验、红阻断黄警告，确认后入库',
  },
  {
    key: 'runs',
    label: '回次明细',
    icon: 'runs',
    group: '查看',
    topGroup: 'data',
    hint: '逐回次原始数据：段长、n、S、RQD、取芯率、碎屑量（只读，往回追数据用）',
  },
  {
    key: 'segments',
    label: '分段与围岩分类',
    icon: 'segments',
    group: '查看',
    topGroup: 'data',
    hint: '逐段补齐表 F.0.2 参数，围岩类别实时重算，Ctrl+S 保存',
  },
  {
    key: 'column',
    label: '三维模型',
    icon: 'model3d',
    group: '查看',
    topGroup: 'graphics',
    hint: '多孔按孔口坐标与孔向排布，按围岩类别着色；可切平面布置图、导出 DXF',
  },
  {
    key: 'chart',
    label: '柱状图',
    icon: 'chart',
    group: '查看',
    topGroup: 'graphics',
    hint: '单孔标准柱状图：深度轴、围岩类别与完整程度色带、RQD 折线、分段标注；A4/A3 分页打印与 SVG/PNG 导出',
  },
  {
    key: 'stats',
    label: '统计',
    icon: 'stats',
    group: '查看',
    topGroup: 'deliverables',
    hint: '当前孔的围岩类别与完整性占比、RQD 分布（按厚度加权）',
  },
  {
    key: 'report',
    label: '成果表',
    icon: 'report',
    group: '查看',
    topGroup: 'deliverables',
    hint: '一键出《钻孔围岩分类分段成果表》：本孔或全项目，A4 横向预览可打印，导出带占比与口径说明的三表 Excel',
  },
  {
    key: 'section',
    label: '剖面图',
    icon: 'section',
    group: '查看',
    topGroup: 'graphics',
    hint: '画一条剖面线，把沿线钻孔按里程与高程铺成剖面；地层界线由人工圈定，软件不做地层推断',
  },
  {
    key: 'settings',
    label: '设置',
    icon: 'settings',
    group: '配置',
    topGroup: 'settings',
    hint: '判据阈值与表 F.0.4 判定表、字号档位、附件与备份相关阈值',
  },
];

export const VIEW_ORDER: TabKey[] = VIEW_TABS.map((v) => v.key);

/** 视图 → 顶层组 的唯一归属（由每条 topGroup 派生，天然一致） */
export const TOP_OF: Record<TabKey, TopGroupKey> = VIEW_TABS.reduce(
  (acc, v) => ({ ...acc, [v.key]: v.topGroup }),
  {} as Record<TabKey, TopGroupKey>,
);

/** 组内子视图（顺序=VIEW_TABS 里的先后，第一个即该组默认页） */
export function subViews(top: TopGroupKey): ViewMeta[] {
  return VIEW_TABS.filter((v) => v.topGroup === top);
}

/** 点顶层页签落哪：该组第一个视图 */
export function defaultViewOf(top: TopGroupKey): TabKey {
  const first = subViews(top)[0];
  if (!first) throw new Error(`顶层组「${top}」没有成员视图——九键归属漏了`);
  return first.key;
}

export function viewMeta(key: TabKey): ViewMeta {
  const hit = VIEW_TABS.find((v) => v.key === key);
  if (hit == null) throw new Error(`未知视图 ${key}`);
  return hit;
}

/** 「视图」菜单的分组（菜单渲染时按组之间插分隔线） */
export const VIEW_MENU_GROUPS: { group: ViewMeta['group']; items: ViewMeta[] }[] = (
  ['录入', '查看', '配置'] as ViewMeta['group'][]
)
  .map((group) => ({ group, items: VIEW_TABS.filter((v) => v.group === group) }))
  .filter((g) => g.items.length > 0);
