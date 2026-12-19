/**
 * ECharts 通用挂载钩子与导出辅助。
 */

import { useEffect, useRef } from 'react';
import { echarts } from './echarts';
import { parseFontScale } from './theme';

/**
 * 当前字号档位（从 :root 的 --rc-font-scale 读）。
 * 图表是 canvas，不吃 CSS rem，所以要把档位显式喂给它，否则界面字变大而图里字不变。
 */
export function currentFontScale(): number {
  if (typeof document === 'undefined') return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--rc-font-scale');
  return parseFontScale(raw);
}

/** 管理一个 echarts 实例：容器尺寸自适应、option 变化时全量刷新 */
export function useChart<T extends HTMLElement>(
  option: echarts.EChartsCoreOption | null,
): { ref: React.RefObject<T | null>; getChart: () => echarts.ECharts | null } {
  const ref = useRef<T | null>(null);
  const instRef = useRef<echarts.ECharts | null>(null);
  const optionRef = useRef(option);
  optionRef.current = option;

  useEffect(() => {
    if (ref.current == null) return;
    const chart = echarts.init(ref.current);
    instRef.current = chart;
    /** 档位变了就重放一遍 option 并压上字号基数：先放默认字号，再让调用方的 option 覆盖细节 */
    const applyScale = () => {
      const size = Math.round(12 * currentFontScale());
      chart.setOption({ textStyle: { fontSize: size } });
      if (optionRef.current != null) chart.setOption(optionRef.current);
      chart.resize();
    };
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref.current);
    const observer = new MutationObserver(applyScale);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => {
      observer.disconnect();
      ro.disconnect();
      chart.dispose();
      instRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (instRef.current != null && option != null) {
      instRef.current.setOption(option, true);
    }
  }, [option]);

  return { ref, getChart: () => instRef.current };
}

/** dataURL（PNG）→ 字节数组 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
