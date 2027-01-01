/**
 * 迁移守卫：改结构必须看得见、说得清，而且不许顺手带走别的东西。
 *
 * 文件名字里不带版本号：每加一次迁移，带 vN 的文件名就会变成一句谎话。
 * 断言围绕"改了什么"而不是"改到第几版"——版本号一律用 SCHEMA_VERSION 常量推出来，
 * 下次 +1 时这里跟着走，而不是逼着人来改一个魔法数字。
 *
 * 现行最后一级：图件功能退出，剖面线与人工地层界线两张表删掉。
 * 这是**唯一被批准的删表**，因此这里把它钉死：只许删这两张、只许用 DROP TABLE IF EXISTS、
 * 动它之前必须先过一次留底钩子；项目/钻孔/批次/回次/分段/附件/设置这些装数据的表一条都不许碰。
 */

import { describe, expect, it, vi } from 'vitest';
import { ensureSchema, SCHEMA_VERSION, splitStatements } from '../schema';

/** 跑一遍迁移，收集所有发给 SQLite 的语句、写回的版本号与留底钩子的调用 */
async function migrateFrom(from: number): Promise<{
  statements: string[];
  joined: string;
  written: number;
  beforeMigrate: ReturnType<typeof vi.fn>;
}> {
  const statements: string[] = [];
  const beforeMigrate = vi.fn(async () => undefined);
  let written = -1;
  await ensureSchema(
    async (sql) => {
      statements.push(sql);
    },
    async () => from,
    async (v) => {
      written = v;
    },
    beforeMigrate,
  );
  return { statements, joined: statements.join('\n'), written, beforeMigrate };
}

const altersOf = (statements: readonly string[]): string[] => statements.filter((s) => /ALTER\s+TABLE/i.test(s));
const dropsOf = (statements: readonly string[]): string[] => statements.filter((s) => /DROP\s+TABLE/i.test(s));

const F02_PROFILE_ALTER = 'ALTER TABLE segments ADD COLUMN f02_profile TEXT';
const PROFILE_DROPS = ['DROP TABLE IF EXISTS profile_boundaries', 'DROP TABLE IF EXISTS profile_lines'];
/** 装数据的表：迁移里出现任何一条关于它们的 DROP / RENAME / 重建，都是事故 */
const DATA_TABLES = ['projects', 'boreholes', 'import_batches', 'run_stats', 'segments', 'attachments', 'settings'];

describe('分级迁移：加列要指名，删表只许删已退出的那两张', () => {
  it(`从上一级（v${SCHEMA_VERSION - 1}）升上来：不发加列，只删两张表，并且先过一次留底钩子`, async () => {
    const { statements, joined, written, beforeMigrate } = await migrateFrom(SCHEMA_VERSION - 1);
    expect(altersOf(statements)).toEqual([]);
    expect(dropsOf(statements)).toEqual(PROFILE_DROPS);
    expect(beforeMigrate).toHaveBeenCalledTimes(1);
    // 删表用 IF EXISTS：库是从 v8 之前升上来的、或压根没画过剖面的老库，没有这两张表也不能炸
    for (const d of PROFILE_DROPS) expect(d).toMatch(/IF EXISTS/);
    expect(joined).not.toMatch(/RENAME|MODIFY\s+COLUMN|TRUNCATE|DELETE\s+FROM|UPDATE\s+/i);
    expect(written).toBe(SCHEMA_VERSION);
  });

  it('唯一被批准的删除就是这两张：数据表一条都不许出现在 DROP / 重建里', async () => {
    const { statements, joined } = await migrateFrom(1);
    const allDrops = dropsOf(statements);
    expect(allDrops).toEqual(PROFILE_DROPS);
    for (const t of DATA_TABLES) {
      expect(
        allDrops.some((s) => new RegExp(`DROP\\s+TABLE[^;]*\\b${t}\\b`, 'i').test(s)),
        `要动 ${t}？`,
      ).toBe(false);
    }
    // 也没有重建式迁移（先建新表再改名顶替），那等于把旧数据换了一种写法
    expect(joined).not.toMatch(/RENAME TABLE|ALTER TABLE[^;]*RENAME TO/i);
  });

  it(`跨多级（v${SCHEMA_VERSION - 4}）升上来：ALTER 只有报表抬头三条 + 溯源列，剖面表一条 ALTER 都没有`, async () => {
    const { statements } = await migrateFrom(SCHEMA_VERSION - 4);
    expect(altersOf(statements)).toEqual([
      "ALTER TABLE projects ADD COLUMN survey_unit TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN compiler TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN reviewer TEXT NOT NULL DEFAULT ''",
      F02_PROFILE_ALTER,
    ]);
    // 剖面那两张表到今天就该只有被删，一条 ALTER 都不许有
    expect(altersOf(statements).some((s) => /profile_lines|profile_boundaries/i.test(s))).toBe(false);
  });

  it('溯源列同时写进建表 DDL：全新库不靠迁移也有这一列（v=0 分支只跑 DDL，不加列也不删表）', async () => {
    const { statements, joined, beforeMigrate } = await migrateFrom(0);
    expect(joined).toMatch(/f02_profile\s+TEXT/);
    expect(altersOf(statements)).toEqual([]);
    expect(dropsOf(statements)).toEqual([]);
    expect(beforeMigrate).not.toHaveBeenCalled(); // 新库没东西可留底
  });

  it('已退出的两张表在建表 DDL 里彻底消失：新库不会被重新建出来', async () => {
    const { joined } = await migrateFrom(0);
    for (const gone of ['profile_lines', 'profile_boundaries']) {
      expect(joined).not.toContain(`CREATE TABLE IF NOT EXISTS ${gone}`);
      expect(
        splitStatements(joined).some((s) => s.includes(gone)),
        `${gone} 还留在 DDL 里`,
      ).toBe(false);
    }
  });

  it('数据表的外键仍然带 ON DELETE CASCADE：删孔不留孤儿回次、分段与附件', async () => {
    const { joined } = await migrateFrom(0); // 全新库走同一份 DDL
    expect(joined).toContain('REFERENCES projects(id) ON DELETE CASCADE');
    expect(joined).toContain('REFERENCES boreholes(id) ON DELETE CASCADE');
  });

  it('既有表没有被这级重建：仍然只是 CREATE IF NOT EXISTS', async () => {
    const { joined } = await migrateFrom(0);
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS segments');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS projects');
    // 没有任何"裸 CREATE TABLE"（不带 IF NOT EXISTS）——那意味着有人在重建表
    expect(joined).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
  });

  it('已经是当前版本时不再写版本号，也不留底、不删表、不加列（幂等，重启不炸）', async () => {
    const again = await migrateFrom(SCHEMA_VERSION);
    expect(again.written).toBe(-1); // setVersion 没被调用：说明没有假称"我迁移过了"
    expect(again.beforeMigrate).not.toHaveBeenCalled();
    expect(again.statements.filter((s) => /ALTER|DROP|RENAME|INSERT|UPDATE\s|DELETE\s+FROM/i.test(s))).toEqual([]);
    expect(again.statements.filter((s) => /CREATE TABLE IF NOT EXISTS/i.test(s)).length).toBeGreaterThanOrEqual(7);
  });
});
