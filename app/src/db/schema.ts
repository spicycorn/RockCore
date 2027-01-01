/**
 * SQLite 模式定义与建表（幂等 DDL + user_version 迁移）。
 * 不依赖插件的迁移机制：Rust 侧保持零业务逻辑。
 */

/** 当前模式版本；后续结构变更时递增并补 migrate() 分支 */
// v6：segments 增 adjust_note（计划 4·人工拆段/合并的溯源专用列）。
// 为什么单独加列而不复用 basis：分段页 Ctrl+S 会把「分类依据」整段覆盖进 basis，
// 人工调整来源写在那里第二天就没了——溯源必须是自己的列。
// v7：projects 增 survey_unit / compiler / reviewer 三列（计划 6·成果报表的抬头字段）。
// 三列都可留空：报表抬头按「项目字段 > 全局默认 > 空串（导出后手签）」三层兜底，
// 所以这里必须是 DEFAULT ''，不能拿 NULL 当"没填"——NULL 与空串在报表里是两种含义就糟了。
// v11：段号 (borehole_id, seq) 加唯一索引，并把旧库里已经重号/缺号的 seq 按深度顺序重排一次
//      （报告 D-01：拆分再合并后 seq 变成 1,3,3,4…）。索引不能在重排之前建——旧库正带着重号，
//      直接建会失败，所以这一步不走 DDL，走 SEGMENTS_SEQ_GUARD_SQL。
export const SCHEMA_VERSION = 11;

/**
 * 旧库段号修复 + 唯一索引兜底（报告 D-01）。三步顺序不能反：
 * ① 与深度顺序不符的段先落到负数暂存区（这样中途不会撞 (borehole_id, seq) 唯一索引）；
 * ② 负数翻正，就是最终段号；③ 最后才建唯一索引。
 * 迁移只有 exec 这一条通道（没有查询能力），所以这一段是纯 SQL；
 * 日常拆段/合并走 db/segments.ts 的 resequenceOps（同一句"按深度 1..n"，只是那里能拿到行）。
 */
export const SEGMENTS_SEQ_GUARD_SQL: readonly string[] = [
  `WITH ranked AS (
     SELECT id AS rid, ROW_NUMBER() OVER (PARTITION BY borehole_id ORDER BY depth_start, id) AS rn FROM segments
   )
   UPDATE segments SET seq = -(SELECT rn FROM ranked WHERE ranked.rid = segments.id)
    WHERE seq <> (SELECT rn FROM ranked WHERE ranked.rid = segments.id)`,
  'UPDATE segments SET seq = -seq WHERE seq < 0',
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_segments_borehole_seq ON segments(borehole_id, seq)',
];

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS projects (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  project_number    TEXT NOT NULL DEFAULT '',
  name              TEXT NOT NULL,
  phase             TEXT NOT NULL DEFAULT '',
  cave_axis_azimuth REAL,
  survey_unit       TEXT NOT NULL DEFAULT '',
  compiler          TEXT NOT NULL DEFAULT '',
  reviewer          TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boreholes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id        INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number            TEXT NOT NULL,
  orifice_elevation REAL,
  total_depth       REAL,
  measured_depth    REAL,
  groundwater_depth REAL,
  azimuth           REAL,
  inclination_angle REAL,
  orifice_x         REAL,
  orifice_y         REAL,
  orifice_z         REAL
);

CREATE TABLE IF NOT EXISTS import_batches (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  borehole_id  INTEGER NOT NULL REFERENCES boreholes(id) ON DELETE CASCADE,
  file_name    TEXT NOT NULL,
  imported_at  TEXT NOT NULL,
  start_depth  REAL NOT NULL DEFAULT 0,
  run_count    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS run_stats (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id           INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  run_no             INTEGER NOT NULL,
  part_index         INTEGER NOT NULL DEFAULT 1,
  part_total         INTEGER NOT NULL DEFAULT 1,
  depth_start        REAL NOT NULL,
  depth_end          REAL NOT NULL,
  run_length_m       REAL NOT NULL,
  run_total_length_m REAL NOT NULL,
  frag_count         INTEGER,
  frag_length_cm     REAL,
  pieces             TEXT NOT NULL DEFAULT '[]',
  total_pieces       INTEGER NOT NULL,
  joint_count        INTEGER NOT NULL,
  rqd                REAL NOT NULL,
  avg_spacing_cm     REAL NOT NULL,
  recovery           REAL,
  broken             INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS segments (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  borehole_id        INTEGER NOT NULL REFERENCES boreholes(id) ON DELETE CASCADE,
  batch_id           INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  seq                INTEGER NOT NULL,
  depth_start        REAL NOT NULL,
  depth_end          REAL NOT NULL,
  thickness_m        REAL NOT NULL,
  run_count          INTEGER NOT NULL,
  total_pieces       INTEGER NOT NULL,
  spacing_cm         REAL NOT NULL,
  rqd                REAL NOT NULL,
  integrity_level    INTEGER NOT NULL,
  integrity_override INTEGER,
  rock_type          INTEGER NOT NULL DEFAULT 0,
  structure_type     INTEGER NOT NULL DEFAULT 0,
  hardness           INTEGER NOT NULL DEFAULT 0,
  homogeneity        INTEGER NOT NULL DEFAULT 0,
  groundwater        INTEGER NOT NULL DEFAULT 0,
  cave_angle_lt30    INTEGER,
  rock_class         INTEGER,
  basis              TEXT,
  /** 判定出这条围岩类别时生效的表 F.0.2 方案名（计划 10 溯源专用列，v9 起）。
   *  不能塞进 basis：分段页 Ctrl+S 会用分类依据整段覆盖 basis，方案名当天就被冲掉。 */
  f02_profile        TEXT,
  /** 人工拆分/合并的溯源说明（时间、来源段、跨拆分点按比例摊派的回次）；自动写入，分类保存不会覆盖它 */
  adjust_note        TEXT,
  updated_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_boreholes_project ON boreholes(project_id);
CREATE INDEX IF NOT EXISTS idx_batches_borehole  ON import_batches(borehole_id);
CREATE INDEX IF NOT EXISTS idx_runstats_batch    ON run_stats(batch_id);
CREATE INDEX IF NOT EXISTS idx_segments_borehole ON segments(borehole_id);

-- 钻孔附件（岩心照片等）：base64 内嵌存储，只做预览查看，不与数据行绑定
CREATE TABLE IF NOT EXISTS attachments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  borehole_id  INTEGER NOT NULL REFERENCES boreholes(id) ON DELETE CASCADE,
  file_name    TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  data_b64     TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_borehole ON attachments(borehole_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** 幂等建表 + 版本迁移入口 */
export async function ensureSchema(
  exec: (sql: string) => Promise<unknown>,
  queryVersion: () => Promise<number>,
  setVersion: (v: number) => Promise<unknown>,
  /** 真正动旧库之前的一次机会（删表这类不可逆迁移要在这里先留底；抛错就不迁移） */
  beforeMigrate?: (from: number) => Promise<void>,
): Promise<void> {
  await exec('PRAGMA foreign_keys = ON');
  const v = await queryVersion();
  if (v === 0) {
    // 全新库：直接建到当前版本
    for (const stmt of splitStatements(SCHEMA_DDL)) await exec(stmt);
    for (const stmt of SEGMENTS_SEQ_GUARD_SQL) await exec(stmt); // 空表：前两步不动一行，只把唯一索引建上
    await setVersion(SCHEMA_VERSION);
    return;
  }
  // 旧库：先补建缺失表（IF NOT EXISTS 幂等），再按版本逐级迁移
  for (const stmt of splitStatements(SCHEMA_DDL)) await exec(stmt);
  if (v < SCHEMA_VERSION) {
    await beforeMigrate?.(v);
    // v3：run_stats 增取芯率列（少记不再警告，改记取芯率）
    if (v < 3) await exec('ALTER TABLE run_stats ADD COLUMN recovery REAL');
    // v4：run_stats 增破碎段标记列（v13 模板「长度，破碎」记录）
    if (v < 4) await exec('ALTER TABLE run_stats ADD COLUMN broken INTEGER NOT NULL DEFAULT 0');
    // v5：boreholes 增测量深度列（孔深改为 Σ回次进尺 自动计算，测量深度仅作核对）；
    //     地下水旧「潮湿/渗水(2)」并入「有水(3)」——规范只区分有/无
    if (v < 5) {
      await exec('ALTER TABLE boreholes ADD COLUMN measured_depth REAL');
      await exec('UPDATE segments SET groundwater = 3 WHERE groundwater = 2');
    }
    // v6：segments 增人工调整溯源列（只加列，不动任何既有列语义）
    if (v < 6) await exec('ALTER TABLE segments ADD COLUMN adjust_note TEXT');
    // v7：projects 增报表抬头三列（同样只加列，带默认值所以旧行立刻可用）
    if (v < 7) {
      await exec("ALTER TABLE projects ADD COLUMN survey_unit TEXT NOT NULL DEFAULT ''");
      await exec("ALTER TABLE projects ADD COLUMN compiler TEXT NOT NULL DEFAULT ''");
      await exec("ALTER TABLE projects ADD COLUMN reviewer TEXT NOT NULL DEFAULT ''");
    }
    // v9（计划 10）：segments 增判定方案溯源列 f02_profile（只加列，不动任何既有列语义）。
    //     旧库这一列是 NULL = 改造之前判的，界面显示"未记录方案"——不猜、不回填。
    if (v < 9) await exec('ALTER TABLE segments ADD COLUMN f02_profile TEXT');
    // v10：图件功能退出，剖面线与人工地层界线两张表一起删掉（先由 beforeMigrate 留一份备份）。
    //     旧库升到这一版就再也读不到这两张表；新库的 DDL 里根本没有它们。
    if (v < 10) {
      await exec('DROP TABLE IF EXISTS profile_boundaries');
      await exec('DROP TABLE IF EXISTS profile_lines');
    }
    // v11：先把段号按深度重排回 1..n，再上唯一索引（顺序反了建索引会因重号直接失败）
    if (v < 11) {
      for (const stmt of SEGMENTS_SEQ_GUARD_SQL) await exec(stmt);
    }
    await setVersion(SCHEMA_VERSION);
  }
}

/** 按分号拆分 DDL（本文件 DDL 无字符串内分号，简单拆分即可） */
export function splitStatements(sql: string): string[] {
  return sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
