/**
 * 数据按需加载的用例（计划 11·S4 的验收依据）。
 *
 * 还是走假 Sql：不连真库，但断言的是**真实 SQL 与调用次数**——
 * 现场在意的是"我只看分段页，软件别为回次明细把上千行连 pieces 一起拉过来"，
 * 以及"切孔切得快的时候，不能把上一个孔的结果贴到新孔上"。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { countRunStats, listRunStats, type Sql } from '../repos';
import { useApp } from '../../store/app';

/** 记录每一次 select 的 SQL 与绑定值，并按需返回行 */
function fakeSql(rowsByKeyword: Record<string, unknown[]> = {}) {
  const selects: Array<{ sql: string; bind: unknown[] }> = [];
  const db: Sql = {
    execute: async () => ({ rowsAffected: 1 }),
    select: async <T>(sql: string, bind?: unknown[]) => {
      selects.push({ sql, bind: bind ?? [] });
      for (const [keyword, rows] of Object.entries(rowsByKeyword)) {
        if (sql.includes(keyword)) return rows as T[];
      }
      return [] as T[];
    },
    transaction: async (statements) => statements.length,
  };
  return { db, selects };
}

// run_stats 全量查询的识别串：只有"把行拉出来"的列表查询才带排序键；
// 注意不能用 FROM run_stats rs —— COUNT 也从这个表数行，会把 COUNT 误算成全量查询。
const RUN_STATS_FULL = 'ORDER BY rs.depth_start';

describe('listRunStats / countRunStats 的取数形状', () => {
  it('列表查询列的是显式列，不是 rs.*（表加列不会把无关数据整列拖进前端）', async () => {
    const { db, selects } = fakeSql();
    await listRunStats(db, 7);
    expect(selects).toHaveLength(1);
    expect(selects[0].sql).not.toMatch(/select\s+rs\.\*/i);
    for (const col of ['rs.depth_start', 'rs.pieces', 'rs.avg_spacing_cm', 'rs.recovery']) {
      expect(selects[0].sql).toContain(col);
    }
    expect(selects[0].bind).toEqual([7]);
  });

  it('只要条数时走 COUNT，不碰 pieces', async () => {
    const { db, selects } = fakeSql({ 'COUNT(*)': [{ n: 987 }] });
    const n = await countRunStats(db, 3);
    expect(n).toBe(987);
    expect(selects[0].sql).toContain('COUNT(*)');
    expect(selects[0].sql).not.toContain('pieces');
    expect(selects[0].bind).toEqual([3]);
  });
});

describe('store 的按需取数', () => {
  beforeEach(() => {
    useApp.setState({
      runStats: [],
      runStatsLoaded: false,
      runStatsCount: 0,
      dataLoading: false,
      boreholeId: null,
      activeTab: 'settings',
    });
  });

  it('没打开回次明细页时，不发起 run_stats 全量查询，只用 COUNT 拿条数', async () => {
    const { db, selects } = fakeSql({ 'COUNT(*)': [{ n: 1000 }] });
    useApp.setState({ db, boreholeId: 11, activeTab: 'segments' });

    await useApp.getState().refreshBoreholeData();

    const runStatsQueries = selects.filter((s) => s.sql.includes(RUN_STATS_FULL));
    expect(runStatsQueries).toHaveLength(0);
    expect(selects.some((s) => s.sql.includes('COUNT(*)'))).toBe(true);
    expect(useApp.getState().runStatsCount).toBe(1000);
    expect(useApp.getState().runStatsLoaded).toBe(false);
    expect(useApp.getState().dataLoading).toBe(false);
  });

  it('停在回次明细页上切孔时会取数，并且只认"还是同一个孔"的结果', async () => {
    const { db, selects } = fakeSql({
      [RUN_STATS_FULL]: [
        {
          id: 1,
          batch_id: 1,
          run_no: 1,
          part_index: 1,
          part_total: 1,
          depth_start: 0,
          depth_end: 1,
          run_length_m: 1,
          run_total_length_m: 1,
          frag_count: 0,
          frag_length_cm: 0,
          pieces: '[]',
          total_pieces: 1,
          joint_count: 0,
          rqd: 0,
          avg_spacing_cm: 0,
          recovery: 100,
          broken: 0,
        },
      ],
      'COUNT(*)': [{ n: 1 }],
    });
    useApp.setState({ db, boreholeId: 11, activeTab: 'runs' });

    await useApp.getState().refreshBoreholeData();

    expect(selects.filter((s) => s.sql.includes(RUN_STATS_FULL))).toHaveLength(1);
    expect(useApp.getState().runStatsLoaded).toBe(true);
    expect(useApp.getState().runStats).toHaveLength(1);
  });

  it('ensureRunStats 只在第一次真正取数，重复调用不重跑', async () => {
    const { db, selects } = fakeSql({ [RUN_STATS_FULL]: [], 'COUNT(*)': [{ n: 0 }] });
    useApp.setState({ db, boreholeId: 12, activeTab: 'runs' });

    await useApp.getState().ensureRunStats();
    await useApp.getState().ensureRunStats();
    await useApp.getState().ensureRunStats();

    expect(selects.filter((s) => s.sql.includes(RUN_STATS_FULL))).toHaveLength(1);
    expect(useApp.getState().runStatsLoaded).toBe(true);
  });

  it('没有选中孔时清空明细与计数（不留上一个个孔的条数）', async () => {
    const { db } = fakeSql({ 'COUNT(*)': [{ n: 5 }] });
    useApp.setState({ db, boreholeId: null, runStats: [{ id: 9 } as never], runStatsCount: 5, runStatsLoaded: true });
    await useApp.getState().refreshBoreholeData();
    expect(useApp.getState().runStats).toEqual([]);
    expect(useApp.getState().runStatsCount).toBe(0);
    expect(useApp.getState().runStatsLoaded).toBe(false);
  });
});
