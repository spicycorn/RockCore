/**
 * AI 工作台的权限模式——本文件是**唯一的模式事实源**。
 *
 * 为什么要有它：之前只有一个粗开关（AiDrawer 的「允许 AI 改自进化源码」），
 * 它只管"能不能碰源码"，完全不管"能不能写工程数据"——只要 AI 工具开着，
 * commit_import 这种会整体替换某孔旧导入数据的动作就能被调用，且不强制先备份。
 *
 * 三档语义（按用户定义）：
 *  - plan     计划模式：只能读与出计划，**任何写都拒绝**（唯一例外是 backup_now：只增不改的安全动作）；
 *  - operate  操作软件：读图、改数据（**写前必须先备份**）、回滚；不许改源码、不许跑门禁；
 *  - modify   修改软件：改工作副本源码 → 跑门禁 → 应用热更（受保护文件仍默认拒绝），也可回滚。
 *
 * 纪律：模式只由用户手动切换（不自动改档）；闸门**实时读取**当前模式、不缓存快照，
 * 否则切换后仍会按旧权限放行。默认档是 plan，防误操作。
 */
export type AiMode = 'plan' | 'operate' | 'modify';

export const AI_MODES: { id: AiMode; label: string; hint: string }[] = [
  { id: 'plan', label: '计划模式', hint: '只读与出计划，不改数据、不改代码' },
  { id: 'operate', label: '操作软件', hint: '读图、改数据（写前自动备份）、回滚' },
  { id: 'modify', label: '修改软件', hint: '改工作副本源码 → 跑门禁 → 应用，可回滚' },
];

const STORAGE_KEY = 'rockcore.aiMode';

function load(): AiMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // 只认三个已知值；脏值一律回落默认档，绝不让未知值变成"意外放开权限"
    if (raw === 'plan' || raw === 'operate' || raw === 'modify') return raw;
  } catch {
    // 隐私模式或存储不可用：回落默认档，不抛错打断界面
  }
  return 'plan';
}

let current: AiMode = load();
const listeners = new Set<(m: AiMode) => void>();

/** 当前模式。闸门每次判定都调它，不要缓存返回值。 */
export function getAiMode(): AiMode {
  return current;
}

export function setAiMode(mode: AiMode): void {
  current = mode;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // 存不下也只影响下次启动的默认值，当前会话仍按新模式执行
  }
  for (const l of listeners) l(mode);
}

/** 供界面订阅（按钮高亮、横幅文案）。返回取消订阅函数。 */
export function subscribeAiMode(l: (m: AiMode) => void): () => void {
  listeners.add(l);
  // 清理函数不返回布尔：useEffect 的销毁函数签名要求 void，直接把 Set.delete 的结果带出去会被类型检查拒
  return () => {
    listeners.delete(l);
  };
}

export function aiModeLabel(mode: AiMode = current): string {
  return AI_MODES.find((m) => m.id === mode)?.label ?? mode;
}
