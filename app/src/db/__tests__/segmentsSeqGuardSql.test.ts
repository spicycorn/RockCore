/**
 * 段号守护 SQL 的实机验证（报告 D-01）。
 *
 * 这三步是给旧库跑的真 SQL（迁移只有 exec 一条通道，没有查询能力）。用桩测它等于自己再写一遍
 * SQL 解释器——测不出真东西。所以这里用 Node 自带的 SQLite 真跑：造一个"1,3,3,4"的重号旧库，
 * 跑完必须 1..n 且与深度同序，那个唯一索引还得真的拒掉重复。
 * 本机 Node 太旧没有 node:sqlite 时整个 describe 跳过并说明，不假绿。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { SEGMENTS_SEQ_GUARD_SQL } from '../schema';

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): { all(): Record<string, unknown>[]; run(): void };
};

let DatabaseSync: (new (path: string) => SqliteDb) | null = null;
let skipReason = '';

beforeAll(async () => {
  try {
    // 本项目不装 @types/node：模块名走变量，TS 就不去解析这个说明符（运行时仍是 node:sqlite）
    const spec = 'node:sqlite';
    const mod = (await import(spec)) as { DatabaseSync?: new (path: string) => SqliteDb };
    if (mod.DatabaseSync == null) throw new Error('没有 DatabaseSync');
    DatabaseSync = mod.DatabaseSync;
  } catch {
    skipReason = '本机 Node 没有可用的 node:sqlite，这段真 SQL 验证跳过了（不是通过）';
  }
});

/** 旧库的样子：hole 1 因为历史 bug 出现重号 3、缺号 2；hole 2 只有一段但段号是老的 9 */
function legacyDb(): SqliteDb {
  const db = new DatabaseSync!(':memory:');
  db.exec(
    'CREATE TABLE segments (id INTEGER PRIMARY KEY, borehole_id INTEGER NOT NULL, depth_start REAL NOT NULL, seq INTEGER NOT NULL)',
  );
  const seed: [number, number, number, number][] = [
    [1, 1, 0, 1],
    [2, 1, 2, 3],
    [3, 1, 4, 3], // 重号
    [4, 1, 6, 4],
    [5, 2, 0, 9],
  ];
  for (const [id, hole, depth, seq] of seed) {
    db.prepare(
      `INSERT INTO segments (id, borehole_id, depth_start, seq) VALUES (${id}, ${hole}, ${depth}, ${seq})`,
    ).run();
  }
  return db;
}

const ordered = (db: SqliteDb, hole: number): number[] =>
  db
    .prepare(`SELECT seq FROM segments WHERE borehole_id = ${hole} ORDER BY depth_start`)
    .all()
    .map((r) => Number(r.seq));

describe('段号守护三步（迁移用的纯 SQL）', () => {
  it('旧库的重号缺号被修成 1..n，且与深度同序；负数暂存区不留残留', () => {
    if (skipReason) throw new Error(skipReason);
    const db = legacyDb();
    for (const stmt of SEGMENTS_SEQ_GUARD_SQL) db.exec(stmt);
    expect(ordered(db, 1)).toEqual([1, 2, 3, 4]);
    expect(ordered(db, 2)).toEqual([1]); // 重排是按孔分区的，不许把别的孔也拖成同一个号
    const leftovers = db.prepare('SELECT count(*) AS n FROM segments WHERE seq < 0').all();
    expect(Number(leftovers[0].n)).toBe(0);
  });

  it('第三步真的建出唯一索引：再塞一条重号必须被数据库拒掉', () => {
    if (skipReason) throw new Error(skipReason);
    const db = legacyDb();
    for (const stmt of SEGMENTS_SEQ_GUARD_SQL) db.exec(stmt);
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r) => String(r.name));
    expect(names).toContain('uq_segments_borehole_seq');
    expect(() =>
      db.prepare('INSERT INTO segments (borehole_id, depth_start, seq) VALUES (1, 99, 2)').run(),
    ).toThrowError();
    // 换个孔就不算重号：唯一约束是 (borehole_id, seq)
    expect(() =>
      db.prepare('INSERT INTO segments (borehole_id, depth_start, seq) VALUES (2, 99, 2)').run(),
    ).not.toThrowError();
  });

  it('守护 SQL 的顺序不能反：重排必须在建唯一索引之前', () => {
    // 这条锁的是"为什么不在 DDL 里直接建索引"：旧库正带着重号，先建索引会当场失败。
    const idx = SEGMENTS_SEQ_GUARD_SQL.findIndex((s) => /CREATE UNIQUE INDEX/.test(s));
    expect(idx).toBe(SEGMENTS_SEQ_GUARD_SQL.length - 1);
    expect(SEGMENTS_SEQ_GUARD_SQL.slice(0, idx).every((s) => /UPDATE segments/.test(s))).toBe(true);
  });
});
