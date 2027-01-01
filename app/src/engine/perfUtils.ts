/**
 * 性能相关的无 DOM 纯函数。
 *
 * 为什么单独一份：vitest 只采集 src 下的 .ts 用例（见 vite.config.ts 的 test.include），
 * 界面（.tsx）里的判断逻辑测不到。所以凡是"判断会不会算错/会不会漏"的决策——
 * 比如某一行要不要重渲染、可视区该取哪几条——一律先抽成这里的纯函数，用用例锁住，
 * 界面只负责调用。判定口径与数值不在这里，本文件不碰任何工程结论。
 */

/**
 * 一行分段编辑的「渲染关键字段」：只有这些字段变了吗？没变就不该重画。
 * 字段来自分段页传给行组件的 props；引用类字段（rowRef/configRef/handlersRef）
 * 比较引用，值对象类字段必须按值比，否则每次重算都会新建对象、memo 等于没做。
 */
export interface SegmentRenderKey {
  rowRef: unknown;
  level: number;
  /** 完整程度的人工覆盖原值（null＝自动）：选了「自动」而生效等级没变时，靠它让这一行重绘 */
  overrideRaw: number | null;
  gwRaw: number;
  caveRaw: boolean | null;
  autoGw: boolean | null;
  autoCaveAngle: number | null;
  caveThreshold: number;
  configRef: unknown;
  isDirty: boolean;
  isSelected: boolean;
  handlersRef: unknown;
  rockType: number;
  structureType: number;
  hardness: number;
  homogeneity: number;
  groundwater: number;
  caveAxis: boolean | null;
  success: boolean;
  rockClass: number | null;
  basis: string;
}

/**
 * 本行是否需要重新渲染。返回 true = 必须重画。
 * 注意：这是"按字段比"而不是"按对象比"，因为生效参数与分类结论每次重算都会新建对象。
 */
export function segmentRowChanged(prev: SegmentRenderKey, next: SegmentRenderKey): boolean {
  return (
    prev.rowRef !== next.rowRef ||
    prev.level !== next.level ||
    prev.overrideRaw !== next.overrideRaw ||
    prev.gwRaw !== next.gwRaw ||
    prev.caveRaw !== next.caveRaw ||
    prev.autoGw !== next.autoGw ||
    prev.autoCaveAngle !== next.autoCaveAngle ||
    prev.caveThreshold !== next.caveThreshold ||
    prev.configRef !== next.configRef ||
    prev.isDirty !== next.isDirty ||
    prev.isSelected !== next.isSelected ||
    prev.handlersRef !== next.handlersRef ||
    prev.rockType !== next.rockType ||
    prev.structureType !== next.structureType ||
    prev.hardness !== next.hardness ||
    prev.homogeneity !== next.homogeneity ||
    prev.groundwater !== next.groundwater ||
    prev.caveAxis !== next.caveAxis ||
    prev.success !== next.success ||
    prev.rockClass !== next.rockClass ||
    prev.basis !== next.basis
  );
}

/**
 * 一次编辑影响了哪些行：把每行的渲染关键字段与上一帧比对，返回**变化行的下标集合**。
 * 用途：验证「改一格只重渲染那一行」——只该返回那一行。
 * 若这里退化成"只比 id"（漏掉判定输入与结论字段），相邻行会被判为没变，
 * 界面显示就与保存结果不一致，属于静默错数据，用例锁死了这条。
 */
export function changedRowIndexes(keys: readonly SegmentRenderKey[], prevKeys: readonly SegmentRenderKey[]): number[] {
  if (keys.length !== prevKeys.length) {
    // 行数变了（过滤、换孔、重新导入）：整表重来，不做增量
    return keys.map((_, i) => i);
  }
  const out: number[] = [];
  for (let i = 0; i < keys.length; i++) {
    if (segmentRowChanged(prevKeys[i], keys[i])) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 长列表虚拟化的窗口数学
// ---------------------------------------------------------------------------

/** 可视区窗口：DOM 里只放这几行，其余用上下垫片占位，保证滚动条总高与真实数据一致 */
export interface RowWindow {
  start: number;
  /** 不含：窗口右边界 */
  end: number;
  /** 上方垫片高度（px）= start × 行高 */
  padTop: number;
  /** 下方垫片高度（px）= (count - end) × 行高 */
  padBottom: number;
}

/**
 * 算出这次该渲染哪几行。
 * 三条硬要求（都有用例锁着）：
 *  ① DOM 行数不超过「可视区行数 + 上下缓冲」，否则虚拟化等于没做；
 *  ② 垫片 + 渲染行 + 垫片 == 数据总高，滚动条长度与滚动手感不能因为虚拟化而变；
 *  ③ 首帧量不到容器高度（viewportHeight=0）也要渲染出若干行，且行高异常时不能除零崩掉。
 */
export function computeWindow(
  count: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = 5,
): RowWindow {
  if (count <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const rh = rowHeight > 0 ? rowHeight : 30;
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop) / rh));
  const visibleCount = Math.max(1, Math.ceil(Math.max(0, viewportHeight) / rh) + 1);
  const os = Math.max(0, overscan);
  const start = Math.min(count, Math.max(0, first - os));
  const end = Math.min(count, Math.max(start, first + visibleCount + os));
  return { start, end, padTop: start * rh, padBottom: (count - end) * rh };
}

/**
 * 全选作用于**过滤后的全部条**，不是可视窗口里的那几条。
 * 之所以单独写出来：虚拟化最容易造出的严重事故就是"用户按全选以为选了 1000 段，
 * 实际只选了屏幕上的 26 段"，批量应用就漏掉了其余段——数据错漏。
 * windowForGuard 参数故意保留：它只用于开发模式核对，任何实现都不许拿它切片。
 */
export function selectAllFilteredIds(filteredIds: readonly number[], windowForGuard?: RowWindow): number[] {
  void windowForGuard; // 故意不使用：拿它切片就是 bug
  return filteredIds.slice();
}

// ---------------------------------------------------------------------------
// 耗时操作的任务模型与取消门控
// ---------------------------------------------------------------------------
// 放成纯函数的原因和上面一样：进度与取消最容易出事的点正是"取消了还写状态"
// （用户点了取消，结果半截数据还是入库/界面还是跳），这类行为必须能用例锁死。

/** 一条正在进行（或刚结束）的长任务 */
export interface ProgressTask {
  id: number;
  /** 任务名，例如「批量导入（12 个文件）」 */
  label: string;
  /** 当前阶段文字，例如「正在提交：ZK7」 */
  phase: string;
  done: number;
  /** 总数；0 表示不确定进度（转圈不显百分比） */
  total: number;
  startedAt: number;
  /** 用户已点取消：等长任务在下一个安全点停下 */
  cancelRequested: boolean;
  /** 这一步能不能中断（单事务写库这类不可中断，界面就不给取消按钮） */
  cancellable: boolean;
}

export function newTask(id: number, label: string, total: number, cancellable = true): ProgressTask {
  return {
    id,
    label,
    phase: '开始',
    done: 0,
    total: Math.max(0, Math.round(total)),
    startedAt: Date.now(),
    cancelRequested: false,
    cancellable,
  };
}

/** 百分比；总数未知返回 null（界面画不定长进度条） */
export function taskPercent(t: Pick<ProgressTask, 'done' | 'total'>): number | null {
  if (t.total <= 0) return null;
  return Math.min(100, Math.round((t.done / t.total) * 100));
}

/** 推进任务：只改指定字段，不改变数组里其它任务的引用（多条并存不打断彼此的渲染） */
export function stepTask(
  tasks: readonly ProgressTask[],
  id: number,
  patch: { phase?: string; step?: number; done?: number; cancellable?: boolean },
): ProgressTask[] {
  return tasks.map((t) => {
    if (t.id !== id) return t;
    const done = patch.done != null ? Math.max(0, Math.round(patch.done)) : t.done + (patch.step ?? 0);
    return { ...t, phase: patch.phase ?? t.phase, done, cancellable: patch.cancellable ?? t.cancellable };
  });
}

export function dropTask(tasks: readonly ProgressTask[], id: number): ProgressTask[] {
  return tasks.filter((t) => t.id !== id);
}

/**
 * 取消门控：请求过取消的任务，之后的进度与结果一律不再写。
 * 这是"取消后没有半截数据入库"的判据——写库循环每一步都问一句。
 */
export function shouldApplyProgress(task: ProgressTask | undefined): task is ProgressTask {
  return task != null && !task.cancelRequested;
}

/** 是否该给这一项显示「取消」按钮 */
export function canCancelTask(task: Pick<ProgressTask, 'cancellable' | 'cancelRequested'>): boolean {
  return task.cancellable && !task.cancelRequested;
}

/**
 * 分片粒度：一次处理多少个再回报一次进度。
 * 是设置项（分片大小），不是业务上限：默认 20，允许往上调；非法值回落默认；
 * 下限取 1（=每个都回报，最细粒度），不设上限。
 */
export const CHUNK_DEFAULT = 20;

export function parseChunkSize(raw: string | null | undefined, fallback = CHUNK_DEFAULT): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/** 把 n 条按分片切成若干段，返回每段的起止下标（供逐片进度与逐片取消检查） */
export function chunkRanges(n: number, chunkSize: number): Array<[number, number]> {
  const size = parseChunkSize(String(chunkSize));
  const out: Array<[number, number]> = [];
  for (let start = 0; start < n; start += size) out.push([start, Math.min(n, start + size)]);
  return out;
}
