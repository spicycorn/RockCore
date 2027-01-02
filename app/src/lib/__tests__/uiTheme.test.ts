/**
 * 界面口径守卫用例。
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
/**
 * 外壳样式：glob 只收 ts/tsx，而 vitest 默认不解析 CSS（直接 import 拿到的是空串），
 * 所以按原文读一次 styles.css——视觉规则判的就是这个文件本身。
 */
type NodeFsLike = { readFileSync(path: string, encoding: string): string };
type NodeUrlLike = { fileURLToPath(url: string | URL): string };
const shellCss = (async () => {
  const fsMod = (await import('node:' + 'fs')) as unknown as NodeFsLike;
  const urlMod = (await import('node:' + 'url')) as unknown as NodeUrlLike;
  return fsMod.readFileSync(urlMod.fileURLToPath(new URL('../../styles.css', import.meta.url)), 'utf8');
})();
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_PRESETS,
  STATUS_TONE_LABEL,
  fontScaleLabel,
  fontScaleVars,
  parseFontScale,
  suggestFontScaleForDevicePixelRatio,
  toneForIssueLevel,
  toneForMissingFields,
} from '../theme';
import { NAV_ALIASES, NAV_KEY_MAX, VIEW_ORDER, VIEW_TABS, navKeyNumber, resolveNav, viewMeta } from '../views';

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
  'views/SegmentsView.tsx': 'views/segments/',
  'views/SettingsView.tsx': 'views/settings/',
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

  it('顶栏显示当前档位，用户能看见自己在哪一档', () => {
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

// DSH 插件包必须一直随安装器进安装目录（用户裁定：随包放指定目录，绝不乱装）：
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

describe('随包 DSH 插件包（mcp-dsh-bundle）', () => {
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
  it('hooks.nsh 安装时重写插件包的行序列与模板逐行一致（唯一差异 $INSTDIR 顶替占位）', () => {
    // 安装目录由用户自选，插件包里的 exe 路径只能在安装那一刻写实（hooks.nsh POSTINSTALL）。
    // 这里锁"安装器写的"与"仓库模板"逐行对应：任何一侧单独改动（措辞/顺序/漏行）都会红。
    const yml = Object.values(bundle).find((v) => v.includes('serverName')) ?? '';
    const want = yml
      .replace(/\r/g, '')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => l.replaceAll('<安装目录>', '$INSTDIR'));
    const start = hooksNsh.indexOf('cordis.patch.yml" w');
    expect(start, 'hooks.nsh 里找不到插件包重写段').toBeGreaterThan(-1);
    const seg = hooksNsh.slice(start, hooksNsh.indexOf('FileClose', start));
    // 注：匹配的是文件里的字面 "$\r$\n"（NSIS 换行常量），所以正则里反斜杠本身要再转义
    const writes = [...seg.matchAll(/FileWrite \$0 "(.*)\$\\r\$\\n"/g)].map((m) => m[1]);
    expect(writes).toEqual(want);
  });
  it('卸载清单清掉现行与历版造过的每一个运行期目录（任一侧漂移必红）', () => {
    // 卸载只删自家产物，但"自家产物"有两个来源：现行数据根白名单（data.rs），以及历版
    // 造过、现在不再造的目录——从旧版升级上来的机器上它们还在，漏一项就是卸载后留残留。
    // hooks.nsh 的 POSTUNINSTALL 必须每一项都 RMDir；新增产物目录漏登记立刻红。
    const dirs = new Set(['web', 'web-backups', 'mcp-snapshots', 'code-snapshots', 'evolve-runtime']);
    const block = dataRs.slice(dataRs.indexOf('MIGRATE_WHITELIST'), dataRs.indexOf('];'));
    for (const m of block.matchAll(/"([A-Za-z0-9-]+)"/g)) if (!m[1].includes('.')) dirs.add(m[1]);
    expect(dirs.size).toBeGreaterThanOrEqual(7); // 防空转：两项来源都被动过少到离谱也算红
    const post = hooksNsh.slice(hooksNsh.indexOf('NSIS_HOOK_POSTUNINSTALL'));
    for (const d of dirs) {
      expect(post, `卸载清单缺 $INSTDIR\\${d}——新增产物目录必须同步登记`).toContain(`"$INSTDIR\\${d}"`);
    }
    // 卸载前必须先停自家进程（mcp 子进程占文件导致删失败也是残留根因之一）
    const pre = hooksNsh.slice(hooksNsh.indexOf('NSIS_HOOK_PREUNINSTALL'));
    expect(pre).toMatch(/taskkill \/IM RockCore\.exe/);
  });
});

describe('一层导航：图标条只有一份定义（六个页）', () => {
  it('六页与顺序就是 Ctrl+数字 的契约，加减一页都得改这里', () => {
    expect(VIEW_ORDER).toEqual(['import', 'runs', 'segments', 'results', 'settings', 'manual']);
    expect(VIEW_TABS).toHaveLength(6);
    expect(NAV_KEY_MAX).toBe(6);
    expect(VIEW_TABS.map((v) => viewMeta(v.key).key)).toEqual(VIEW_ORDER);
    VIEW_TABS.forEach((v, i) => expect(navKeyNumber(v.key)).toBe(i + 1));
  });

  it('每页都有真图标与一句话说明：图标条只有图标，认页全靠悬停说明', () => {
    for (const v of VIEW_TABS) {
      expect(v.label.length).toBeGreaterThan(0);
      expect(v.hint.length).toBeGreaterThan(10);
      expect(hasIcon(v.icon)).toBe(true);
    }
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(VIEW_TABS.length);
    expect(hasIcon('不存在的图标' as never)).toBe(false);
    // 图件功能退出后留下的三个图标不许被谁"顺手"接回去用（有名字就有僵尸）
    for (const dead of ['model3d', 'chart', 'section']) expect(hasIcon(dead as never)).toBe(false);
  });

  it('老键 stats / report 落到「成果」页；认不出的键交回调用方报错，不安静切页', () => {
    expect(resolveNav('stats')).toEqual({ key: 'results', viaAlias: true });
    expect(resolveNav('report')).toEqual({ key: 'results', viaAlias: true });
    expect(resolveNav('segments')).toEqual({ key: 'segments', viaAlias: false });
    expect(resolveNav('column')).toBeNull(); // 已退出的图件页不许因为"名字像"就复活
    expect(resolveNav('')).toBeNull();
    expect(Object.keys(NAV_ALIASES).sort()).toEqual(['report', 'stats']);
  });

  it('外壳只从这份元数据渲染图标条；菜单、组页签与组内子标签条都不许回来', () => {
    const app = pick('App.tsx');
    expect(app).toContain("from './lib/views'");
    expect(app).toMatch(/VIEW_TABS\.map/);
    expect(app).toContain('NAV_KEY_MAX');
    expect(app).toMatch(/\/\^\[1-9\]\$\//); // Ctrl+1..6 与图标条顺序同源
    for (const dead of ['VIEW_MENU_GROUPS', 'TOP_TABS', 'subViews(', 'defaultViewOf(', '<Tabs']) {
      expect(app, `三层导航的「${dead}」不许回来`).not.toContain(dead);
    }
    for (const menu of ['>文件<', '>视图<', '>帮助<']) expect(app, `菜单「${menu}」不许回来`).not.toContain(menu);
    // 底栏只在做长事时出现：常驻那条灰边没人看，却永远占着高度
    expect(app).toMatch(/tasks\.length > 0 &&/);
    expect(app).toMatch(/className="rc-rail"/);
    expect(pick('components/Sidebar.tsx')).toContain('rc-tree');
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

describe('说明书页：章节标签横排在顶部，正文吃满宽度', () => {
  it('不许再把目录竖成一列吃掉整块宽度', () => {
    const view = pickShell('views/ManualView.tsx');
    // 竖排的形态是「固定窄栏 + 右侧描边」；横排用不了这一套
    expect(view, '说明书目录又变回左侧竖栏了').not.toMatch(/w-40|border-r/);
    expect(view).toContain('flex flex-wrap');
  });

  it('分栏正文的引用与定义两头都在（谁删谁红，不留僵尸类名）', async () => {
    const view = pickShell('views/ManualView.tsx');
    const css = await shellCss;
    expect(view, '说明书正文没挂 .rc-manual-grid，会退回一栏到底').toContain('rc-manual-grid');
    expect(css, '.rc-manual-grid 的定义被删了，那个类名就是空引用').toContain('.rc-manual-grid');
    // 分栏口径：一栏下限 26rem（再窄就一行放不下几个字）+ 每节不许被拆到两栏
    expect(css).toContain('column-width: 26rem');
    expect(css).toContain('break-inside: avoid');
  });
});

describe('视觉规则里能机检的两条：每屏一个实心主按钮、界面无成段说明文字', () => {
  /** 六页各自的主文件；分件目录里的对话框是另一屏，不参与这一屏的计数 */
  const PAGES = [
    'components/ImportFlow.tsx',
    'views/RunStatsView.tsx',
    'views/SegmentsView.tsx',
    'views/StatsView.tsx',
    'views/ReportView.tsx',
    'views/SettingsView.tsx',
    'views/ManualView.tsx',
  ];

  it('一屏最多一个实心主按钮（互斥的空态引导不算第二个）', () => {
    for (const f of PAGES) {
      const text = pickShell(f);
      // 一个文件里可能还挂着确认对话框（那是另一屏），所以只数第一个 <AppDialog 之前的主页面部分
      const cut = text.indexOf('<AppDialog');
      const page = cut < 0 ? text : text.slice(0, cut);
      const primary = (page.match(/variant="primary"/g) ?? []).length;
      const emptyStates = (page.match(/<EmptyState/g) ?? []).length;
      expect(
        primary - emptyStates,
        `${f}：实心主按钮 ${primary} 个、空态 ${emptyStates} 个——一屏只能剩一个主操作`,
      ).toBeLessThanOrEqual(1);
    }
    // 成果页把统计与成果表并成一屏：交付动作在下半页，统计那半必须一个都不留
    expect(pick('views/StatsView.tsx')).not.toContain('variant="primary"');
  });

  it('界面里没有成段说明文字：一段 ≥120 字的正文一律进说明书', () => {
    // 判的是"两个标签之间的一整段中文"。title= / hint / toast / askConfirm 与说明书
    // 都不是这个形状——那些地方本来就该把话写清楚，不该算进界面正文。
    // 120 字是"成段"与"一两句现场提示"的分界：拆分／重算这类决策点前的两行说明留着，
    // 再长就必须挪进说明书。
    const offenders: string[] = [];
    for (const [name, text] of Object.entries(sources)) {
      if (!name.endsWith('.tsx') || name.includes('__tests__')) continue;
      if (!/(^|\/)(views|components)\//.test(name) && !name.endsWith('App.tsx')) continue;
      for (const m of text.matchAll(/>([^<>{}()=;]{119,})</g)) {
        const t = m[1].replace(/\s+/g, ' ').trim();
        if (t.length >= 120 && /[\u4e00-\u9fa5]/.test(t)) offenders.push(`${name}：${t.slice(0, 40)}…`);
      }
    }
    expect(offenders, `界面里出现成段说明文字，该搬进 manual/manual.ts：\n${offenders.join('\n')}`).toEqual([]);
  });

  it('字号只留 3 档：12 辅助 / 13 正文 / 14 表格与标题，谁加第四档就红', async () => {
    // 判的是小于 1rem 的"正文字号"；图标用 em 跟字号档位走，不在这条口径里。
    // 正则只取到数字部分（.75 / 0.75 两种写法归一），所以这里也不带 rem 后缀。
    const ALLOWED = new Set(['.75', '.8125', '.875']);
    const found = new Map<string, string[]>();
    const scan = (name: string, text: string): void => {
      for (const m of text.matchAll(/(?:text-\[|font-size:\s*)(0?\.\d+)rem/g)) {
        const v = m[1].startsWith('0.') ? m[1].slice(1) : m[1];
        if (ALLOWED.has(v)) continue;
        found.set(v, [...(found.get(v) ?? []), name]);
      }
    };
    for (const [name, text] of Object.entries(sources)) scan(name, text);
    scan('styles.css', await shellCss);
    expect(
      [...found.entries()],
      `出现了第四档字号：\n${[...found].map(([v, f]) => `${v} → ${f[0]}`).join('\n')}`,
    ).toEqual([]);
    // 三档本身都要真的在用，别让某一档变成写在纸上的空规则
    for (const px of ['.75rem', '.8125rem', '.875rem']) {
      expect(Object.values(sources).join('\n') + (await shellCss)).toContain(px);
    }
  });
});

describe('状态色语义：同一件事在徽标、行、状态图标上是同一个词', () => {
  it('状态色只有 styles.css 的 @theme 一个出处，组件里没有硬编码 hex', async () => {
    const css = await shellCss;
    expect(css.length, 'styles.css 没读到，这条守卫等于没跑').toBeGreaterThan(200);
    for (const tone of ['idle', 'info', 'ok', 'warn', 'block']) expect(css).toContain(`--color-state-${tone}:`);
    const ui = pick('components/ui.tsx');
    // 徽标与状态旗走类名 + CSS 变量；组件里出现 #rrggbb 就是第二套色
    expect(ui).toContain('rc-flag');
    expect(ui).not.toMatch(/#[0-9a-fA-F]{6}\b/);
  });

  it('问题级别 / 缺项的映射不打架（同一个词在任何地方都是同一个色档）', () => {
    expect(toneForIssueLevel('阻断')).toBe('block');
    expect(toneForIssueLevel('警告')).toBe('warn');
    expect(toneForIssueLevel('说明')).toBe('info');
    expect(toneForIssueLevel('error')).toBe('block');
    expect(toneForMissingFields(0)).toBe('ok');
    expect(toneForMissingFields(2)).toBe('warn');
    expect(toneForMissingFields(2, true)).toBe('block');
  });

  it('每个状态都有中文说法（状态旗的悬停提示要用，不能漏一个显示 undefined）', () => {
    for (const tone of ['idle', 'info', 'ok', 'warn', 'block'] as const) {
      expect((STATUS_TONE_LABEL[tone] ?? '').length).toBeGreaterThan(1);
    }
    expect(pick('components/ui.tsx')).toContain('STATUS_TONE_LABEL');
  });

  it('视图里的成段红黄提示已换成状态令牌类，不再手写 bg-red-50 / bg-amber-50', () => {
    // 这类硬编码色不会报错，只会让"浅灰工程风"慢慢退化成满屏报警色，所以机检住
    for (const suffix of ['views/SegmentsView.tsx', 'components/ImportFlow.tsx', 'views/ReportView.tsx']) {
      const text = pickShell(suffix);
      expect(text).not.toMatch(/bg-red-50|bg-amber-50|border-red-300|border-amber-(2|3)00/);
    }
    // 成果表走同一套外壳约定（工具条 + 软件内提示条 + 空态引导），不允许自成一套观感
    for (const view of ['views/ReportView.tsx']) {
      expect(pickShell(view)).toContain('rc-toolbar');
      expect(pickShell(view)).toContain('Banner');
      expect(pickShell(view)).toContain('EmptyState');
    }
    // 成果表不许开"缩放为一页宽"（列多压一页字会糊），也不许逐孔查分段（N+1）
    expect(pick('views/ReportView.tsx')).toContain('listProjectSegments');
    expect(pick('engine/reportExport.ts')).not.toMatch(/fitToPage:\s*true/);
    expect(pick('views/SegmentsView.tsx')).toContain('Banner');
    expect(pick('views/SegmentsView.tsx')).toContain('Flag');
    expect(pick('components/ImportFlow.tsx')).toContain('rc-notice');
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

  it('分区导航横排在顶部、内容不许被锁宽挡出一列空白', () => {
    const sv = pick('views/SettingsView.tsx');
    // 竖排的形态就是固定窄栏 + 竖排；横排用不了这一套（与说明书页同一个口径）
    expect(sv, '设置页导航又竖成一列了').not.toMatch(/w-28|flex flex-col gap-1/);
    expect(sv, '分区标签必须横排且窄窗口能换行').toContain('flex flex-wrap');
    expect(sv, '内容被 max-w-3xl 锁死，右侧又是一片空白').not.toContain('max-w-3xl');
    // 顶部标签要留在原地，滚动发生在内容那层——根容器必须是 rc-view + 内层 overflow-y-auto
    expect(sv, '根容器不是 rc-view，顶部标签会跟着滚走').toContain('className="rc-view"');
    expect(sv, '滚动没落到内容层（内层缺 overflow-y-auto）').toContain('flex-1 overflow-y-auto');
    // 那句"任何分区都生效"的说明属于说明书，不该悬在导航列里
    expect(sv, '这句该搬进说明书，不该留在设置页导航里').not.toContain('判定分区的 Ctrl+S');
    expect(pick('manual/manual.ts'), '说明书没接住这句，删了就没人知道了').toContain('设置页在哪个分区都一样');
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
