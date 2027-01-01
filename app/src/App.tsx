/**
 * 应用外壳：顶栏（面包屑与状态）+ 图标导航条 + 项目/钻孔树 + 主工作区。
 *
 * 导航只有一层：六页排在左侧 52px 图标条上，顺序与 Ctrl+1..6、MCP ui_navigate 同源（lib/views.ts）。
 * 底栏只在有长任务时出现——常驻状态栏那几行灰字没人看，却永远占着高度；
 * 备份提醒改成顶栏的图标（点它到设置页），字号与判据口径并进顶栏右侧。
 */

import { lazy, Suspense, useEffect } from 'react';
import { ConfirmHost, ContextMenuHost, ProgressBar, SkeletonRows, ToastHost } from './components/ui';
import { Icon } from './components/icons';
import { clsx } from 'clsx';
import { NAV_KEY_MAX, VIEW_TABS, viewMeta } from './lib/views';
import { fontScaleLabel } from './lib/theme';
import { canCancelTask, taskPercent, type ProgressTask } from './engine/perfUtils';
import { Sidebar } from './components/Sidebar';
import { goImport, useGlobalDrop } from './components/ImportFlow';
import { useApp, type TabKey } from './store/app';
import { mountMcpBridge } from './lib/mcp';
import { installFrontDiagnostics } from './lib/frontDiagnostics';

// 诊断采集必须赶在任何业务代码抛错之前装上，所以放模块顶层（比组件挂载更早一步）。
// 测试环境不自动装：几十个 jsdom 用例文件各自挂监听与定时器只会互相干扰，用例里自己显式注入 send。
if (import.meta.env.MODE !== 'test') {
  installFrontDiagnostics();
}

// ── 视图全部懒加载（计划 14·S3）───────────────────────────────────────────
// 视图全在首屏 chunk 里会连带把 exceljs（读写表）这类重组件拖下来，产物是一个大单体。
// 改成懒加载后：首屏只下载外壳 + 当前视图，
// 重组件切到那个视图才拉；配合 vite.config.ts 的 manualChunks，浏览器缓存也才有效
// （改业务代码不会让用户重下一遍重组件）。
// fallback 必须是骨架屏：懒加载边界没有兜底就会整片白屏，用户以为软件卡死。
const ImportView = lazy(() => import('./components/ImportFlow').then((m) => ({ default: m.ImportView })));
const RunStatsView = lazy(() => import('./views/RunStatsView').then((m) => ({ default: m.RunStatsView })));
const SegmentsView = lazy(() => import('./views/SegmentsView').then((m) => ({ default: m.SegmentsView })));
const ResultsView = lazy(() => import('./views/ResultsView').then((m) => ({ default: m.ResultsView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const ManualView = lazy(() => import('./views/ManualView').then((m) => ({ default: m.ManualView })));

/** 视图首次加载期间的占位（切到已缓存的视图时几乎看不到，属正常） */
function ViewSkeleton() {
  return (
    <div className="h-full flex flex-col gap-2 p-3">
      <div className="text-xs text-slate-400">加载视图…</div>
      <SkeletonRows rows={12} className="flex-1 rounded-lg border border-line bg-surface" />
    </div>
  );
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

  // Ctrl+1..6 切页（上限跟着 VIEW_TABS，不出现"图标条上有、快捷键按不出来"）；
  // Ctrl+I 在任何一页都能直接交文件；Ctrl+B 折叠树
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        goImport();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key)) {
        const n = Number(e.key);
        if (n > NAV_KEY_MAX) return; // 超出页数的数字不吞掉，留给浏览器自己的 Ctrl+数字 切标签页
        const tab = VIEW_TABS[n - 1];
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
        <div className="max-w-lg rounded-lg border border-state-block bg-surface px-4 py-3 text-sm text-state-block leading-6">
          <div className="font-semibold mb-2">初始化失败</div>
          {initError}
        </div>
      </div>
    );
  }
  if (!ready) {
    return <div className="h-full flex items-center justify-center text-slate-400">正在启动…</div>;
  }

  return (
    <div className="h-full flex flex-col">
      <header className="rc-topbar select-none">
        <button
          type="button"
          className="rc-topbar-btn"
          title={sidebarCollapsed ? '展开项目树（Ctrl+B）' : '折叠项目树（Ctrl+B）'}
          aria-label={sidebarCollapsed ? '展开项目树' : '折叠项目树'}
          onClick={toggleSidebar}
        >
          <Icon name={sidebarCollapsed ? 'chevronRight' : 'chevronLeft'} className="text-[1.15em]" />
        </button>
        <div className="rc-wordmark" title={`RockCore v${__APP_VERSION__}`}>
          RockCore
          {/* 版本号由构建注入（app/package.json 一个出处）：现场报障时要知道装的是哪版 */}
          <span className="ml-1 font-normal opacity-70">v{__APP_VERSION__}</span>
        </div>
        {/* 面包屑：哪个项目、哪个孔、哪一页——多窗口并排时不至于认错孔 */}
        <div className="ml-3 flex items-center gap-1.5 text-[0.75rem] text-white/75 min-w-0">
          <Icon name="project" className="opacity-80" />
          <span className="truncate max-w-[26ch]">
            {project != null ? `${project.name}${project.phase ? `（${project.phase}）` : ''}` : '未选择项目'}
          </span>
          <span className="text-white/35">›</span>
          <Icon name="borehole" className="opacity-80" />
          <span className="truncate max-w-[14ch]">{borehole != null ? borehole.number : '未选孔'}</span>
          <span className="text-white/35">›</span>
          {/* 图标条上只有图标，页名在这里给全（悬停图标看到的是全称 + 这一页能干什么） */}
          <span className="text-white/90">{viewMeta(activeTab).label}</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {dataLoading && <span className="text-[0.75rem] text-white/70">读取中…</span>}
          {/* 备份提醒：顶栏一个图标就够（灰阶 + 图标，不跟真待办抢视线），细节与操作都在设置页 */}
          {dbStatus?.overdue === true && (
            <button
              type="button"
              className="rc-topbar-flag"
              title={`${dbStatus.lastBackupAt == null ? '还没有备份过' : `距上次备份已超 ${dbStatus.remindDays} 天`}\n${dbStatus.hint ?? ''}\n点击到 设置 → 数据备份与体积`}
              onClick={() => setTab('settings')}
            >
              <Icon name="warn" />
            </button>
          )}
          {dbStatus?.pendingRestore === true && (
            <button
              type="button"
              className="rc-topbar-flag"
              title="恢复已排队，下次启动生效：下次启动会换成库同目录 .pending 里的那份"
              onClick={() => setTab('settings')}
            >
              <Icon name="refresh" />
            </button>
          )}
          <span className="text-[0.75rem] text-white/60">字号 {fontScaleLabel(fontScale)}</span>
          <span className="text-[0.75rem] text-white/60">模板 v14 · 判据 表F.0.4 / 表F.0.2</span>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 min-w-0">
        <nav className="rc-rail" aria-label="主导航">
          {VIEW_TABS.map((v) => {
            const on = activeTab === v.key;
            return (
              <button
                key={v.key}
                type="button"
                aria-current={on ? 'page' : undefined}
                title={`${v.label}（Ctrl+${VIEW_TABS.indexOf(v) + 1}）｜${v.hint}`}
                onClick={() => setTab(v.key)}
                className={clsx('rc-rail-item', on && 'is-on')}
              >
                <Icon name={v.icon} className="text-[1.35em]" />
              </button>
            );
          })}
        </nav>
        {sidebarCollapsed ? null : <Sidebar />}
        <main className="flex-1 flex flex-col min-w-0 bg-surface-alt">
          <div className="flex-1 min-h-0">
            <Suspense fallback={<ViewSkeleton />}>
              {activeTab === 'import' && <ImportView />}
              {activeTab === 'runs' && <RunStatsView />}
              {activeTab === 'segments' && <SegmentsView />}
              {activeTab === 'results' && <ResultsView />}
              {activeTab === 'settings' && <SettingsView />}
              {activeTab === 'manual' && <ManualView />}
            </Suspense>
          </div>
        </main>
      </div>

      {/* 底栏只在做长事的时候出现：批量导入、重算这类看得见进度才敢放手 */}
      {tasks.length > 0 && (
        <footer className="rc-taskbar">
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </footer>
      )}

      <ContextMenuHost />
      <ConfirmHost />
      <ToastHost />
    </div>
  );
}

/**
 * 长任务条里的一行：名称 · 阶段文字 · 进度条 · 百分比 · 取消。
 * 取消只在安全点生效（批量导入是孔与孔之间）；单事务写库这类不可中断的步骤不给取消按钮，
 * 而是写明"此步不可中断"，免得用户以为点了就能回滚。
 */
function TaskRow({ task }: { task: ProgressTask }) {
  const progressCancel = useApp((s) => s.progressCancel);
  const percent = taskPercent(task);
  return (
    <div className="flex items-center gap-2 text-[0.75rem] text-slate-600">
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
          className="ml-auto h-5 rounded border border-line px-1.5 text-[0.75rem] text-slate-600 hover:bg-slate-100"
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

/** 页名给外部（说明书/快捷键提示）用的唯一取法，避免第二处硬编码 */
export function tabLabel(key: TabKey): string {
  return viewMeta(key).label;
}
