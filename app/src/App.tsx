/**
 * 应用外壳：菜单栏 + 左侧树 + 右侧标签页 + 状态栏。
 * 菜单项与右键、快捷键共用同一批动作。
 */

import { lazy, Suspense, useEffect } from 'react';
import {
  ConfirmHost,
  ContextMenuHost,
  ProgressBar,
  SkeletonRows,
  Tabs,
  ToastHost,
  showContextMenu,
} from './components/ui';
import { Icon } from './components/icons';
import { clsx } from 'clsx';
import {
  TOP_OF,
  TOP_TABS,
  VIEW_MENU_GROUPS,
  VIEW_TABS,
  defaultViewOf,
  subViews,
  viewMeta,
  type TopGroupKey,
} from './lib/views';
import { fontScaleLabel, toneForTab } from './lib/theme';
import { canCancelTask, taskPercent, type ProgressTask } from './engine/perfUtils';
import { Sidebar } from './components/Sidebar';
import { ImportFlowHost, startImport, useGlobalDrop } from './components/ImportFlow';

// ── 视图全部懒加载（计划 14·S3）───────────────────────────────────────────
// 九个视图原本全在首屏 chunk 里，连带把 three（三维）、echarts（图表）、exceljs（读写表）
// 一起拖下来，产物是一个 2.6MB 的单体。改成懒加载后：首屏只下载外壳 + 当前视图，
// 重组件切到那个视图才拉；配合 vite.config.ts 的 manualChunks，浏览器缓存也才有效
// （改业务代码不会让用户重下一遍 three）。
// fallback 必须是骨架屏：懒加载边界没有兜底就会整片白屏，用户以为软件卡死。
const ImportView = lazy(() => import('./views/ImportView').then((m) => ({ default: m.ImportView })));
const RunStatsView = lazy(() => import('./views/RunStatsView').then((m) => ({ default: m.RunStatsView })));
const SegmentsView = lazy(() => import('./views/SegmentsView').then((m) => ({ default: m.SegmentsView })));
const Borehole3DView = lazy(() => import('./views/Borehole3DView').then((m) => ({ default: m.Borehole3DView })));
const ColumnChartView = lazy(() => import('./views/ColumnChartView').then((m) => ({ default: m.ColumnChartView })));
const StatsView = lazy(() => import('./views/StatsView').then((m) => ({ default: m.StatsView })));
const ReportView = lazy(() => import('./views/ReportView').then((m) => ({ default: m.ReportView })));
const SectionView = lazy(() => import('./views/SectionView').then((m) => ({ default: m.SectionView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));

/** 视图首次加载期间的占位（切到已缓存的视图时几乎看不到，属正常） */
function ViewSkeleton() {
  return (
    <div className="h-full flex flex-col gap-2 p-3">
      <div className="text-xs text-slate-400">加载视图…</div>
      <SkeletonRows rows={12} className="flex-1 rounded-lg border border-line bg-surface" />
    </div>
  );
}
import { useApp, type TabKey } from './store/app';
import { mountMcpBridge } from './lib/mcpOps';
import { saveFileAs } from './lib/dialogs';
import { bundledTemplate, isTauri, writeFileBytes } from './lib/tauri';
import { installFrontDiagnostics } from './lib/frontDiagnostics';

// 诊断采集必须赶在任何业务代码抛错之前装上，所以放模块顶层（比组件挂载更早一步）。
// 测试环境不自动装：几十个 jsdom 用例文件各自挂监听与定时器只会互相干扰，用例里自己显式注入 send。
if (import.meta.env.MODE !== 'test') {
  installFrontDiagnostics();
}

export default function App() {
  const tasks = useApp((s) => s.tasks);
  const ready = useApp((s) => s.ready);
  const initError = useApp((s) => s.initError);
  const init = useApp((s) => s.init);
  const activeTab = useApp((s) => s.activeTab);
  const setTab = useApp((s) => s.setTab);
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const dataLoading = useApp((s) => s.dataLoading);
  const sidebarCollapsed = useApp((s) => s.sidebarCollapsed);
  const toggleSidebar = useApp((s) => s.toggleSidebar);
  const fontScale = useApp((s) => s.fontScale);
  const dbStatus = useApp((s) => s.dbStatus);
  const busy = useApp((s) => s.busy);
  const toast = useApp((s) => s.toast);

  useEffect(() => {
    void init();
  }, [init]);
  useGlobalDrop();

  // 桌面版挂上「控制软件」MCP 回环桥：外部 agent 的调用会经 Rust 转给界面真实动作执行。
  // 浏览器开发模式下 mountMcpBridge 内部直接跳过，不会装监听。
  useEffect(() => {
    let disposed = false;
    let un: (() => void) | null = null;
    void mountMcpBridge().then((f) => {
      if (disposed) f();
      else un = f;
    });
    return () => {
      disposed = true;
      if (un != null) un();
    };
  }, []);

  // Ctrl+I 导入；Ctrl+1..9 切视图（与标签页顺序同源，见 lib/views.ts）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        startImport();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key)) {
        // 上限跟着 VIEW_TABS 走：加一个视图就多一个快捷键，不要出现"菜单里有、快捷键按不出来"
        const tab = VIEW_TABS[Number(e.key) - 1];
        if (tab != null) {
          e.preventDefault();
          useApp.getState().setTab(tab.key);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        useApp.getState().toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (initError != null) {
    return (
      <div className="h-full flex items-center justify-center p-8">
        <div className="max-w-lg rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-700 leading-6">
          <div className="font-semibold mb-2">初始化失败</div>
          {initError}
        </div>
      </div>
    );
  }
  if (!ready) {
    return <div className="h-full flex items-center justify-center text-slate-400">正在启动…</div>;
  }

  const fileMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showContextMenu(rect.left, rect.bottom, [
      { label: '导入 Excel 数据…', hint: 'Ctrl+I', action: () => startImport() },
      {
        label: '下载导入模板…',
        action: () => {
          void (async () => {
            const path = await saveFileAs('岩心回次统计导入模板.xlsx', ['xlsx']);
            if (path == null) return;
            const buf = await bundledTemplate();
            await writeFileBytes(path, new Uint8Array(buf));
            toast('success', `模板已保存到 ${path}`);
          })();
        },
      },
      { sep: true },
      {
        label: '备份数据库…',
        hint: '含 WAL 未落盘写入',
        action: () => {
          void useApp.getState().backupNow();
        },
      },
      {
        label: '从备份恢复…',
        action: () => {
          void useApp.getState().restoreFromBackup();
        },
      },
      { label: '数据库状态与阈值', action: () => setTab('settings') },
      { sep: true },
      {
        label: '退出',
        action: () => {
          // Tauri 下 window.close() 被禁用，需窗口关闭 IPC（core:window:allow-close）
          if (isTauri()) {
            void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().close());
          } else {
            window.close();
          }
        },
      },
    ]);
  };

  const viewMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // 按「录入 / 查看 / 配置」分组：和标签页同一份元数据，不再两处各写一遍
    const items = VIEW_MENU_GROUPS.flatMap((g, i) => [
      ...(i > 0 ? [{ sep: true } as const] : []),
      ...g.items.map((v) => ({
        label: `${v.label}`,
        hint: `${VIEW_TABS.indexOf(v) + 1}`,
        action: () => setTab(v.key as TabKey),
      })),
    ]);
    showContextMenu(rect.left, rect.bottom, items);
  };

  const helpMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showContextMenu(rect.left, rect.bottom, [
      {
        label: '使用说明',
        action: () =>
          toast(
            'info',
            '流程：新建项目 → 新建钻孔 → 导入 v14 模板 Excel → 分段编辑里补齐围岩参数 → 查看三维模型与统计。任何操作都有右键/菜单/快捷键入口。',
          ),
      },
      {
        label: '关于 RockCore',
        action: () =>
          toast('info', 'RockCore 0.0.1 — 岩心回次自动分析：RQD · 完整性（表 F.0.4）· 围岩分类（表 F.0.2）'),
      },
    ]);
  };

  return (
    <div className="h-full flex flex-col">
      {/* 菜单栏 */}
      <header className="h-9 shrink-0 flex items-center bg-primary-700 text-white select-none">
        <button
          type="button"
          className="px-2 h-full hover:bg-white/10 inline-flex items-center"
          title={sidebarCollapsed ? '展开项目树（Ctrl+B）' : '折叠项目树（Ctrl+B）'}
          aria-label={sidebarCollapsed ? '展开项目树' : '折叠项目树'}
          onClick={toggleSidebar}
        >
          <Icon name={sidebarCollapsed ? 'chevronRight' : 'chevronLeft'} className="text-[1.15em]" />
        </button>
        <div className="px-2 font-semibold text-sm tracking-wide">RockCore</div>
        <button type="button" className="px-3 h-full text-[0.8125rem] hover:bg-white/10" onClick={fileMenu}>
          文件
        </button>
        <button type="button" className="px-3 h-full text-[0.8125rem] hover:bg-white/10" onClick={viewMenu}>
          视图
        </button>
        <button type="button" className="px-3 h-full text-[0.8125rem] hover:bg-white/10" onClick={helpMenu}>
          帮助
        </button>
        {/* 面包屑：现在在哪个项目、哪个孔、哪个页——多窗口并排时不至于认错孔 */}
        <div className="ml-4 flex items-center gap-1.5 text-[0.75rem] text-white/75 min-w-0">
          <Icon name="project" className="opacity-80" />
          <span className="truncate max-w-[26ch]">
            {project != null ? `${project.name}${project.phase ? `（${project.phase}）` : ''}` : '未选择项目'}
          </span>
          <span className="text-white/35">›</span>
          <Icon name="borehole" className="opacity-80" />
          <span className="truncate max-w-[14ch]">{borehole != null ? borehole.number : '未选孔'}</span>
          <span className="text-white/35">›</span>
          {/* 页签合并后两级面包屑：组 / 视图（单视图组只显示一级，不啰嗦） */}
          <span className="text-white/90">
            {(() => {
              const subs = subViews(TOP_OF[activeTab]);
              return subs.length > 1
                ? `${TOP_TABS.find((t) => t.key === TOP_OF[activeTab])?.label} / ${viewMeta(activeTab).label}`
                : viewMeta(activeTab).label;
            })()}
          </span>
        </div>
        <div className="ml-auto px-3 text-[0.75rem] text-white/70">{dataLoading ? '读取中…' : ''}</div>
      </header>

      <div className="flex-1 flex min-h-0 min-w-0">
        {/* AI 执行写/操作期间锁定主界面交互，避免和 AI 抢着改库（AI 抽屉仍可操作） */}
        {/* 两层包裹都必须带 min-w-0：否则 flex 子项的固有宽度（这里等于标签条 9 个标签的总宽）
            会把整行顶出视口，窄屏下右侧内容被直接切掉——1024 宽下实测过。 */}
        <div className={'flex-1 flex min-h-0 min-w-0'}>
          {sidebarCollapsed ? (
            <div className="w-8 shrink-0 border-r border-line bg-surface flex flex-col items-center pt-1.5 gap-1">
              <button
                type="button"
                className="size-6 rounded hover:bg-primary-50 text-slate-500 inline-flex items-center justify-center"
                title="展开项目树（Ctrl+B）"
                aria-label="展开项目树"
                onClick={toggleSidebar}
              >
                <Icon name="chevronRight" className="text-[1.1em]" />
              </button>
              <span className="rc-section-label [writing-mode:vertical-rl] text-[0.625rem] mt-1">项目树已折叠</span>
            </div>
          ) : (
            <Sidebar />
          )}
          <main className="flex-1 flex flex-col min-w-0 bg-surface-alt">
            {/* 顶部五个组页签（PLAN-my4f8lpv：9→5 同类合并）。active 用 TOP_OF 映射，
                点组落该组默认视图；Ctrl+1..9 仍按九个键（VIEW_TABS 顺序），一个快捷键都不丢。 */}
            <Tabs<string>
              active={TOP_OF[activeTab]}
              onChange={(g) => setTab(defaultViewOf(g as TopGroupKey))}
              items={TOP_TABS.map((t) => ({
                key: t.key,
                label: t.label,
                icon: t.icon,
                hint: `${t.hint}（Ctrl+${VIEW_TABS.findIndex((v) => v.topGroup === t.key) + 1} 起）`,
                tone: toneForTab({ hasBorehole: borehole != null, loading: dataLoading }),
              }))}
            />
            {/* 组内子标签条：仅当该组有多个视图时渲染（导入/设置单视图不打扰） */}
            {(() => {
              const subs = subViews(TOP_OF[activeTab]);
              if (subs.length <= 1) return null;
              return (
                <div
                  role="tablist"
                  aria-label="组内视图"
                  className="flex items-center gap-1 px-3 py-1 bg-surface border-b border-line shrink-0"
                >
                  {subs.map((v) => {
                    const on = activeTab === v.key;
                    return (
                      <button
                        key={v.key}
                        type="button"
                        role="tab"
                        aria-selected={on}
                        title={`${v.hint}（Ctrl+${VIEW_TABS.indexOf(v) + 1}）`}
                        onClick={() => setTab(v.key)}
                        className={clsx(
                          'px-2.5 h-7 rounded text-[0.75rem] border inline-flex items-center gap-1 transition-colors',
                          on
                            ? 'border-primary-300 bg-primary-50 text-primary-700 font-medium'
                            : 'border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-100',
                        )}
                      >
                        <Icon name={v.icon} className="text-[1.05em] opacity-90" />
                        {v.label}
                      </button>
                    );
                  })}
                </div>
              );
            })()}
            <div className="flex-1 min-h-0">
              <Suspense fallback={<ViewSkeleton />}>
                {activeTab === 'import' && <ImportView />}
                {activeTab === 'runs' && <RunStatsView />}
                {activeTab === 'segments' && <SegmentsView />}
                {activeTab === 'column' && <Borehole3DView />}
                {activeTab === 'chart' && <ColumnChartView />}
                {activeTab === 'stats' && <StatsView />}
                {activeTab === 'report' && <ReportView />}
                {activeTab === 'section' && <SectionView />}
                {activeTab === 'settings' && <SettingsView />}
              </Suspense>
            </div>
          </main>
        </div>
      </div>

      {/* 状态栏 */}
      <footer className="shrink-0 bg-surface border-t border-line text-[0.6875rem] text-slate-500">
        <div className="h-6 flex items-center gap-4 px-3">
          <span>{borehole != null ? `钻孔 ${borehole.number}` : '未选择钻孔'}</span>
          <span>{busy ?? ''}</span>
          {/* 备份状态常驻状态栏：它是"提醒"级，不是"待办/阻断"级——用灰字加图标，不跟顶部真待办抢视线 */}
          {dbStatus?.overdue === true && (
            <button
              type="button"
              className="rc-flag rc-flag-idle"
              title={`${dbStatus.hint ?? ''}\n点击到 设置 → 数据备份与体积`}
              onClick={() => setTab('settings')}
            >
              <Icon name="warn" />
              {dbStatus.lastBackupAt == null ? '还没有备份过' : `距上次备份已超 ${dbStatus.remindDays} 天`}
            </button>
          )}
          {dbStatus?.pendingRestore === true && (
            <span className="rc-flag rc-flag-info" title={`下次启动会换成 ${dbStatus.dbPath}.pending 里的库`}>
              <Icon name="refresh" />
              恢复已排队，重启后生效
            </span>
          )}
          <span className="ml-auto">字号 {fontScaleLabel(fontScale)}</span>
          <span>模板 v14 · 判据 表F.0.4 / 表F.0.2</span>
        </div>
        {tasks.length > 0 && (
          <div className="px-3 pb-1.5 pt-1 space-y-1 border-t border-line bg-slate-50">
            {tasks.map((t) => (
              <TaskRow key={t.id} task={t} />
            ))}
          </div>
        )}
      </footer>

      <ContextMenuHost />
      <ConfirmHost />
      <ToastHost />
      <ImportFlowHost />
    </div>
  );
}

/**
 * 状态栏里的一条长任务（计划 11·S6）：名称 · 阶段文字 · 进度条 · 百分比 · 取消。
 * 取消只在安全点生效（批量导入是孔与孔之间）；单事务写库这类不可中断的步骤不给取消按钮，
 * 而是写明"此步不可中断"，免得用户以为点了就能回滚。
 */
function TaskRow({ task }: { task: ProgressTask }) {
  const progressCancel = useApp((s) => s.progressCancel);
  const percent = taskPercent(task);
  return (
    <div className="flex items-center gap-2 text-[0.6875rem] text-slate-600">
      <span className="font-medium text-slate-700">{task.label}</span>
      <span className="max-w-[46ch] truncate">{task.phase}</span>
      <ProgressBar
        percent={percent}
        className="w-40"
        title={`${task.done}${task.total > 0 ? ` / ${task.total}` : ''}`}
      />
      {percent != null && <span className="w-9 text-right tabular-nums">{percent}%</span>}
      {task.total > 0 && (
        <span className="tabular-nums text-slate-400">
          {task.done}/{task.total}
        </span>
      )}
      {canCancelTask(task) ? (
        <button
          type="button"
          className="ml-auto h-5 rounded border border-line px-1.5 text-[0.6875rem] text-slate-600 hover:bg-slate-100"
          onClick={() => progressCancel(task.id)}
        >
          取消
        </button>
      ) : task.cancelRequested ? (
        <span className="ml-auto text-amber-600">正在取消…（等当前这一步安全结束）</span>
      ) : (
        <span className="ml-auto text-slate-400">此步不可中断</span>
      )}
    </div>
  );
}
