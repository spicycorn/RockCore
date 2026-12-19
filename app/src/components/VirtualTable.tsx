/**
 * 轻量虚拟列表（计划 11·S3）：固定行高 + 可视区切片 + 上下缓冲，无第三方依赖。
 *
 * 为什么不用 react-window / @tanstack/virtual：项目约定不新增依赖，而且这里要的
 * 只是"表格体里少渲染几百行"，自己写 60 行就能把行为钉死（滚动条总高不变、
 * 缩放与字号变化自动跟随、全选不受切片影响）。窗口数学在 engine/perfUtils.ts 里，
 * 那里有 vitest 用例；本文件只负责把滚动与测量接上。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { computeWindow, type RowWindow } from '../engine/perfUtils';

export interface VirtualRowsOptions {
  /** 过滤后将要渲染的总行数 */
  count: number;
  /** 上下各多渲染几行，避免快速滚动露白 */
  overscan?: number;
}

export interface VirtualRows<T extends HTMLElement> {
  /** 挂到滚动容器（视图里那个 overflow-auto 的 div） */
  scrollRef: (node: T | null) => void;
  window: RowWindow;
  /** 真实量出来的行高（px），首帧用兜底值 */
  rowHeight: number;
  /** 当前实际渲染的行数（开发模式读数用） */
  rendered: number;
}

/** 首帧还没量到行高时的兜底值（px）：只做第一帧的窗口估算，量到即替换。 */
const FALLBACK_ROW_HEIGHT = 30;

/**
 * 滚动窗口的接线的：监听滚动、跟随容器尺寸与行高变化。
 * 行高一定从真实 DOM 量：125%/150% 缩放与字号档位会改变它，写死就会算错窗口、露白或错位。
 */
export function useVirtualRows<T extends HTMLElement = HTMLDivElement>({
  count,
  overscan = 5,
}: VirtualRowsOptions): VirtualRows<T> {
  const elRef = useRef<T | null>(null);
  const [metrics, setMetrics] = useState({ scrollTop: 0, height: 0, rowHeight: FALLBACK_ROW_HEIGHT });

  const scrollRef = useCallback((node: T | null) => {
    if (node === elRef.current) return;
    elRef.current = node;
    if (node == null) return;
    setMetrics((m) => ({ ...m, scrollTop: node.scrollTop, height: node.clientHeight }));
  }, []);

  // 滚动与容器尺寸：滚动用 rAF 合帧，避免每像素一次 setState
  useEffect(() => {
    const el = elRef.current;
    if (el == null) return;
    let raf = 0;
    const read = (): void =>
      setMetrics((m) => {
        const scrollTop = el.scrollTop;
        const height = el.clientHeight;
        return m.scrollTop === scrollTop && m.height === height ? m : { ...m, scrollTop, height };
      });
    const onScroll = (): void => {
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        read();
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(() => {
      read();
      measureRowHeight();
    });
    ro.observe(el);
    read();

    // 行高从真实 DOM 量（缩放、字号档位、字体加载完成都会改变它）。
    // 取窗口内前几行的**最小高度**：有的行可展开（比如导入预览的明细行）会更高，
    // 只量第一行会被展开行带偏，窗口算错就会露白或错位。
    function measureRowHeight(): void {
      const rows = el!.querySelectorAll<HTMLElement>('tbody tr[data-vrow="1"]');
      let h = 0;
      for (let i = 0; i < rows.length && i < 6; i++) {
        const rh = rows[i].offsetHeight;
        if (rh > 0 && (h === 0 || rh < h)) h = rh;
      }
      if (h <= 0) return;
      setMetrics((m) => (Math.abs(m.rowHeight - h) < 0.5 ? m : { ...m, rowHeight: h }));
    }
    // 字体异步加载完会让行高变一次，兜一次
    const timer = setInterval(() => {
      measureRowHeight();
      read();
    }, 400);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      clearInterval(timer);
      if (raf !== 0) cancelAnimationFrame(raf);
    };
  }, [count]);

  const window = computeWindow(count, metrics.rowHeight, metrics.scrollTop, metrics.height, overscan);
  return {
    scrollRef,
    window,
    rowHeight: metrics.rowHeight,
    rendered: window.end - window.start,
  };
}

/**
 * 表格体的上下垫片行：把被虚拟掉的行高"占位"回来，
 * 这样滚动条总长与真实数据一致（滚动条行为正常，不会出现滚到底还有一半空）。
 */
export function VirtualSpacers({ padTop, padBottom }: { padTop: number; padBottom: number }): React.ReactNode {
  return (
    <>
      {padTop > 0 && (
        <tr aria-hidden="true">
          <td colSpan={200} style={{ height: padTop, padding: 0, border: 0 }} />
        </tr>
      )}
      {padBottom > 0 && (
        <tr aria-hidden="true">
          <td colSpan={200} style={{ height: padBottom, padding: 0, border: 0 }} />
        </tr>
      )}
    </>
  );
}

/** 开发模式读数：虚拟列表实际渲染了多少行 / 数据里有多少行。 */
export function DevVirtualReadout({ rendered, total }: { rendered: number; total: number }) {
  const DEV = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;
  if (!DEV) return null;
  return (
    <span
      className="text-[0.6875rem] text-slate-500"
      title="开发模式专用：DOM 里真实渲染的行数 / 数据行数。DOM 行数应不超过可视区 + 上下缓冲。"
    >
      DOM 行 {rendered} / {total}
    </span>
  );
}
