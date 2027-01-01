/**
 * 渲染增量判断的用例。
 * 锁死两件事：① 改一格只让那一行重画（相邻行不能被漏掉，也不能全表陪跑）；
 * ② 按值比较，不是按对象引用比较——否则 memo 形同虚设。
 */

import { describe, expect, it } from 'vitest';
import {
  changedRowIndexes,
  computeWindow,
  segmentRowChanged,
  selectAllFilteredIds,
  type SegmentRenderKey,
} from '../perfUtils';

/** 造一行渲染关键字段（默认所有行参数一致，便于只改一处） */
function key(over: Partial<SegmentRenderKey> = {}): SegmentRenderKey {
  return {
    rowRef: {},
    level: 2,
    overrideRaw: null,
    gwRaw: 0,
    caveRaw: null,
    autoGw: false,
    autoCaveAngle: 12,
    caveThreshold: 30,
    configRef: {},
    isDirty: false,
    isSelected: false,
    handlersRef: {},
    rockType: 1,
    structureType: 5,
    hardness: 1,
    homogeneity: 1,
    groundwater: 1,
    caveAxis: false,
    success: true,
    rockClass: 2,
    basis: '岩质×结构×完整程度',
    ...over,
  };
}

// 同一份数据在"上一帧/这一帧"必须是同一批引用，否则测的就不是"哪些行变了"而是"引用变没变"。
const SHARED = { row: {}, config: {}, handlers: {} };

function rows(n: number, make?: (i: number) => Partial<SegmentRenderKey>): SegmentRenderKey[] {
  return Array.from({ length: n }, (_, i) =>
    key({ rowRef: SHARED.row, configRef: SHARED.config, handlersRef: SHARED.handlers, ...(make?.(i) ?? {}) }),
  );
}

describe('segmentRowChanged：按字段判定要不要重画', () => {
  it('字段全等但对象是新引用时不算变化（memo 能真的跳过）', () => {
    const a = rows(1)[0];
    const b = key(a); // 逐字段复制、对象引用另建
    expect(a).not.toBe(b);
    expect(segmentRowChanged(a, b)).toBe(false);
  });

  it('任一判定输入变化都必须重画（漏一项就是显示与保存不一致）', () => {
    const a = rows(1)[0];
    const inputs: Partial<SegmentRenderKey>[] = [
      { level: 3 },
      // 生效等级没变、只把覆盖改回自动（null↔数字）也必须重画，否则那一格卡在旧文案上
      { overrideRaw: 3 },
      { groundwater: 3 },
      { rockType: 2 },
      { structureType: 3 },
      { hardness: 2 },
      { homogeneity: 2 },
      { caveAxis: true },
      { caveRaw: false },
      { gwRaw: 3 },
      { caveThreshold: 25 },
      { autoCaveAngle: 45 },
      { autoGw: true },
    ];
    for (const p of inputs) {
      expect(segmentRowChanged(a, key({ ...a, ...p }))).toBe(true);
    }
  });

  it('分类结论（类别与依据）变化必须重画', () => {
    const a = rows(1)[0];
    expect(segmentRowChanged(a, key({ ...a, rockClass: 3 }))).toBe(true);
    expect(segmentRowChanged(a, key({ ...a, basis: '缺完整程度' }))).toBe(true);
    expect(segmentRowChanged(a, key({ ...a, success: false }))).toBe(true);
  });

  it('勾选态与脏标记变化必须重画（否则勾选状态跨编辑残留）', () => {
    const a = rows(1)[0];
    expect(segmentRowChanged(a, key({ ...a, isSelected: true }))).toBe(true);
    expect(segmentRowChanged(a, key({ ...a, isDirty: true }))).toBe(true);
  });
});

describe('changedRowIndexes：一次编辑只命中被改的那一行', () => {
  it('500 行里改第 137 行的一个下拉，只有第 137 行需要重画', () => {
    const prev = rows(500);
    const next = rows(500, (i) => (i === 137 ? { groundwater: 3 } : {}));
    expect(changedRowIndexes(next, prev)).toEqual([137]);
  });

  it('改完整性覆盖（会带动结论变化）同样只命中一行', () => {
    const prev = rows(500);
    const next = rows(500, (i) => (i === 7 ? { level: 4, rockClass: 4, basis: '改后依据' } : {}));
    expect(changedRowIndexes(next, prev)).toEqual([7]);
  });

  it('批量应用参数到全部段时返回全部下标', () => {
    const prev = rows(300);
    const next = rows(300, () => ({ groundwater: 3 }));
    expect(changedRowIndexes(next, prev)).toHaveLength(300);
  });

  it('行数变化（换孔、重新导入、过滤）时整表重来，不做半截增量', () => {
    const prev = rows(10);
    const next = rows(11);
    expect(changedRowIndexes(next, prev)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('什么都没改时返回空集（切标签页回来不该整表重画）', () => {
    const k = rows(200);
    expect(changedRowIndexes(k, k)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 虚拟化窗口与全选
// ---------------------------------------------------------------------------

describe('computeWindow：只渲染可视区 + 缓冲，且滚动条行为不变', () => {
  const RH = 30;
  const VIEW = 600;
  const OS = 5;

  it('1000 行顶部：DOM 行数不超过可视行数 + 上下缓冲', () => {
    const w = computeWindow(1000, RH, 0, VIEW, OS);
    const visibleRows = Math.ceil(VIEW / RH) + 1;
    expect(w.start).toBe(0);
    expect(w.end - w.start).toBeLessThanOrEqual(visibleRows + 2 * OS);
    expect(w.end - w.start).toBeLessThan(40); // 1000 行数据里只该有几十行 DOM
  });

  it('滚动到任意位置，DOM 行数都不超过可视 + 缓冲（扫一遍滚动条）', () => {
    const visibleRows = Math.ceil(VIEW / RH) + 1;
    for (let top = 0; top <= 1000 * RH; top += 997) {
      const w = computeWindow(1000, RH, top, VIEW, OS);
      expect(w.end - w.start).toBeLessThanOrEqual(visibleRows + 2 * OS);
      expect(w.start).toBeGreaterThanOrEqual(0);
      expect(w.end).toBeLessThanOrEqual(1000);
    }
  });

  it('垫片 + 渲染行 + 垫片 == 数据总高（滚动条长度不能因为虚拟化变短）', () => {
    for (const top of [0, 1234, 9999, 1000 * RH - VIEW]) {
      const w = computeWindow(1000, RH, top, VIEW, OS);
      expect(w.padTop + (w.end - w.start) * RH + w.padBottom).toBe(1000 * RH);
    }
  });

  it('滚到底时窗口贴着末尾、下方垫片为 0（不会滚不到最后几行）', () => {
    const w = computeWindow(1000, RH, 1000 * RH - VIEW, VIEW, OS);
    expect(w.end).toBe(1000);
    expect(w.padBottom).toBe(0);
  });

  it('首帧量不到容器高度也渲染若干行；行高为 0 也不崩', () => {
    // 顶部没有可向上缓冲的行，所以只有下侧 overscan：至少 可视1 行 + OS 行缓冲
    const first = computeWindow(1000, RH, 0, 0, OS);
    expect(first.end - first.start).toBeGreaterThanOrEqual(1 + OS);
    // 滚到中段时上下都有缓冲
    const mid = computeWindow(1000, RH, 500 * RH, 0, OS);
    expect(mid.start).toBe(Math.max(0, 500 - OS));
    expect(mid.end - mid.start).toBeGreaterThanOrEqual(1 + 2 * OS);
    const bad = computeWindow(500, 0, 0, 600, OS);
    expect(Number.isFinite(bad.padTop)).toBe(true);
    expect(bad.end).toBeLessThanOrEqual(500);
  });

  it('空数据窗口为空；缓冲为 0 时窗口仍然覆盖可视区', () => {
    expect(computeWindow(0, RH, 0, VIEW, OS)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
    const noBuf = computeWindow(1000, RH, 300, VIEW, 0);
    expect(noBuf.start).toBeLessThanOrEqual(Math.floor(300 / RH));
    expect(noBuf.end - noBuf.start).toBeGreaterThanOrEqual(Math.ceil(VIEW / RH));
  });
});

describe('selectAllFilteredIds：全选必须是过滤后的全部，不是可视区那几条', () => {
  it('过滤后 1000 段全用窗口外也全选中', () => {
    const filteredIds = Array.from({ length: 1000 }, (_, i) => i + 1);
    const win = computeWindow(filteredIds.length, 30, 0, 600, 5);
    const picked = selectAllFilteredIds(filteredIds, win);
    expect(picked).toHaveLength(1000);
    expect(picked.length).toBeGreaterThan(win.end - win.start); // 关键：不等于可视行数
    expect(picked).toEqual(filteredIds);
  });

  it('过滤后只剩 7 段时全选就是 7 段（不是全库条数）', () => {
    expect(selectAllFilteredIds([3, 9, 11, 20, 21, 33, 40])).toHaveLength(7);
  });
});
