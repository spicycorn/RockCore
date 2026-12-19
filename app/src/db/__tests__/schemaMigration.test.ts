/**
 * 迁移守卫：每一级迁移都必须是"只加不减、只加不改语义"。
 *
 * 文件名字里不带版本号：每加一次迁移，带 vN 的文件名就会变成一句谎话。
 * 断言围绕"改了什么"而不是"改到第几版"——版本号一律用 SCHEMA_VERSION 常量推出来，
 * 下次 +1 时这里跟着走，而不是逼着人来改一个魔法数字。
 *
 * 当前最后一级（计划 10）：segments 加一列可空的 f02_profile（判定方案溯源）。
 * 它必须**可空且不带默认值**：改造前判的段就该是 NULL（界面显示"未记录方案"），
 * 给个默认值等于替所有历史数据谎称"当时用的是某套方案"。
 */

import { describe, expect, it } from 'vitest';
import { ensureSchema, SCHEMA_VERSION } from '../schema';

/** 跑一遍迁移，收集所有发给 SQLite 的语句与写回的版本号 */
async function migrateFrom(from: number): Promise<{ statements: string[]; joined: string; written: number }> {
  const statements: string[] = [];
  let written = -1;
  await ensureSchema(
    async (sql) => {
      statements.push(sql);
    },
    async () => from,
    async (v) => {
      written = v;
    },
  );
  return { statements, joined: statements.join('\n'), written };
}

const altersOf = (statements: readonly string[]): string[] => statements.filter((s) => /ALTER\s+TABLE/i.test(s));

const F02_PROFILE_ALTER = 'ALTER TABLE segments ADD COLUMN f02_profile TEXT';

describe('分级迁移：只新增表/列，不删不改既有语义', () => {
  it(`从上一级（v${SCHEMA_VERSION - 1}）升上来：只有 f02_profile 一条加列，且该列可空无默认`, async () => {
    const { statements, joined, written } = await migrateFrom(SCHEMA_VERSION - 1);
    expect(altersOf(statements)).toEqual([F02_PROFILE_ALTER]);
    // 可空、无默认值：历史段就该是 NULL，不能替它们编一个"当时用的方案"
    expect(F02_PROFILE_ALTER).not.toMatch(/NOT NULL|DEFAULT/i);
    // 溯源不许借用 basis：那一列每次分段页保存都会被分类依据整段覆盖
    expect(joined).not.toMatch(/ALTER TABLE segments ADD COLUMN basis/i);
    expect(joined).not.toMatch(/DROP|RENAME|MODIFY\s+COLUMN|TRUNCATE|DELETE\s+FROM|UPDATE\s+/i);
    expect(written).toBe(SCHEMA_VERSION);
  });

  it(`跨三级（v${SCHEMA_VERSION - 3}）升上来：ALTER 只有报表抬头三条 + 本级的溯源列，剖面表一条都没有`, async () => {
    const { statements } = await migrateFrom(SCHEMA_VERSION - 3);
    expect(altersOf(statements)).toEqual([
      "ALTER TABLE projects ADD COLUMN survey_unit TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN compiler TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE projects ADD COLUMN reviewer TEXT NOT NULL DEFAULT ''",
      F02_PROFILE_ALTER,
    ]);
    // 剖面那两张表到今天就该只有 CREATE，一条 ALTER 都不许有（"profile"这个词现在也被 f02_profile 列占了，
    // 所以这里按表名判，不能再用宽泛的 /profile/i）
    expect(altersOf(statements).some((s) => /profile_lines|profile_boundaries/i.test(s))).toBe(false);
  });

  it('新列同时写进建表 DDL：全新库不靠迁移也有这一列（v=0 分支只跑 DDL，一条 ALTER 都不该有）', async () => {
    const { statements, joined } = await migrateFrom(0);
    expect(joined).toMatch(/f02_profile\s+TEXT/);
    expect(altersOf(statements)).toEqual([]);
  });

  it('两张新表与两条按父键查询的索引都被建出来', async () => {
    const { joined } = await migrateFrom(SCHEMA_VERSION - 1);
    for (const need of [
      'CREATE TABLE IF NOT EXISTS profile_lines',
      'CREATE TABLE IF NOT EXISTS profile_boundaries',
      'CREATE INDEX IF NOT EXISTS idx_profile_lines_project ON profile_lines(project_id)',
      'CREATE INDEX IF NOT EXISTS idx_profile_boundaries_line ON profile_boundaries(line_id)',
    ]) {
      expect(joined).toContain(need);
    }
  });

  it('两条外键都带 ON DELETE CASCADE：删项目或删剖面线不留孤儿界线', async () => {
    const { joined } = await migrateFrom(0); // 全新库走同一份 DDL
    expect(joined).toContain('REFERENCES projects(id) ON DELETE CASCADE');
    expect(joined).toContain('REFERENCES profile_lines(id) ON DELETE CASCADE');
    // 界线 kind 只允许 polyline / polygon：写错在库里就被挡住，而不是画出一条没有含义的线
    expect(joined).toContain("CHECK (kind IN ('polyline', 'polygon'))");
  });

  it('既有表没有被这级重件重建：仍然只是 CREATE IF NOT EXISTS', async () => {
    const { joined } = await migrateFrom(0);
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS segments');
    expect(joined).toContain('CREATE TABLE IF NOT EXISTS projects');
    // 没有任何"裸 CREATE TABLE"（不带 IF NOT EXISTS）——那意味着有人在重建表
    expect(joined).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
  });

  it('已经是当前版本时不再写版本号，且重跑只有建表与 PRAGMA（幂等，重启不炸）', async () => {
    const again = await migrateFrom(SCHEMA_VERSION);
    expect(again.written).toBe(-1); // setVersion 没被调用：说明没有假称"我迁移过了"
    expect(again.statements.filter((s) => /ALTER|DROP|RENAME|INSERT|UPDATE\s|DELETE\s+FROM/i.test(s))).toEqual([]);
    expect(again.statements.filter((s) => /CREATE TABLE IF NOT EXISTS/i.test(s)).length).toBeGreaterThanOrEqual(8);
  });
});
