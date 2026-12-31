/**
 * 界面状态与导航、显示偏好（人看得见摸得着的那部分）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { invoke } from '@tauri-apps/api/core';
import { useApp } from '../../store/app';
import { REPORT_ROWS_PER_PAGE_KEY, parseReportRowsPerPage } from '../../engine/reportModel';
import { setSetting } from '../../db/repos';
import { SECTION_RADIUS_KEY, parseSectionRadius } from '../../engine/sectionModel';
import { STATS_HINT_HOLES_KEY, parseHintHoles } from '../../engine/statsModel';
import { VIEW_ORDER } from '../views';
import { num, obj, str } from './support';
import type { ControlOp } from './types';

/** 只把对 agent 有用的当前状态吐出去，别倒整个 store */
export function snapshot() {
  const s = useApp.getState();
  return {
    ready: s.ready,
    initError: s.initError,
    activeTab: s.activeTab,
    projectId: s.projectId,
    boreholeId: s.boreholeId,
    profileLineId: s.profileLineId,
    busy: s.busy,
    dataLoading: s.dataLoading,
    projects: s.projects.length,
    boreholes: s.boreholes.length,
    segments: s.segments.length,
    profileLines: s.profileLines.length,
    fontScale: s.fontScale,
    dbStatus: s.dbStatus
      ? {
          dbPath: s.dbStatus.dbPath,
          holes: s.dbStatus.holes,
          segments: s.dbStatus.segments,
          lastBackupAt: s.dbStatus.lastBackupAt,
        }
      : null,
  };
}

/**
 * 界面偏好写入：白名单 + **界面同款解析函数**校验后才落库。
 *
 * 红线（有意为之，别"顺手"扩大白名单）：
 * - 判定阈值、判级表 F.0.4、F0.2 定名规则**不在白名单里**，本函数一律拒绝；
 * - store 的 `applyConfig()` 会把**含阈值的整个规格配置**写库，所以它绝不能被注册成 MCP 工具，
 *   否则等于给 agent 一个改判定口径的后门。
 */
export async function updatePref(key: string, value: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  const raw = String(value);
  switch (key) {
    case 'reportRowsPerPage': {
      const v = parseReportRowsPerPage(raw);
      await setSetting(s.db, REPORT_ROWS_PER_PAGE_KEY, String(v));
      return { key, value: v };
    }
    case 'sectionRadius': {
      const v = parseSectionRadius(raw);
      await setSetting(s.db, SECTION_RADIUS_KEY, String(v));
      return { key, value: v };
    }
    case 'statsHintHoles': {
      const v = parseHintHoles(raw);
      const n = Array.isArray(v) ? v.length : Number(v);
      await setSetting(s.db, STATS_HINT_HOLES_KEY, String(n));
      return { key, value: n };
    }
    default:
      // 白名单外一律拒绝：不给"顺手改口径"留任何口子
      throw new Error(
        `E_READONLY_SETTING｜不允许写入的设置键：${key}。判定阈值、判级表 F.0.4、F0.2 定名规则只读，任何权限档都改不动`,
      );
  }
}

export const UI_OPS: ControlOp[] = [
  {
    name: 'ui_state',
    description:
      '读取界面当前状态：权限档、页签、当前项目/钻孔/剖面线、是否忙碌、库与备份概况。控制类调用后用它的回读证明生效。说法：「现在界面上停在哪个孔」「刚才那步生效了吗」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      const pol = (await invoke('policy_get')) as { mode?: string } | undefined;
      return { ...snapshot(), mode: pol?.mode ?? 'read' };
    },
  },

  {
    name: 'ui_navigate',
    description:
      '切换主视图。说法：「切到分段界面」「打开三维」「跳到报表」。view 取值：' +
      'runs＝回次、segments＝分段、column＝三维模型/平面、chart＝柱状图、stats＝统计、' +
      'report＝成果报表、section＝剖面图、settings＝设置、manual＝内置说明书。' +
      '注意 column 是三维、chart 才是柱状图，别搞反；import 保留为兼容别名＝直接打开导入文件选择',
    inputSchema: obj({ view: str('目标视图名') }, ['view']),
    requiredMode: 'read',
    run: async ({ view }: { view: string }) => {
      const key = String(view);
      if (key === 'import') {
        // 导入已不是页签（重测 Q1=A）：老调用方语义保留——直接开导入流程的文件选择
        const { startImport } = await import('../../components/ImportFlow');
        startImport();
        return { opened: 'import-flow', note: '导入不再是页签：已直接打开导入流程（选文件窗口），不是切换视图' };
      }
      // 取值必须校验：写错视图名时 setTab 不会报错，只会安静地什么都不切，
      // 于是 agent 以为切过去了、后面导出的却是别的视图
      if (!(VIEW_ORDER as readonly string[]).includes(key)) {
        throw new Error(`未知视图「${key}」；可用取值：${VIEW_ORDER.join(' | ')}`);
      }
      useApp.getState().setTab(key as never);
      return { activeTab: useApp.getState().activeTab };
    },
  },

  {
    name: 'prefs_update',
    description:
      '改一个**界面偏好**（不是判定口径）。key 只接受这三项：reportRowsPerPage＝报表每页段数；' +
      'sectionRadius＝剖面里孔的显示半径 m；statsHintHoles＝统计页提示用几个孔。' +
      '值会按界面同一套解析函数校验后才落库。**判定阈值、判级表、F0.2 规则一律改不动**（不在白名单里，服务端直接拒绝）。说法：「报表每页改成 30 段」',
    inputSchema: obj(
      {
        key: {
          type: 'string',
          enum: ['reportRowsPerPage', 'sectionRadius', 'statsHintHoles'],
          description: '偏好名（白名单，别的键一律拒绝）',
        },
        value: { type: ['string', 'number'], description: '新值；按界面同款解析函数校验' },
      },
      ['key', 'value'],
    ),
    // 写的是库里的设置，所以按写类对待：需要 data 档且本会话已有成功备份（服务端判定）
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      key,
      value,
    }: {
      key: 'reportRowsPerPage' | 'sectionRadius' | 'statsHintHoles';
      value: string | number;
    }) => updatePref(String(key), value),
  },

  {
    name: 'settings_font_scale',
    description:
      '改界面字号档位（比例值，与设置页那排按钮一致）。说法：「字体调大一号」。判定阈值与判级表不在此列、也改不动',
    inputSchema: obj({ ratio: num('字号比例') }, ['ratio']),
    requiredMode: 'read',
    run: async ({ ratio }: { ratio: number }) => {
      await useApp.getState().setFontScale(ratio);
      return { fontScale: useApp.getState().fontScale };
    },
  },
];
