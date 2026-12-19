/**
 * 进度与取消门控的用例（计划 11·S7 对 S6 那套任务模型的验收依据）。
 *
 * 用户提的硬要求是"取消不能只改文案"：点了取消之后，进度不再往前推、
 * 结果不再往库里写。这类行为光看界面看不出来，必须有用例；
 * 判据写成纯函数，界面与 store 都从这里取值，避免"测试绿的、界面另一套"。
 */
import { describe, expect, it } from 'vitest';
import {
  canCancelTask,
  chunkRanges,
  CHUNK_DEFAULT,
  dropTask,
  newTask,
  parseChunkSize,
  shouldApplyProgress,
  stepTask,
  taskPercent,
} from '../perfUtils';

describe('任务模型：百分比与推进', () => {
  it('newTask 的初值就是界面直接能显示的形态', () => {
    const t = newTask(1, '批量导入（3 个文件）', 3);
    expect(t).toMatchObject({
      id: 1,
      label: '批量导入（3 个文件）',
      phase: '开始',
      done: 0,
      total: 3,
      cancelRequested: false,
      cancellable: true,
    });
    expect(t.startedAt).toBeGreaterThan(0);
  });

  it('百分比封顶 100、下限 0；总数未知返回 null（界面画不确定进度条）', () => {
    expect(taskPercent({ done: 0, total: 10 })).toBe(0);
    expect(taskPercent({ done: 5, total: 10 })).toBe(50);
    expect(taskPercent({ done: 12, total: 10 })).toBe(100); // 进度报多了也不能溢出
    expect(taskPercent({ done: 3, total: 0 })).toBeNull(); // 不知总数
  });

  it('stepTask：step 累加、done 直接设定；其它任务的引用保持不变（多条并存互不打扰）', () => {
    const a = newTask(1, '导入', 10);
    const b = newTask(2, '三维重建', 5);
    const tasks = [a, b];
    const next = stepTask(tasks, 1, { phase: '写入数据库', step: 2 });
    expect(next[0]).not.toBe(a);
    expect(next[0].done).toBe(2);
    expect(next[0].phase).toBe('写入数据库');
    expect(next[1]).toBe(b); // 同引用：另一条任务不会因此重渲染
    const again = stepTask(next, 1, { done: 9 });
    expect(again[0].done).toBe(9);
    expect(again[0].phase).toBe('写入数据库'); // 没写 phase 就保持原阶段文字
  });

  it('stepTask 对不存在的任务号不新增、不改变长度；dropTask 只删指定那条', () => {
    const tasks = [newTask(1, 'a', 1), newTask(2, 'b', 1)];
    expect(stepTask(tasks, 99, { step: 1 })).toHaveLength(2);
    expect(dropTask(tasks, 1)).toEqual([tasks[1]]);
  });
});

describe('取消门控：取消之后不再写进度与结果', () => {
  it('shouldApplyProgress：任务不存在 / 已请求取消 都不再写', () => {
    expect(shouldApplyProgress(undefined)).toBe(false);
    expect(shouldApplyProgress(newTask(1, 'x', 1))).toBe(true);
    expect(shouldApplyProgress({ ...newTask(1, 'x', 1), cancelRequested: true })).toBe(false);
  });

  it('canCancelTask：不可中断的步骤与已经点过取消的都不再显示取消按钮', () => {
    expect(canCancelTask({ cancellable: false, cancelRequested: false })).toBe(false);
    expect(canCancelTask({ cancellable: true, cancelRequested: true })).toBe(false);
    expect(canCancelTask({ cancellable: true, cancelRequested: false })).toBe(true);
  });

  it('分片循环：请求取消后剩下的分片一个都不执行（模拟"取消不再写状态"）', () => {
    const ranges = chunkRanges(10, 3); // 0-3, 3-6, 6-9, 9-10
    expect(ranges).toEqual([
      [0, 3],
      [3, 6],
      [6, 9],
      [9, 10],
    ]);

    let cancelRequested = false;
    const written: number[] = [];
    for (const [start, end] of ranges) {
      if (!shouldApplyProgress({ ...newTask(1, 'x', 4), cancelRequested })) break;
      for (let i = start; i < end; i++) written.push(i);
      if (written.length >= 6) cancelRequested = true; // 用户在中途点了取消
    }
    // 只写了取消之前那两片；第三、第四片一条都没进去
    expect(written).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('分片粒度（设置项，不硬编码）', () => {
  it('非法值回落默认；1 是最细粒度；大值照收不设上限', () => {
    expect(parseChunkSize(null)).toBe(CHUNK_DEFAULT);
    expect(parseChunkSize('')).toBe(CHUNK_DEFAULT);
    expect(parseChunkSize('abc')).toBe(CHUNK_DEFAULT);
    expect(parseChunkSize('0')).toBe(CHUNK_DEFAULT);
    expect(parseChunkSize('-4')).toBe(CHUNK_DEFAULT);
    expect(parseChunkSize('1')).toBe(1);
    expect(parseChunkSize('100000')).toBe(100000);
    expect(parseChunkSize('7.9')).toBe(7);
    expect(parseChunkSize(null, 12)).toBe(12); // 各视图可有各自的出厂默认
  });

  it('分片切分覆盖全部条目、不重不漏，末尾一片可以不足', () => {
    expect(chunkRanges(0, 5)).toEqual([]);
    expect(chunkRanges(5, 5)).toEqual([[0, 5]]);
    expect(chunkRanges(7, 3)).toEqual([
      [0, 3],
      [3, 6],
      [6, 7],
    ]);
    const total = chunkRanges(100, 7).reduce((acc, [s, e]) => acc + (e - s), 0);
    expect(total).toBe(100);
  });
});
