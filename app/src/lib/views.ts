/**
 * 视图导航元数据的唯一来源：标签页、视图菜单、面包屑都从这里取，不在各处手写第二份。
 *
 * 顶部一排按"同类合并"显示，组内用子标签条切换。三条铁律：
 * ① VIEW_TABS 的键与顺序是 Ctrl+数字 与 MCP ui_navigate 的契约真源，改动必须同步演练 KEYS 与守卫；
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
  /** 顶层页签归属：每个视图恰好属于一组 */
  topGroup: TopGroupKey;
}

/** 顶层组的键（顺序即顶部页签顺序） */
export type TopGroupKey = 'data' | 'deliverables' | 'settings';

export interface TopTabMeta {
  key: TopGroupKey;
  label: string;
  icon: IconName;
  hint: string;
}

/** 顶部一排：数据｜统计与成果｜设置（导入走左栏按钮） */
export const TOP_TABS: TopTabMeta[] = [
  { key: 'data', label: '数据', icon: 'runs', hint: '回次明细（只读追数）与分段围岩分类（编辑重算）' },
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

/** 顺序即标签页顺序 = Ctrl+数字 的顺序 */
export const VIEW_TABS: ViewMeta[] = [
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
    key: 'settings',
    label: '设置',
    icon: 'settings',
    group: '配置',
    topGroup: 'settings',
    hint: '判据阈值与表 F.0.4 判定表、字号档位、附件与备份相关阈值',
  },
  {
    key: 'manual',
    label: '说明书',
    icon: 'manual',
    group: '配置',
    topGroup: 'settings',
    hint: '内置使用说明书：快速上手、现场导入、判定、成果表、备份、AI 接入与常见问题',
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
  if (!first) throw new Error(`顶层组「${top}」没有成员视图——键归属漏了`);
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
