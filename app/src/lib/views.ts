/**
 * 视图导航元数据的唯一来源：左侧图标导航条、Ctrl+1..6、MCP 的 ui_navigate 都从这里取，
 * 不在任何地方手写第二份清单。
 *
 * 六页 = 导入 · 回次明细 · 分段 · 成果 · 设置 · 说明书。「成果」把占比统计与
 * 《围岩分类分段成果表》放在同一页（看占比和出表是同一件事的两步）。
 *
 * 两条铁律：
 * ① VIEW_TABS 的键与顺序是 Ctrl+数字 与 MCP ui_navigate 的契约真源，改顺序就是改快捷键；
 * ② 老调用方传来的旧键必须经 resolveNav 映射（stats/report 并到 results），
 *    不认的键一律由调用方抛错，不许安静地切到一个不存在的页。
 */

import type { IconName } from '../components/icons';
import type { TabKey } from '../store/app';

export interface ViewMeta {
  key: TabKey;
  /** 图标条下方的短名与悬停说明里显示的名字 */
  label: string;
  icon: IconName;
  /** 悬停说明：这一页能干什么，一句话说清 */
  hint: string;
}

/** 顺序即图标条顺序 = Ctrl+数字 的顺序（1 起） */
export const VIEW_TABS: ViewMeta[] = [
  {
    key: 'import',
    label: '导入',
    icon: 'import',
    hint: '选 xlsx 台账 → 逐行校验预览 → 提交入库；下面还留着最近提交过哪几个文件',
  },
  {
    key: 'runs',
    label: '回次明细',
    icon: 'runs',
    hint: '逐回次原始数据：段长、n、S、RQD、取芯率、碎屑量（只读，往回追数据用）',
  },
  {
    key: 'segments',
    label: '分段',
    icon: 'segments',
    hint: '逐段补齐表 F.0.2 参数，围岩类别实时重算，Ctrl+S 保存',
  },
  {
    key: 'results',
    label: '成果',
    icon: 'report',
    hint: '围岩类别与完整性占比、RQD 分布，接着往下是《围岩分类分段成果表》预览与导出',
  },
  {
    key: 'settings',
    label: '设置',
    icon: 'settings',
    hint: '判据阈值与表 F.0.4 判定表、字号档位、附件与备份阈值、AI 接入',
  },
  {
    key: 'manual',
    label: '说明书',
    icon: 'manual',
    hint: '内置使用说明书：快速上手、现场导入、判定、成果表、备份、AI 接入与常见问题',
  },
];

export const VIEW_ORDER: TabKey[] = VIEW_TABS.map((v) => v.key);

/** 旧键 → 现页：MCP 客户端里存下的老说法（stats / report）不该因为并页而失灵 */
export const NAV_ALIASES: Record<string, TabKey> = { stats: 'results', report: 'results' };

/** 把 ui_navigate 传来的视图名解析成真实页；认不出返回 null，由调用方报错点名 */
export function resolveNav(view: string): { key: TabKey; viaAlias: boolean } | null {
  const raw = String(view);
  const direct = VIEW_TABS.find((v) => v.key === raw);
  if (direct != null) return { key: direct.key, viaAlias: false };
  const alias = NAV_ALIASES[raw];
  if (alias != null) return { key: alias, viaAlias: true };
  return null;
}

/** Ctrl+数字 能按到第几页（守卫用它钉「菜单里有、快捷键按不出来」这类漏） */
export const NAV_KEY_MAX = VIEW_TABS.length;

/** 图标条上的序号提示：1 起；不在清单里返回 null */
export function navKeyNumber(key: TabKey): number | null {
  const i = VIEW_TABS.findIndex((v) => v.key === key);
  return i < 0 ? null : i + 1;
}

export function viewMeta(key: TabKey): ViewMeta {
  const hit = VIEW_TABS.find((v) => v.key === key);
  if (hit == null) throw new Error(`未知视图 ${key}`);
  return hit;
}
