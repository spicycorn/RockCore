/**
 * 仅开发期用的假 IPC 桥 —— 不是业务逻辑来源。
 *
 * 用途：没有桌面壳时也在纯浏览器里把前端整体跑起来，逐屏截图做界面走查（六页的排布、
 * 字号、图标条、成果页上下分栏这些东西，只看代码判断不了）。
 * 它只回答"数据长什么样"：评分、判级、汇总口径永远只在 engine 与 Rust 那几处，这里一份都不复制。
 * 界面上跑的是夹具（假工程 DXK02，数据取自改版方案 3.1 的算例），不能当真实工程结果看。
 *
 * 生产构建必须完全剔除：main.tsx 只在 import.meta.env.DEV 且检测不到桌面壳时动态导入本文件；
 * 门禁按 DEV_MOCK_MARKER 搜产物，搜到就判红（见 engine/__tests__/repoTextGuards.test.ts）。
 */
export const DEV_MOCK_MARKER = 'ROCKCORE_DEV_MOCK';

import { MANUAL_SEEN_KEY, MANUAL_SEEN_MARK } from '../manual/manual';
import { LAST_BACKUP_KEY } from './backup';
import type { TabKey } from '../store/app';
import { VIEW_ORDER } from './views';

type Row = Record<string, unknown>;

const today = '2026-12-20T09:00:00Z';
/** 夹具里用到的枚举值全部按 engine/enums.ts 的编码写死（桥不 import 引擎，免得 dev 夹具拖进重组件） */
const CLASS = { III: 2, IV: 3 } as const;
const LEVEL = { Intact: 1, RelativelyIntact: 2, Poor: 3, RelativelyBroken: 4 } as const;

let nextId = 1000;
const newId = () => ++nextId;

/** 表名 → 行。列名逐条照抄 db/schema.ts（v11），不自造列。 */
const tables: Record<string, Row[]> = {
  projects: [
    {
      id: 1,
      project_number: 'SK-2026-007',
      name: '某水库枢纽工程勘察',
      phase: '详勘',
      cave_axis_azimuth: 132.5,
      survey_unit: 'XX 工程勘察院',
      compiler: '张工',
      reviewer: '李工',
      created_at: today,
    },
  ],
  boreholes: [
    {
      id: 10,
      project_id: 1,
      number: 'DXK02',
      orifice_elevation: 1052.4,
      total_depth: 330,
      measured_depth: 330,
      groundwater_depth: null,
      azimuth: 0,
      inclination_angle: -75,
      orifice_x: 51234.5,
      orifice_y: 88120.2,
      orifice_z: 1052.4,
    },
  ],
  import_batches: [
    { id: 20, borehole_id: 10, file_name: 'DXK02.xlsx', start_depth: 0, run_count: 55, imported_at: today },
  ],
  run_stats: [],
  segments: [],
  attachments: [],
  // 预置两条：不预置的话每次进浏览器都会先弹说明书、顶栏还会亮备份超期，逐屏走查全被挡住
  settings: [
    { key: MANUAL_SEEN_KEY, value: MANUAL_SEEN_MARK },
    { key: LAST_BACKUP_KEY, value: new Date().toISOString() },
  ],
};

// 55 个回次、每回次 6 m，正好铺满 330 m；逐段岩心长度只是形状，不参与任何判定。
for (let i = 0; i < 55; i++) {
  const depthStart = i * 6;
  const rqd = 20 + ((i * 17) % 70);
  tables.run_stats.push({
    id: newId(),
    batch_id: 20,
    run_no: i + 1,
    part_index: 1,
    part_total: 1,
    depth_start: depthStart,
    depth_end: depthStart + 6,
    run_length_m: 6,
    run_total_length_m: 6,
    frag_count: i % 4,
    frag_length_cm: 8 + (i % 9),
    pieces: JSON.stringify([2.4 - (i % 3) * 0.3, 1.6, 0.9, 0.6, 0.5]),
    total_pieces: 5,
    joint_count: 2 + (i % 4),
    rqd,
    avg_spacing_cm: 8 + ((i * 5) % 40),
    recovery: 88 + (i % 10),
    broken: i % 7 === 0 ? 1 : 0,
  });
}

/**
 * 7 段、Ⅲ 类 36 m / Ⅳ 类 294 m（方案 3.1 的算例）。
 * 每段的 F.0.2 参数与 basis 都取自内置方案的真实规则行（engine/f02Rules.ts），
 * 所以分段页与报表上那句话就是软件真会给的结论，不是随手编的。
 */
const SEGMENTS: Row[] = [
  {
    depth_start: 0,
    depth_end: 30,
    rock_class: CLASS.IV,
    integrity_level: LEVEL.Poor,
    rock_type: 1,
    structure_type: 9,
    hardness: 2,
    homogeneity: 1,
    groundwater: 1,
    rqd: 28,
    spacing_cm: 9,
    run_count: 5,
    total_pieces: 25,
    basis: '硬质岩·块裂结构·完整性差 → 查表规则8 → Ⅳ类',
  },
  {
    depth_start: 30,
    depth_end: 48,
    rock_class: CLASS.III,
    integrity_level: LEVEL.RelativelyIntact,
    rock_type: 1,
    structure_type: 3,
    hardness: 2,
    homogeneity: 1,
    groundwater: 1,
    rqd: 74,
    spacing_cm: 26,
    run_count: 4,
    total_pieces: 18,
    basis: '硬质岩·块状结构·较完整·中硬岩 → 查表规则2 → Ⅲ类',
  },
  {
    depth_start: 48,
    depth_end: 54,
    rock_class: CLASS.IV,
    integrity_level: LEVEL.Poor,
    rock_type: 1,
    structure_type: 7,
    hardness: 2,
    homogeneity: 2,
    groundwater: 1,
    rqd: 36,
    spacing_cm: 11,
    run_count: 4,
    total_pieces: 20,
    basis: '硬质岩·薄层状结构·完整性差·有软弱夹层 → 查表规则6 → Ⅳ类',
  },
  {
    depth_start: 54,
    depth_end: 72,
    rock_class: CLASS.III,
    integrity_level: LEVEL.Intact,
    rock_type: 2,
    structure_type: 1,
    hardness: 3,
    homogeneity: 1,
    groundwater: 1,
    rqd: 93,
    spacing_cm: 52,
    run_count: 3,
    total_pieces: 9,
    basis: '软质岩·整体状或巨厚层状结构·完整·较软岩·无地下水 → 查表规则11 → Ⅲ类',
  },
  {
    depth_start: 72,
    depth_end: 136,
    rock_class: CLASS.IV,
    integrity_level: LEVEL.RelativelyBroken,
    rock_type: 1,
    structure_type: 2,
    hardness: 2,
    homogeneity: 1,
    groundwater: 1,
    rqd: 15,
    spacing_cm: 5,
    total_pieces: 64,
    run_count: 11,
    basis: '硬质岩·碎裂结构·较破碎·无地下水 → 查表规则9 → Ⅳ类',
  },
  {
    depth_start: 136,
    depth_end: 196,
    rock_class: CLASS.IV,
    integrity_level: LEVEL.RelativelyIntact,
    rock_type: 2,
    structure_type: 11,
    hardness: 4,
    homogeneity: 1,
    groundwater: 1,
    rqd: 62,
    spacing_cm: 21,
    run_count: 10,
    total_pieces: 42,
    basis: '软质岩·块状或次块状结构·较完整·无地下水 → 查表规则12 → Ⅳ类',
  },
  {
    depth_start: 196,
    depth_end: 330,
    rock_class: CLASS.IV,
    integrity_level: LEVEL.Poor,
    rock_type: 2,
    structure_type: 13,
    hardness: 3,
    homogeneity: 1,
    groundwater: 1,
    rqd: 33,
    spacing_cm: 10,
    run_count: 18,
    total_pieces: 96,
    basis: '软质岩·薄层状或块裂结构·完整性差·较软岩·无地下水 → 查表规则14 → Ⅳ类',
  },
];
SEGMENTS.forEach((s, i) => {
  tables.segments.push({
    id: newId(),
    borehole_id: 10,
    batch_id: 20,
    seq: i + 1,
    thickness_m: (s.depth_end as number) - (s.depth_start as number),
    integrity_override: null,
    cave_angle_lt30: false,
    f02_profile: 'DL/T 5894-2025（内置）',
    adjust_note: null,
    updated_at: today,
    ...s,
  });
});

/** 只回答几条聚合查询（这些语句没有可认的表名，返回整表会算错）。 */
function scalarRow(sql: string): Row | null {
  const lower = sql.toLowerCase();
  if (lower.includes('attbytes'))
    return {
      attBytes: 0,
      attCount: tables.attachments.length,
      holes: tables.boreholes.length,
      runs: tables.run_stats.length,
      segs: tables.segments.length,
    };
  if (lower.includes('sqlite_version'))
    return {
      sqlite: '3.51.0（dev 桥夹具）',
      tables: Object.keys(tables).length,
      holes: tables.boreholes.length,
      segments: tables.segments.length,
    };
  if (lower.includes('integrity_override'))
    return { total: tables.segments.length, auto: tables.segments.length, override: 0 };
  // v10 迁移前的"剖面表里真画过东西吗"：夹具里没有那两张表，答 0 就对了
  if (lower.includes('sqlite_master') || /count\(\*\)\s+as\s+n/.test(lower)) return { n: 0 };
  return null;
}

/** 从 SQL 里认表名；够开发期看形状，不当它是 SQL 引擎。 */
function tableOf(sql: string): string | null {
  const m = /\b(?:FROM|INTO|UPDATE)\s+(?:"?([A-Za-z_][A-Za-z0-9_]*)"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(sql);
  if (!m) return null;
  for (const cand of [m[2], m[1]]) if (cand && cand.toLowerCase() in tables) return cand.toLowerCase();
  return null;
}

/** 只认 `WHERE 列 = ?N` 这一种等值条件（settings 按 key 取、按 id 取单行都走它）。 */
function filterRows(rows: Row[], sql: string, params: unknown[]): Row[] {
  const m = /where\s+"?([a-z_][a-z0-9_]*)"?\s*=\s*\?(\d*)/i.exec(sql);
  if (!m) return rows;
  const col = m[1].toLowerCase();
  const want = params[m[2] ? Number(m[2]) - 1 : 0];
  return rows.filter((r) => r[col] === want);
}

/** 真写入：INSERT 的列名与位置参数配对后落进内存表，"改完切走再切回还在"才是被真验证过。 */
function applyStatement(sql: string, params: unknown[]): number {
  const head = sql.trim().toLowerCase();
  if (head.startsWith('update')) {
    const m = /update\s+([a-z_][a-z0-9_]*)\s+set\s+(.+?)\s+where\s+([a-z_][a-z0-9_]*)\s*=\s*\?(\d*)/i.exec(sql);
    if (!m) return 0;
    const rows = tables[m[1].toLowerCase()] ?? [];
    const cols = m[2]
      .split(',')
      .map((c) => c.trim().split(/\s*=\s*/)[0])
      .filter(Boolean);
    const keyCol = m[3].toLowerCase();
    const keyVal = params[m[4] ? Number(m[4]) - 1 : cols.length];
    let n = 0;
    for (const row of rows) {
      if (row[keyCol] !== keyVal) continue;
      cols.forEach((c, i) => {
        row[c] = params[i];
      });
      n++;
    }
    return n;
  }
  const ins = /insert\s+into\s+([a-z_][a-z0-9_]*)\s*(?:\([^)]*\))?\s*values\s*\(([^)]*)\)/i.exec(sql);
  if (!ins) return 0;
  const name = ins[1].toLowerCase();
  const rows = tables[name];
  if (rows == null) return 0;
  const cols = ins[2]
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c !== '');
  const row: Row = {};
  if (cols.length === 0) return 0;
  // `INSERT INTO t (a,b) VALUES (?1,?2)` 与 `... values (?,?)` 两种写法：列名与参数按顺序配
  const colNames = /insert\s+into\s+[a-z_][a-z0-9_]*\s*\(([^)]*)\)/i.exec(sql);
  const names = colNames
    ? colNames[1]
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : [];
  names.forEach((c, i) => {
    row[c] = params[i];
  });
  if (row.id === undefined || row.id === null) row.id = newId();
  rows.push(row);
  return 1;
}

const dbPath = 'C:/devmock/RockCore/rockcore.db';
const bundleDir = 'C:/devmock/RockCore/resources/mcp-dsh-bundle';

function dispatch(cmd: string, args: Record<string, unknown>): unknown {
  const sql = typeof args.sql === 'string' ? args.sql : '';
  const params = Array.isArray(args.params) ? (args.params as unknown[]) : [];
  switch (cmd) {
    case 'db_select': {
      const s = scalarRow(sql);
      if (s != null) return [s];
      const t = tableOf(sql);
      return t ? filterRows(tables[t], sql, params).map((r) => ({ ...r })) : [];
    }
    case 'db_execute': {
      const rowsAffected = applyStatement(sql, params);
      return { lastInsertId: rowsAffected > 0 ? nextId : 0, rowsAffected };
    }
    case 'db_transaction': {
      const list = Array.isArray(args.statements) ? (args.statements as { sql: string; params?: unknown[] }[]) : [];
      return list.map((st) => ({ lastInsertId: nextId, rowsAffected: applyStatement(st.sql, st.params ?? []) }));
    }
    case 'db_sizes':
      return {
        dbPath,
        mainBytes: 262_144,
        walBytes: 32_768,
        shmBytes: 0,
        totalBytes: 294_912,
        pendingRestore: false,
      };
    case 'backup_database':
    case 'verify_backup':
      return {
        path: dbPath,
        size_bytes: 262_144,
        sqlite_version: '3.51.0（dev 桥夹具）',
        schema_version: 11,
        table_count: Object.keys(tables).length,
        integrity: 'ok',
      };
    case 'stage_restore':
      return {
        pendingPath: `${dbPath}.pending`,
        safetyPath: `${dbPath}.auto-20261220`,
        sourceSizeBytes: 262_144,
        tableCount: Object.keys(tables).length,
      };
    case 'dsh_bundle_status':
      return {
        dir: bundleDir,
        readme: `${bundleDir}/README.md`,
        files: ['README.md', 'deepseek-harness.json', 'SKILL.md'],
        ready: true,
      };
    case 'audit_tail':
      return {
        path: 'C:/devmock/RockCore/logs/mcp-audit.jsonl',
        items: [
          { at: Date.now() - 60_000, tool: 'import_preview', outcome: 'ok', ms: 412 },
          { at: Date.now() - 30_000, tool: 'segments_refresh', outcome: 'ok', ms: 27 },
          { at: Date.now() - 5_000, tool: 'segment_save_edits', outcome: 'ok', ms: 63 },
        ],
      };
    case 'read_file_bytes':
    case 'bundled_template':
      throw new Error(`${DEV_MOCK_MARKER}：浏览器里没有真实文件，导入走查请在桌面壳里做（桥不伪造 xlsx 字节）`);
    case 'write_file_bytes':
    case 'save_front_log':
      return null;
    case 'list_files_in_dir':
      return { files: [], truncated: false };
    case 'plugin:dialog|open':
    case 'plugin:dialog|save':
      return null;
    case 'plugin:dialog|message':
    case 'plugin:dialog|ask':
    case 'plugin:dialog|confirm':
      return true;
    case 'plugin:opener|open_url':
    case 'plugin:opener|open_path':
    case 'plugin:opener|reveal_item_in_dir':
      return null;
    case 'plugin:window|internal_current_window':
      return 1;
    case 'plugin:window|scale_factor':
      return 1.5;
    case 'plugin:window|inner_size':
    case 'plugin:window|outer_size':
      return { Width: 1440, Height: 900 };
    case 'plugin:window|outer_position':
      return { X: 0, Y: 0 };
    case 'plugin:window|is_maximized':
    case 'plugin:window|is_visible':
    case 'plugin:window|is_focused':
      return true;
    case 'plugin:webview|internal_get_current_webview':
      return 1;
    case 'plugin:event|listen':
    case 'plugin:event|unlisten':
    case 'plugin:event|emit':
      return 0;
    default:
      throw new Error(`${DEV_MOCK_MARKER}：命令「${cmd}」没有假实现——要么补上，要么说明这一屏不需要它`);
  }
}

const callbacks = new Map<number, (payload: unknown) => void>();
let nextCb = 1;

/** 装假 __TAURI_INTERNALS__。只允许由 main.tsx 在 DEV 且不在桌面壳时调用。 */
export function install(): void {
  const w = window as unknown as Record<string, unknown>;
  const internals = {
    invoke: async (cmd: string, payload?: unknown): Promise<unknown> =>
      dispatch(String(cmd), payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}),
    transformCallback: (cb?: (payload: unknown) => void) => {
      const id = nextCb++;
      if (cb) callbacks.set(id, cb);
      return id;
    },
    hasCallback: (id: number) => callbacks.has(id),
    runCallback: (id: number, payload?: unknown) => callbacks.get(id)?.(payload),
    registerPlugin: () => ({}),
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    image: { getImage: () => ({ width: 1, height: 1 }) },
    devMockMarker: DEV_MOCK_MARKER,
  };
  w.__TAURI_INTERNALS__ = internals;
  w.__TAURI_METADATA__ = internals.metadata;
  console.warn(`[dev 桥] 已安装假 IPC（${DEV_MOCK_MARKER}）：屏上的工程数据是夹具，不是真实库`);
}

/**
 * `?devtab=segments` 直接落那一页：无头截图逐屏取证要用（.build/tmp/ui-shots-check.mjs）。
 * 只有开发期、且装了这座桥时才认这个参数。
 */
export async function applyDevTab(): Promise<void> {
  const raw = new URLSearchParams(window.location.search).get('devtab');
  if (raw == null) return;
  if (!(VIEW_ORDER as readonly string[]).includes(raw)) {
    throw new Error(`${DEV_MOCK_MARKER}：devtab「${raw}」不是页面名，可用 ${VIEW_ORDER.join(' | ')}`);
  }
  const { useApp } = await import('../store/app');
  useApp.getState().setTab(raw as TabKey);
}
