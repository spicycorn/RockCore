// 台账回显文本：孔号/回次/碎屑/深度/间距/状态这几列在预览与体检清单里怎么显示，只有这一份写法。

import { fmtFix, fmtMax } from './cells';
import type { ImportRow, ImportRowStatus } from './types';

// ---------------------------------------------------------------------------
// 展示文本（预览表格 / 报告共用，对齐 1.x 显示格式）
// ---------------------------------------------------------------------------

export function runNoText(row: ImportRow): string {
  return row.runNo == null ? '—' : row.runRowCount > 1 ? `${row.runNo}-${row.runPartIndex}` : String(row.runNo);
}
export function fragText(row: ImportRow): string {
  if (row.broken) return '破碎';
  return row.fragCount == null
    ? '—'
    : row.fragLengthCm == null
      ? String(row.fragCount)
      : `${fmtMax(row.fragLengthCm, 2)}/${row.fragCount}`;
}
export function depthText(row: Pick<ImportRow, 'depthStart' | 'depthEnd'>): string {
  return `${fmtFix(row.depthStart, 2)} → ${fmtFix(row.depthEnd, 2)}`;
}
export function spacingText(spacingCm: number): string {
  return spacingCm > 0 ? fmtFix(spacingCm, 2) : '—';
}
export function statusText(status: ImportRowStatus): string {
  return status === 'ok' ? '正常' : status === 'warning' ? '警告' : '阻断';
}
