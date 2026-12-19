/**
 * 孔参数落库层的空值语义测试（计划 2·S4 的验收依据）。
 *
 * 这里不连真库：repos 只依赖最小 Sql 接口（见文件头注释），用假 Sql 捕获真实 SQL 与绑定值，
 * 直接断言"模板没填的字段根本不进 UPDATE 语句"——这是现场最关心的行为：
 * 一张只填了水位与倾角的表，绝不能把办公室补过的孔口X/Y 清空。
 */
import { describe, expect, it } from 'vitest';
import { updateBoreholeParams, type BoreholeParamPatch, type Sql } from '../repos';

function fakeSql() {
  const calls: Array<{ sql: string; bind: unknown[] }> = [];
  const db: Sql = {
    execute: async (sql: string, bind?: unknown[]) => {
      calls.push({ sql, bind: bind ?? [] });
      return { rowsAffected: 1 };
    },
    select: async <T>(sql: string, bind?: unknown[]) => {
      calls.push({ sql, bind: bind ?? [] });
      return [] as T[];
    },
    transaction: async (statements) => {
      for (const st of statements) calls.push({ sql: st.sql, bind: st.params ?? [] });
      return statements.length;
    },
  };
  return { db, calls };
}

describe('updateBoreholeParams：模板参数区写孔参数', () => {
  it('只写模板里填了的字段；未填字段不进 SQL（不覆盖库里已有值）', async () => {
    const { db, calls } = fakeSql();
    const patch: BoreholeParamPatch = { groundwater_depth: 12.3, inclination_angle: 88 };
    const written = await updateBoreholeParams(db, 7, patch);

    expect(calls).toHaveLength(1);
    const { sql, bind } = calls[0];
    expect(sql).toContain('UPDATE boreholes SET');
    expect(sql).toContain('groundwater_depth = ?1');
    expect(sql).toContain('inclination_angle = ?2');
    expect(sql).not.toContain('orifice_x');
    expect(sql).not.toContain('orifice_y');
    expect(sql).not.toContain('orifice_elevation');
    expect(sql).not.toContain('measured_depth');
    expect(bind).toEqual([12.3, 88, 7]); // 末位是孔 id
    expect(written).toBe(2);
  });

  it('水位埋深 0 是有效值，必须写入（不能与"未填"混淆）', async () => {
    const { db, calls } = fakeSql();
    const written = await updateBoreholeParams(db, 3, { groundwater_depth: 0 });
    expect(calls[0].sql).toContain('groundwater_depth = ?1');
    expect(calls[0].bind).toEqual([0, 3]);
    expect(written).toBe(1);
  });

  it('全空补丁：一条 SQL 都不发，返回 0', async () => {
    const { db, calls } = fakeSql();
    const written = await updateBoreholeParams(db, 9, {
      orifice_x: null,
      orifice_y: null,
      azimuth: undefined,
    });
    expect(calls).toHaveLength(0);
    expect(written).toBe(0);
  });

  it('列名走白名单：patch 里混入的非法键不会被拼进 SQL', async () => {
    const { db, calls } = fakeSql();
    const patch = { groundwater_depth: 1, number: '恶意孔号', project_id: 999 } as unknown as BoreholeParamPatch;
    const written = await updateBoreholeParams(db, 5, patch);
    const { sql } = calls[0];
    expect(sql).toContain('groundwater_depth = ?1');
    expect(sql).not.toContain('number');
    expect(sql).not.toContain('project_id');
    expect(written).toBe(1);
  });
});
