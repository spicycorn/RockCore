/**
 * 删一个孔到底要清掉哪些表——这张清单不是抄来的，是从建表语句里推的。
 * 将来新增一张挂孔的表却忘了在这里被清理，用例会直接判红：这类漏清在界面上永远看不见，
 * 只会表现为「孔删了、报表里还留着它的数据」，等发现时已经分不清是谁的账。
 */

import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../../engine/config';
import { saveImport } from '../batches';
import { deleteBorehole } from '../boreholes';
import { SCHEMA_DDL } from '../schema';
import type { Sql } from '../sql';

/** 捕获每一条发往数据库的语句，并保留事务分组（原子性也在这里判） */
function captureSql() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const groups: { sql: string; params: unknown[] }[][] = [];
  const db: Sql = {
    execute: async (sql, bind) => {
      calls.push({ sql, params: bind ?? [] });
      return { rowsAffected: 1 };
    },
    select: async <T>(sql: string, bind?: unknown[]) => {
      calls.push({ sql, params: bind ?? [] });
      return [] as T[];
    },
    transaction: async (statements) => {
      const group = statements.map((st) => ({ sql: st.sql, params: st.params ?? [] }));
      groups.push(group);
      for (const st of group) calls.push(st);
      return statements.length;
    },
  };
  return { db, calls, groups };
}

/** 建表语句里带 borehole_id、或带 batch_id（经批次挂孔）的表，都算挂在这个孔身上 */
function tablesHangingOnBorehole(): string[] {
  const out: string[] = [];
  for (const m of SCHEMA_DDL.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(\w+)\s*\(([\s\S]*?)\n\)/gi)) {
    if (/\bborehole_id\b/.test(m[2]) || /\bbatch_id\b/.test(m[2])) out.push(m[1]);
  }
  return out;
}

const deletedTables = (calls: { sql: string }[]): Set<string> =>
  new Set(
    calls.map((c) => /^\s*DELETE\s+FROM\s+([A-Za-z_]\w*)/i.exec(c.sql)?.[1]).filter((t): t is string => t != null),
  );

describe('删一个孔的级联清理（清单由建表语句推导，防止加表漏清）', () => {
  it('deleteBorehole 覆盖每一张挂在孔上的表，且每张都以孔为条件', async () => {
    const must = [...tablesHangingOnBorehole(), 'boreholes'].sort();
    expect(must.length, '从建表语句里一张挂孔的表都没推出来，守卫会假绿').toBeGreaterThan(1);

    const { db, calls } = captureSql();
    await deleteBorehole(db, 42);

    const cleared = deletedTables(calls);
    const missing = must.filter((t) => !cleared.has(t));
    expect(missing, `删孔后这些表还留着孤儿数据：${missing.join('、')}（新增加挂孔的表要同时补清理）`).toEqual([]);

    // 更危险的是删没条件：那等于清库。每张表的 DELETE 都必须带孔条件。
    const unguarded = calls
      .map((c) => c.sql.trim())
      .filter((s) => /^DELETE\s+FROM\s+\w+/i.test(s))
      .filter((s) => !/borehole_id|WHERE\s+id\s*=\s*\?/i.test(s));
    expect(unguarded, `这些 DELETE 没有孔条件，会把整库清掉：\n${unguarded.join('\n')}`).toEqual([]);
  });

  it('三条清理语句的文字、顺序与参数被钉死（重构归一时不许有任何改动）', async () => {
    const { db, calls } = captureSql();
    await deleteBorehole(db, 7);
    const cleanup = calls
      .filter((c) => /DELETE FROM (segments|run_stats|import_batches)\b/i.test(c.sql))
      .map((c) => ({ sql: c.sql.replace(/\s+/g, ' ').trim(), params: c.params }));
    expect(cleanup).toEqual([
      { sql: 'DELETE FROM segments WHERE borehole_id = ?1', params: [7] },
      {
        sql: 'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id = ?1)',
        params: [7],
      },
      { sql: 'DELETE FROM import_batches WHERE borehole_id = ?1', params: [7] },
    ]);
  });
});

describe('重导入前的清理（换文件重导这一孔，不能顺手删掉照片和孔）', () => {
  const run = async () => {
    const box = captureSql();
    await saveImport(box.db, 42, { fileName: '某孔台账.xlsx', startDepth: 0, runCount: 0 }, [], [], defaultConfig());
    return box;
  };

  it('必须清干净旧的三段数据，否则新旧叠在一起', async () => {
    const { calls } = await run();
    const cleared = deletedTables(calls);
    for (const t of ['segments', 'run_stats', 'import_batches']) {
      expect(cleared.has(t), `重导入前没清 ${t}：旧的会和重导的叠在同一孔里`).toBe(true);
    }
  });

  it('不许碰 attachments 与 boreholes：照片和孔本身不属于导入产物', async () => {
    const { calls } = await run();
    const cleared = deletedTables(calls);
    for (const t of ['attachments', 'boreholes']) {
      expect(cleared.has(t), `重导入删掉了 ${t}：重导一个 Excel 不该把现场照片或这个孔抹掉`).toBe(false);
    }
  });

  it('清理与批次写入必须在同一次事务里（劈成两次会留下「清空了却没写进来」的洞）', async () => {
    const { groups } = await run();
    const atomic = groups.some(
      (g) =>
        g.some((s) => /DELETE FROM segments\b/i.test(s.sql)) &&
        g.some((s) => /INSERT INTO import_batches\b/i.test(s.sql)),
    );
    expect(atomic, '清理三句与 INSERT import_batches 不在同一个事务里：中途失败就会留下被清空的孔').toBe(true);
  });
});
