/**
 * 数据库打开与 Sql 适配（Tauri 运行时专用；SQL 与判级口径都在分域模块与 schema）。
 *
 * 连接由 Rust 侧 setup 打开（单连接 + 互斥锁，位置=软件根目录，见 src-tauri/src/sql.rs），
 * 这里把数据层依赖的最小 Sql 接口适配到三个命令：db_execute / db_select / db_transaction。
 */

import { invoke } from '@tauri-apps/api/core';
import { ensureSchema, SCHEMA_VERSION } from './schema';
import type { Sql } from './index';
import { getSetting, setSetting } from './index';
import {
  defaultConfig,
  defaultIntegrityCriteria,
  ensureDefaults,
  legacyIntegrityCriteriaV1,
  type RockSpecificationConfig,
} from '../engine/config';

export const CONFIG_SETTING_KEY = 'spec_config_v1';

let dbPromise: Promise<Sql> | null = null;

/** 打开（并初始化）应用数据库，单例 */
export function openDatabase(): Promise<Sql> {
  dbPromise ??= (async () => {
    const db: Sql = {
      execute: (sql, bind) => invoke('db_execute', { sql, params: bind ?? [] }),
      select: <T>(sql: string, bind?: unknown[]) => invoke<T[]>('db_select', { sql, params: bind ?? [] }),
      transaction: (statements) =>
        invoke('db_transaction', { statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) }),
    };
    await ensureSchema(
      (sql) => db.execute(sql),
      async () => {
        const rows = await db.select<Record<string, number>>('PRAGMA user_version');
        const first = rows[0];
        const key = first ? Object.keys(first)[0] : undefined;
        return first && key != null ? Number(first[key]) : 0;
      },
      (v) => db.execute(`PRAGMA user_version = ${Math.trunc(v)}`),
      () => backupBeforeDrop(db),
    );
    return db;
  })();
  return dbPromise;
}

/**
 * v10 会删掉剖面线与人工地层界线两张表。表里真画过东西的库，先按软件自己的备份方式
 * （VACUUM INTO 单文件，含未落盘的 WAL 写入）在库旁边留一份 `pre-migrate-v10-*.db`。
 * 留不下来就抛错中止启动——宁可不迁移，也不能让人丢数据。
 */
async function backupBeforeDrop(db: Sql): Promise<void> {
  const tables = await db.select<{ n: number }>(
    "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('profile_lines', 'profile_boundaries')",
  );
  if (Number(tables[0]?.n ?? 0) === 0) return;
  const rows = await db.select<{ n: number }>(
    'SELECT (SELECT count(*) FROM profile_lines) + (SELECT count(*) FROM profile_boundaries) AS n',
  );
  if (Number(rows[0]?.n ?? 0) === 0) return;
  const sizes = await invoke<{ dbPath: string }>('db_sizes');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = sizes.dbPath.replace(/[\\/][^\\/]*$/, '');
  await invoke('backup_database', { dest: `${dir}/pre-migrate-v10-${stamp}.db` });
}

/** 读取判定配置（缺失字段补默认；用户改过的不覆盖） */
export async function loadConfig(db: Sql): Promise<RockSpecificationConfig> {
  const raw = await getSetting(db, CONFIG_SETTING_KEY);
  if (raw == null) return defaultConfig();
  try {
    const config = ensureDefaults(JSON.parse(raw) as Partial<RockSpecificationConfig>);
    // 迁移：库里存的判定表若与旧版内置默认表逐字段相同，说明用户从未编辑过，
    // 直接换成现行规范（DL/T 5894-2025 表 F.0.4）默认表；用户改过的不动。
    if (JSON.stringify(config.integrityLevelCriteria) === JSON.stringify(legacyIntegrityCriteriaV1())) {
      config.integrityLevelCriteria = defaultIntegrityCriteria();
    }
    return config;
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(db: Sql, config: RockSpecificationConfig): Promise<void> {
  return setSetting(db, CONFIG_SETTING_KEY, JSON.stringify(config));
}

export { SCHEMA_VERSION };
