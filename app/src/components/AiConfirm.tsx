/**
 * AI 写/操作确认框（软件内 AppDialog，不用系统弹窗）+ AI 忙碌标记。
 *
 *  - confirmAiTool(req)：把 evolve 的 ConfirmRequest 翻成人能看懂的确认内容
 *    （工具中文名 / 参数摘要 / 影响 / 是否高风险），返回 true 才允许执行。
 *  - 高风险（删项目/删孔/删分段/恢复备份/覆盖导入）永远逐次确认，不可免；
 *    非高风险的免确认策略在适配层读 settings（ai.autoApproveLowRisk，默认关）。
 *  - setAiBusy：AI 正在执行写/操作时置 true，主界面据此禁用交互，避免和 AI 抢着改库。
 */

import { askConfirmAsync } from './ui';
import type { ConfirmRequest } from '../../../evolve/src/index';

export function confirmAiTool(req: ConfirmRequest): Promise<boolean> {
  const lines = [`工具：${req.title}（${req.tool}）`, `参数：${req.argsPreview}`];
  if (req.impact.trim() !== '') lines.push(`影响：${req.impact}`);
  if (req.highRisk) lines.push('⚠ 高风险操作：每次都会询问，不能免确认。');
  return askConfirmAsync({
    title: `AI 请求：${req.title}`,
    detail: lines.join('\n'),
    confirmText: req.highRisk ? '确认执行（不可撤销）' : '确认执行',
    danger: req.highRisk,
  });
}

// ── AI 写/操作期间的全局忙碌标记（主界面据此禁用交互） ──────────────────────
let aiBusy = false;
const busyListeners = new Set<() => void>();

export function setAiBusy(value: boolean): void {
  if (aiBusy === value) return;
  aiBusy = value;
  for (const listener of busyListeners) listener();
}

export function isAiBusy(): boolean {
  return aiBusy;
}

export function subscribeAiBusy(listener: () => void): () => void {
  busyListeners.add(listener);
  return (): void => {
    busyListeners.delete(listener);
  };
}
