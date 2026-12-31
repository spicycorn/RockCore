/**
 * 界面口径守卫用例（计划 12·S3/S5/S6 的机器判据）。
 *
 * 界面改动最难测，但有一类东西确实能机检：**约定**。这里守住三条：
 * ① 字号档位的解析与落点口径（空串不能变成"零号字"、必须落到 CSS 变量而不是某个组件 state）；
 * ② 视图只有一份定义（标签页、视图菜单、Ctrl+1..9 同源，不会出现"菜单里有、标签页没有"）；
 * ③ 状态色/视图状态的语义映射不自相矛盾（同一件事在徽标、表格行、标签页上必须是同一个词）。
 * CSS 令牌是否真的存在、界面里是否混进像素字号，交给 scripts/check-consistency.mjs 机检
 * （vitest 里 import.meta.glob 读 .css 拿到的是空串，读不到就别假装读到了）。
 * 读源码原文用 Vite 的 import.meta.glob(?raw)：本项目没装 @types/node，别用 node:fs。
 */

import { describe, expect, it } from 'vitest';
import { hasIcon, ICON_NAMES } from '../../components/icons';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_PRESETS,
  STATUS_TONE_LABEL,
  fontScaleLabel,
  fontScaleVars,
  parseFontScale,
  statusToneVar,
  suggestFontScaleForDevicePixelRatio,
  toneForIssueLevel,
  toneForMissingFields,
  toneForTab,
} from '../theme';
import { TOP_OF, TOP_TABS, VIEW_MENU_GROUPS, VIEW_ORDER, VIEW_TABS, defaultViewOf, subViews, viewMeta } from '../views';

// glob 的键相对于本文件（如 '../store/app.ts'），所以按后缀取，且要求唯一命中
const sources = import.meta.glob('../../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

function pick(suffix: string): string {
  const keys = Object.keys(sources).filter((k) => k.endsWith(suffix));
  expect(keys, `按「${suffix}」应恰好命中一个文件，实际 ${keys.length} 个`).toHaveLength(1);
  const text = sources[keys[0]];
  expect(text.length, `${suffix} 读到了空内容（glob 写法有问题，别让它假绿）`).toBeGreaterThan(20);
  return text;
}

/**
 * 视图拆出分件目录后，「这个视图」= 主文件 + 它的分件（目录后缀以 / 结尾）。
 * 守卫判的是整个视图的写法，只盯主文件会因为内容搬家而假红。
 */
function pickView(...needles: string[]): string {
  const hit = new Set<string>();
  for (const n of needles) {
    for (const k of Object.keys(sources)) if (n.endsWith('/') ? k.includes(n) : k.endsWith(n)) hit.add(k);
  }
  expect([...hit], `按「${needles.join(' + ')}」一个文件都没命中，守卫会假绿`).not.toHaveLength(0);
  const text = [...hit].map((k) => sources[k]).join('\n');
  expect(text.length, `${needles.join(' + ')} 读到了空内容`).toBeGreaterThan(20);
  return text;
}

/** 拆过分件目录的视图；判据按「主文件 + 分件」整体判，只读主文件会因为内容搬家而假红或漏判 */
const PIECES: Record<string, string> = {
  'views/ColumnChartView.tsx': 'views/columnChart/',
  'views/SectionView.tsx': 'views/section/',
  'views/SegmentsView.tsx': 'views/segments/',
  'views/SettingsView.tsx': 'views/settings/',
  'views/Borehole3DView.tsx': 'views/borehole3d/',
};
const pickShell = (view: string): string => (PIECES[view] ? pickView(view, PIECES[view]) : pick(view));

describe('字号档位：接进了 store、设置页与 CSS 变量', () => {
  it('档位可往上调、含标准档，且手填上限只是防误输入不是业务上限', () => {
    const ratios = FONT_SCALE_PRESETS.map((p) => p.ratio);
    expect(ratios.length).toBeGreaterThanOrEqual(5);
    expect(ratios).toContain(DEFAULT_FONT_SCALE);
    expect([...ratios].sort((a, b) => a - b)).toEqual(ratios); // 递增，别做成乱序
    expect(ratios[ratios.length - 1]).toBeGreaterThanOrEqual(1.4); // 大字档真的存在
    expect(FONT_SCALE_MAX).toBeGreaterThanOrEqual(2);
    expect(FONT_SCALE_MIN).toBeLessThan(1);
  });

  it('空串/空白/非数字/越界一律回落标准，绝不能变成 0 号字', () => {
    expect(parseFontScale(null)).toBe(1);
    expect(parseFontScale('')).toBe(1);
    expect(parseFontScale('   ')).toBe(1);
    expect(parseFontScale('abc')).toBe(1);
    expect(parseFontScale('0')).toBe(1);
    expect(parseFontScale('-2')).toBe(1);
    expect(parseFontScale('999')).toBe(1);
    expect(parseFontScale(String(FONT_SCALE_MIN))).toBe(FONT_SCALE_MIN);
    expect(parseFontScale('1.075')).toBeCloseTo(1.08, 2); // 保留两位，别存出 1.0750000001
  });

  it('档位落到 CSS 变量，不是某个组件的私有 state', () => {
    expect(fontScaleVars(1.3)['--rc-font-scale']).toBe('1.3');
    expect(fontScaleVars(0)['--rc-font-scale']).toBe('1'); // 非法值也不会写出 0
    const store = pick('store/prefs.ts'); // 字号档位落在偏好切片：CSS 变量与偏好键都在那里
    expect(store).toContain('applyFontScale');
    expect(store).toContain('documentElement.style.setProperty');
    expect(store).toContain('FONT_SCALE_KEY');
    expect(store).toContain('setFontScale');
  });

  it('设置页有字号卡片（档位 + 手填 + 按屏幕建议），store 在启动时就应用档位', () => {
    const view = pickView('views/SettingsView.tsx', 'views/settings/'); // 字号卡拆进了 settings/
    expect(view).toContain('FontScaleCard');
    expect(view).toContain('FONT_SCALE_PRESETS');
    expect(view).toContain('setFontScale');
    expect(view).toContain('devicePixelRatio');
    const store = pick('store/app.ts');
    expect(store).toMatch(/init\(\)[\s\S]{0,600}getSetting\(db, FONT_SCALE_KEY\)/);
  });

  it('图表是 canvas，显式接了档位（否则界面字变大而图里字不变）', () => {
    // glob 的键相对本文件：src/lib/chart.ts 在这里是 '../chart.ts'，所以按文件名取
    const chart = pick('chart.ts');
    expect(chart).toContain('currentFontScale');
    expect(chart).toContain('--rc-font-scale');
    expect(chart).toContain('MutationObserver');
  });

  it('状态栏显示当前档位，用户能看见自己在哪一档', () => {
    expect(pick('App.tsx')).toContain('fontScaleLabel');
    expect(fontScaleLabel(1)).toContain('标准');
    expect(fontScaleLabel(1.23)).toContain('自定义');
  });

  it('按屏幕缩放给的建议值合理：125%/150% 不该反而变小', () => {
    expect(suggestFontScaleForDevicePixelRatio(1)).toBe(1);
    expect(suggestFontScaleForDevicePixelRatio(1.5)).toBeGreaterThanOrEqual(1);
    expect(suggestFontScaleForDevicePixelRatio(2)).toBeGreaterThan(1);
    expect(suggestFontScaleForDevicePixelRatio(Number.NaN)).toBe(1);
  });
});

// DSH 配置包必须一直随安装器进安装目录（用户裁定：随包放指定目录，绝不乱装）：
// tauri.conf 的 resources 条目与 bundle 三个文件，少哪个这里就红。
const conf =
  Object.values(
    import.meta.glob('../../../src-tauri/tauri.conf.json', { query: '?raw', import: 'default', eager: true }) as Record<
      string,
      string
    >,
  )[0] ?? '';
const bundle = import.meta.glob('../../../src-tauri/resources/mcp-dsh-bundle/*', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const hooksNsh =
  Object.values(
    import.meta.glob('../../../src-tauri/windows/hooks.nsh', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>,
  )[0] ?? '';
const dataRs =
  Object.values(
    import.meta.glob('../../../src-tauri/src/data.rs', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>,
  )[0] ?? '';

describe('随包 DSH 配置包（mcp-dsh-bundle）', () => {
  it('tauri.conf 的 resources 带着 bundle 目录，且三个文件都在仓库里', () => {
    expect(conf).toContain('resources/mcp-dsh-bundle/**/*');
    const names = Object.keys(bundle).map((k) => k.split('/').pop());
    for (const need of ['package.json', 'cordis.patch.yml', 'README.md']) {
      expect(names, `bundle 缺 ${need}`).toContain(need);
    }
  });
  it('patch 与说明书同口径：stdio + 装机位 exe + mcp --stdio', () => {
    const yml = Object.values(bundle).find((v) => v.includes('serverName')) ?? '';
    expect(yml).toContain('serverName: rockcore');
    expect(yml).toContain('transport: stdio');
    expect(yml).toContain('rockcore.exe');
  });
  it('hooks.nsh 安装时重写配置包的行序列与模板逐行一致（唯一差异 $INSTDIR 顶替占位）', () => {
    // 安装目录由用户自选，配置包里的 exe 路径只能在安装那一刻写实（hooks.nsh POSTINSTALL）。
    // 这里锁"安装器写的"与"仓库模板"逐行对应：任何一侧单独改动（措辞/顺序/漏行）都会红。
    const yml = Object.values(bundle).find((v) => v.includes('serverName')) ?? '';
    const want = yml
      .replace(/\r/g, '')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => l.replaceAll('<安装目录>', '$INSTDIR'));
    const start = hooksNsh.indexOf('cordis.patch.yml" w');
    expect(start, 'hooks.nsh 里找不到配置包重写段').toBeGreaterThan(-1);
    const seg = hooksNsh.slice(start, hooksNsh.indexOf('FileClose', start));
    // 注：匹配的是文件里的字面 "$\r$\n"（NSIS 换行常量），所以正则里反斜杠本身要再转义
    const writes = [...seg.matchAll(/FileWrite \$0 "(.*)\$\\r\$\\n"/g)].map((m) => m[1]);
    expect(writes).toEqual(want);
  });
  it('卸载清单覆盖全部运行期目录（data.rs 白名单目录项+code-snapshots+evolve-runtime，任一侧漂移必红）', () => {
    // 用户实测卸载有残留：热更工作副本 evolve-runtime 不在卸载清单=删不净。
    // 这里把"自家运行期会造的目录"钉成一个口径：数据根白名单（data.rs）∪ 热更专属目录，
    // hooks.nsh 的 POSTUNINSTALL 必须每一项都 RMDir；新增产物目录漏登记立刻红。
    const dirs = new Set(['code-snapshots', 'evolve-runtime']);
    const block = dataRs.slice(dataRs.indexOf('MIGRATE_WHITELIST'), dataRs.indexOf('];'));
    for (const m of block.matchAll(/"([A-Za-z0-9-]+)"/g)) if (!m[1].includes('.')) dirs.add(m[1]);
    expect(dirs.size).toBeGreaterThanOrEqual(7); // 防空转：白名单被动过少到离谱也算红
    const post = hooksNsh.slice(hooksNsh.indexOf('NSIS_HOOK_POSTUNINSTALL'));
    for (const d of dirs) {
      expect(post, `卸载清单缺 $INSTDIR\\${d}——新增产物目录必须同步登记`).toContain(`"$INSTDIR\\${d}"`);
    }
    // 卸载前必须先停自家进程（mcp 子进程占文件导致删失败也是残留根因之一）
    const pre = hooksNsh.slice(hooksNsh.indexOf('NSIS_HOOK_PREUNINSTALL'));
    expect(pre).toMatch(/taskkill \/IM RockCore\.exe/);
  });
});

describe('视图页签只有一份定义（导入改按钮后：八个视图）', () => {
  it('视图、顺序稳定、分组齐全且菜单不缺页', () => {
    // 柱状图（chart）排在三维模型（column）之后：两个都是"查看"，顺序即 Ctrl+数字 的顺序
    expect(VIEW_TABS).toHaveLength(9);
    expect(VIEW_ORDER).toEqual([
      'runs',
      'segments',
      'column',
      'chart',
      'stats',
      'report',
      'section',
      'settings',
      'manual',
    ]);
    expect(VIEW_TABS.map((v) => viewMeta(v.key).key)).toEqual(VIEW_ORDER);
    expect(VIEW_MENU_GROUPS.map((g) => g.group)).toEqual(['查看', '配置']);
    expect(VIEW_MENU_GROUPS.reduce((n, g) => n + g.items.length, 0)).toBe(9);
  });

  it('每个视图都有图标、够长的说明与分组，图标真的存在', () => {
    for (const v of VIEW_TABS) {
      expect(v.label.length).toBeGreaterThan(0);
      expect(v.hint.length).toBeGreaterThan(10);
      expect(hasIcon(v.icon)).toBe(true);
    }
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(VIEW_TABS.length);
    expect(hasIcon('不存在的图标' as never)).toBe(false);
  });

  it('组页签合并：每个键有唯一归属、组组有默认页、视图一个不丢（导入改按钮不丢功能——见 mcpContract 的 import 映射用例）', () => {
    // 顶部四组（顺序即顶部页签顺序）
    expect(TOP_TABS.map((t) => t.key)).toEqual(['data', 'graphics', 'deliverables', 'settings']);
    // 视图键 → 组归属：全部有、恰好 4 组
    for (const v of VIEW_TABS) expect(TOP_OF[v.key]).toBeTruthy();
    expect(new Set(VIEW_TABS.map((v) => v.topGroup)).size).toBe(4);
    // 每组非空、默认子视图=组内第一个；组内成员的归属必须真的指向本组
    for (const t of TOP_TABS) {
      const subs = subViews(t.key);
      expect(subs.length).toBeGreaterThan(0);
      expect(defaultViewOf(t.key)).toBe(subs[0].key);
      for (const s of subs) expect(s.topGroup).toBe(t.key);
    }
    // 键在组并集里一个都不能丢（合并≠删除）
    expect(TOP_TABS.reduce((n, t) => n + subViews(t.key).length, 0)).toBe(9);
    // 顶层组的图标/名称/说明也得齐（顶部页签是给人看的，不是内部占位）
    for (const t of TOP_TABS) {
      expect(hasIcon(t.icon)).toBe(true);
      expect(t.hint.length).toBeGreaterThan(10);
      expect(t.label.length).toBeGreaterThan(0);
    }
  });

  it('App 从这份元数据渲染标签页与菜单，不再各处内联六元组', () => {
    const app = pick('App.tsx');
    expect(app).toContain("from './lib/views'");
    // 顶层必须渲染 TOP_TABS 五组，且存在组内子条（subViews 渲染）——
    // 少任何一层都红：回退成九签（合并丢失）或子条没了（视图不可达）都钉得住
    expect(app).toMatch(/items=\{TOP_TABS\.map/);
    expect(app).toMatch(/subViews\(/);
    expect(app).toContain('VIEW_MENU_GROUPS');
    expect(app).not.toMatch(/\{\s*key:\s*'import',\s*label:\s*'导入'\s*\}/); // 旧的内联写法不许回来
    expect(app).toMatch(/\/\^\[1-9\]\$\//); // Ctrl+1..9 与标签页顺序同源
  });

  it('侧栏可折叠（窄屏与 150% 缩放下把树收起来），偏好记在 localStorage', () => {
    const store = pick('store/prefs.ts');
    expect(store).toContain('sidebarCollapsed');
    expect(store).toContain('toggleSidebar');
    expect(store).toContain('rockcore.sidebarCollapsed'); // 键名写死，换机不丢
    const app = pick('App.tsx');
    expect(app).toContain('toggleSidebar');
    expect(app).toContain('sidebarCollapsed ?');
  });

  it('项目树不再用 emoji 当图标（换成线描图标才能跟随字号档位与状态色）', () => {
    const sidebar = pick('components/Sidebar.tsx');
    expect(sidebar).toContain("from './icons'");
    expect(sidebar).toContain('<Icon name="project"');
    expect(sidebar).toContain('<Icon name="borehole"');
    expect(sidebar).not.toMatch(/[\u{1F4C1}\u{1F5C0}-\u{1F5C3}]/u);
  });
});

describe('状态色语义：同一件事在徽标、行、标签页上是同一个词', () => {
  it('TS 侧只引用 CSS 变量，不在代码里写死 hex', () => {
    expect(statusToneVar('block')).toBe('var(--color-state-block)');
    expect(statusToneVar('warn')).toBe('var(--color-state-warn)');
    expect(statusToneVar('idle')).toBe('var(--color-state-idle)');
  });

  it('问题级别 / 缺项 / 视图状态的映射不打架', () => {
    expect(toneForIssueLevel('阻断')).toBe('block');
    expect(toneForIssueLevel('警告')).toBe('warn');
    expect(toneForIssueLevel('说明')).toBe('info');
    expect(toneForIssueLevel('error')).toBe('block');
    expect(toneForMissingFields(0)).toBe('ok');
    expect(toneForMissingFields(2)).toBe('warn');
    expect(toneForMissingFields(2, true)).toBe('block');
    expect(toneForTab({ hasBorehole: false, loading: false })).toBe('idle');
    expect(toneForTab({ hasBorehole: true, loading: false })).toBe('ok');
    expect(toneForTab({ hasBorehole: true, loading: true })).toBe('info');
  });

  it('每个状态都有中文说法（标签页圆点的悬停提示要用，不能漏一个显示 undefined）', () => {
    for (const tone of ['idle', 'info', 'ok', 'warn', 'block'] as const) {
      expect((STATUS_TONE_LABEL[tone] ?? '').length).toBeGreaterThan(1);
    }
    expect(pick('components/ui.tsx')).toContain('statusToneVar');
    expect(pick('components/ui.tsx')).toContain('STATUS_TONE_LABEL');
  });

  it('视图里的成段红黄提示已换成状态令牌类，不再手写 bg-red-50 / bg-amber-50', () => {
    // 这类硬编码色不会报错，只会让"浅灰工程风"慢慢退化成满屏报警色，所以机检住
    for (const suffix of [
      'views/SegmentsView.tsx',
      'components/ImportFlow.tsx',
      'views/ColumnChartView.tsx',
      'views/ReportView.tsx',
      'views/SectionView.tsx',
    ]) {
      const text = pickShell(suffix);
      expect(text).not.toMatch(/bg-red-50|bg-amber-50|border-red-300|border-amber-(2|3)00/);
    }
    // 柱状图、成果表、剖面图走同一套外壳约定（工具条 + 软件内提示条 + 空态引导），不允许自成一套观感
    for (const view of ['views/ColumnChartView.tsx', 'views/ReportView.tsx', 'views/SectionView.tsx']) {
      expect(pickShell(view)).toContain('rc-toolbar');
      expect(pickShell(view)).toContain('Banner');
      expect(pickShell(view)).toContain('EmptyState');
    }
    // 成果表不许开"缩放为一页宽"（列多压一页字会糊），也不许逐孔查分段（N+1）
    expect(pick('views/ReportView.tsx')).toContain('listProjectSegments');
    expect(pick('engine/reportExport.ts')).not.toMatch(/fitToPage:\s*true/);
    // 剖面图：不许逐孔查分段；"不做地层推断"这句必须真的写在界面上，而不只是注释里
    expect(pick('views/SectionView.tsx')).toContain('listProjectSegments');
    expect(pickView('views/SectionView.tsx', 'views/section/')).toContain('人工圈定');
    expect(pick('engine/sectionModel.ts')).not.toMatch(/插值补|补一段|interp/);
    expect(pick('views/SegmentsView.tsx')).toContain('Banner');
    expect(pick('views/SegmentsView.tsx')).toContain('Flag');
    expect(pick('components/ImportFlow.tsx')).toContain('rc-notice');
    expect(pick('views/Borehole3DView.tsx')).toContain('rc-toolbar');
    expect(pickView('views/SettingsView.tsx', 'views/settings/')).toContain('rc-card');
  });
});

describe('设置页四分区（PLAN-my4zpslg）', () => {
  const count = (s: string, re: RegExp) => (s.match(re) || []).length;

  it('四卡各归其位且只渲染一次；判定两段的正文真的在搬入的文件里', () => {
    const sv = pick('views/SettingsView.tsx');
    const js = pick('settings/JudgmentSections.tsx');
    // 导航四项齐
    for (const t of ['显示', '数据', 'AI 接入', '判定']) expect(sv).toContain(t);
    // 每张卡恰好出现一次（丢卡=功能消失，双卡=行为分裂，都红）
    expect(count(sv, /<FontScaleCard \/>/g)).toBe(1);
    expect(count(sv, /<DataCard \/>/g)).toBe(1);
    expect(count(sv, /<AiAccessCard \/>/g)).toBe(1);
    expect(count(sv, /<JudgmentSections\b/g)).toBe(1);
    expect(count(sv, /<F02ProfilesSection\b/g)).toBe(1);
    // 每张卡必须在某个分区的条件渲染里（防"挂在分区外永远显示"或整体丢失）
    expect(sv).toContain("{section === 'display' && <FontScaleCard />}");
    expect(sv).toContain("{section === 'data' && <DataCard />}");
    expect(sv).toContain("{section === 'ai' && <AiAccessCard />}");
    expect(sv).toContain("{section === 'judge' && (");
    // 判定两段的正文：在搬入的文件里、且主文件不再内联
    expect(js).toContain('洞轴线与岩层走向夹角阈值');
    expect(js).toContain('表 F.0.4 完整程度划分');
    expect(sv).not.toContain('洞轴线与岩层走向夹角阈值');
    // 保存链留在主组件（渲染层搬走≠通路搬走）
    expect(sv).toContain('applyConfig');
    expect(sv).toContain("key.toLowerCase() === 's'");
  });

  it('重算询问对话框挂在分区条件之外——切分区不许把弹窗卸掉', () => {
    const sv = pick('views/SettingsView.tsx');
    expect(count(sv, /<RegradePromptDialog\b/g)).toBe(1);
    const judgeOpen = sv.indexOf("{section === 'judge' && (");
    expect(judgeOpen).toBeGreaterThan(-1);
    // 闭合定位必须行尾无关：Windows CI 检出 .tsx 为 CRLF，字面 '\n' 锚必炸（GitHub 红实证）。
    const judgeTail = /<\/>\s*\)\s*\}/.exec(sv.slice(judgeOpen));
    if (!judgeTail) throw new Error('找不到判定分区闭合——结构若变了，改这行但保持行尾无关');
    const judgeClose = judgeOpen + judgeTail.index;
    const dialog = sv.indexOf('<RegradePromptDialog');
    expect(dialog).toBeGreaterThan(judgeClose); // 必须在判定分区的闭合之后
  });
});
