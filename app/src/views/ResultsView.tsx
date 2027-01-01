/**
 * 成果页：占比统计在上、《围岩分类分段成果表》在下，同一个 Ctrl+4。
 *
 * 为什么是一页：看占比与出表在现场是同一件事的两步——"这孔分成几类、各多厚"看完就要出表交上去，
 * 分成两页就得跳来跳去、还各占一套工具栏。并成一页后一屏能同时看见结论和要交付的表。
 * 两栏各占一半高度、各自滚动（报表是 A4 横向、统计是几张小表，硬塞成一个滚动流反而两头都看不清）。
 *
 * 全页只有一个实心主按钮：「导出 Excel…」（交付动作）。统计那边的导表降成普通按钮。
 */
import { lazy, Suspense } from 'react';
import { SkeletonRows } from '../components/ui';

const StatsView = lazy(() => import('./StatsView').then((m) => ({ default: m.StatsView })));
const ReportView = lazy(() => import('./ReportView').then((m) => ({ default: m.ReportView })));

/** 懒加载边界：没有骨架就会闪白屏，看着像软件没响应 */
function PaneSkeleton() {
  return <SkeletonRows rows={6} className="h-full rounded-lg border border-line bg-surface" />;
}

export function ResultsView() {
  return (
    <div className="h-full min-h-0 grid grid-rows-2">
      <div className="min-h-0 border-b border-line">
        <Suspense fallback={<PaneSkeleton />}>
          <StatsView />
        </Suspense>
      </div>
      <div className="min-h-0">
        <Suspense fallback={<PaneSkeleton />}>
          <ReportView />
        </Suspense>
      </div>
    </div>
  );
}
