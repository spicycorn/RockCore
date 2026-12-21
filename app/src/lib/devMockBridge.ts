/**
 * 仅开发期可视化用的假 IPC 桥 —— 不是业务逻辑来源。
 *
 * 用途：在纯浏览器（没有 Tauri 桌面壳）里把前端整体跑起来，好让无头浏览器逐屏截图做界面走查。
 * 它只回答"数据长什么样"，不实现任何评分、判级、汇总规则；那些永远留在 engine 与 Rust 侧。
 * 生产构建必须完全剔除本文件：入口只在 import.meta.env.DEV 且检测不到桌面壳时才动态导入它，
 * 门禁会用下方唯一标记搜索 dist，搜到就判红。
 */
import { AI_WRITE_TOOL_NAMES, gateDecision } from './aiGate';
import type { AiMode } from './aiMode';
export const DEV_MOCK_MARKER = 'ROCKCORE_DEV_MOCK';

import ExcelJS from 'exceljs';

type Row = Record<string, unknown>;

let nextId = 1000;
const newId = () => ++nextId;
const today = '2026-12-20T09:00:00Z';

/** 表名 → 行。字段名逐条照抄 db/schema.ts（v9），不自造列。 */
const tables: Record<string, Row[]> = {
  projects: [
    {
      id: 1,
      project_number: 'ZK-2026-014',
      name: '某水库大坝右岸勘查区',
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
      number: 'ZK1',
      orifice_elevation: 412.6,
      total_depth: 60,
      measured_depth: 58.4,
      groundwater_depth: 12.3,
      azimuth: 0,
      inclination_angle: -78,
      orifice_x: 51234.5,
      orifice_y: 88120.2,
      orifice_z: 412.6,
    },
    {
      id: 11,
      project_id: 1,
      number: 'ZK2',
      orifice_elevation: 409.8,
      total_depth: 45,
      measured_depth: 42.1,
      groundwater_depth: 9.6,
      azimuth: 0,
      inclination_angle: -82,
      orifice_x: 51268.9,
      orifice_y: 88155.7,
      orifice_z: 409.8,
    },
    {
      id: 12,
      project_id: 1,
      number: 'ZK3',
      orifice_elevation: 407.2,
      total_depth: 30,
      measured_depth: 28.5,
      groundwater_depth: 6.1,
      azimuth: 0,
      inclination_angle: -85,
      orifice_x: 51301.2,
      orifice_y: 88189.4,
      orifice_z: 407.2,
    },
  ],
  import_batches: [
    { id: 20, borehole_id: 10, file_name: 'ZK1回次统计.xlsx', imported_at: today, start_depth: 0, run_count: 6 },
    { id: 21, borehole_id: 11, file_name: 'ZK2回次统计.xlsx', imported_at: today, start_depth: 0, run_count: 4 },
  ],
  run_stats: [],
  segments: [],
  attachments: [],
  settings: [
    { key: 'default_survey_unit', value: 'XX 工程勘察院' },
    { key: 'default_compiler', value: '张工' },
    { key: 'default_reviewer', value: '李工' },
    { key: 'f02_profile', value: '硬质岩' },
    { key: 'report_scale', value: '1:200' },
  ],
  profile_lines: [
    {
      id: 30,
      project_id: 1,
      name: 'A-A′ 剖面',
      // SectionView 用 `JSON.parse(polyline_json) as ProfilePoint[]` 直接按对象读 p.x/p.y；
      // 上一版我存成 [[x,y],…] 数组对，p.x 变 undefined，把 Math.min/max 整体污染成 NaN，
      // 结果连合法孔口坐标也全画不出来（就是剖面图那一堆 cx=NaN 的由来）。
      polyline_json: JSON.stringify([
        { x: 51234.5, y: 88120.2 },
        { x: 51301.2, y: 88189.4 },
      ]),
      note: '沿勘查线布设',
      created_at: today,
      updated_at: today,
    },
  ],
  profile_boundaries: [
    {
      id: 31,
      line_id: 30,
      kind: 'polyline',
      points_json: JSON.stringify([
        { x: 10, y: 388.0 },
        { x: 66, y: 386.5 },
      ]),
      note: '强风化与中风化界线（人工圈定）',
      created_at: today,
      updated_at: today,
    },
  ],
};

// 回次与分段：够统计图、剖面、3D 出形，但不假装是真实工程数据。
for (let i = 0; i < 6; i++) {
  const depthStart = i * 5;
  tables.run_stats.push({
    id: newId(),
    batch_id: 20,
    run_no: i + 1,
    part_index: 1,
    part_total: 1,
    depth_start: depthStart,
    depth_end: depthStart + 5,
    run_length_m: 5,
    run_total_length_m: 5,
    frag_count: i % 3,
    frag_length_cm: 12 + i,
    pieces: JSON.stringify([3.2, 1.8, 0.9, 2.4]),
    total_pieces: 4,
    joint_count: 2 + (i % 3),
    rqd: 45 + i * 6,
    avg_spacing_cm: 24 - i,
    recovery: 92 + (i % 5),
    broken: i % 4 === 0 ? 1 : 0,
  });
}
const LEVELS = [0, 1, 2, 3, 4];
// 夹具从 8 段扩到 40 段：8 段时屏幕下半截全是空白，"一屏能看几段""左侧列冻结有没有用""横向滚动提示该不该加"
// 这些问题都无从判断——属于取证盲区，必须先把数据密度做够。
// 值域守住三条：厚度 1.4m × 40 = 56m，不超过孔深 60m；RQD 取模保证 ≤ 94%；间距取模保证不为负。
for (let i = 0; i < 40; i++) {
  const depthStart = i * 1.4;
  tables.segments.push({
    id: newId(),
    borehole_id: 10,
    batch_id: 20,
    seq: i + 1,
    depth_start: depthStart,
    depth_end: depthStart + 1.4,
    thickness_m: 1.4,
    run_count: 1,
    total_pieces: 6,
    spacing_cm: 22 - (i % 15),
    rqd: 50 + (i % 12) * 4,
    integrity_level: LEVELS[i % LEVELS.length],
    integrity_override: i === 3 ? 2 : null,
    rock_type: 2,
    structure_type: 1,
    hardness: 3,
    homogeneity: 1,
    groundwater: 0,
    cave_angle_lt30: null,
    rock_class: 3,
    basis: '据表 F.0.4 与岩心特征综合判定',
    f02_profile: '硬质岩',
    adjust_note: null,
    updated_at: today,
  });
}

/** 从 SQL 里认表名——够开发期看形状，不当作 SQL 引擎。 */
function tableOf(sql: string): string | null {
  const m = /\b(?:FROM|INTO|UPDATE)\s+(?:"?([A-Za-z_][A-Za-z0-9_]*)"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(sql);
  if (!m) return null;
  // 支持 `INSERT INTO main.run_stats` 这种带库名前缀的写法：前缀不是表名时取第二段
  for (const cand of [m[2], m[1]]) {
    if (cand && cand.toLowerCase() in tables) return cand.toLowerCase();
  }
  return null;
}

const env = {
  base_dir: 'C:/devmock/RockCore',
  web_dir: 'C:/devmock/RockCore/web',
  backups_dir: 'C:/devmock/RockCore/backups',
  source_dir: 'C:/devmock/RockCore/src-tauri',
  app_dir: 'C:/devmock/RockCore',
  node_path: 'node',
  initial_web_dir: 'C:/devmock/RockCore/web',
};

const dbInfo = {
  path: 'C:/devmock/RockCore/rockcore.db',
  size_bytes: 262144,
  sqlite_version: '3.51.0',
  schema_version: 9,
  table_count: 10,
  integrity: 'ok',
};

/** 参数数组（前端一律传 { sql, params }；params 是位置参数数组）。 */
function paramsOf(args: Record<string, unknown>): unknown[] {
  return Array.isArray(args.params) ? (args.params as unknown[]) : [];
}

/**
 * 真写入：把 INSERT INTO 表 (列…) 的列名与位置参数配对后落进内存表，
 * 这样"保存后切走再切回还能看到数据"才是被真的验证过，而不是靠预设夹具蒙过去。
 * 只认 INSERT；UPDATE/DELETE 记一次影响行数不动数据（dev 可视化不需要真删）。
 */
function applyInsert(sql: string, params: unknown[]): number {
  const m = /insert\s+into\s+([a-z_][a-z0-9_]*)\s*\(([^)]*)\)/i.exec(sql);
  if (!m) return 0;
  const name = m[1].toLowerCase();
  if (!(name in tables)) return 0;
  const cols = m[2]
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const row: Row = {};
  cols.forEach((c, i) => {
    row[c] = params[i];
  });
  if (row.id === undefined || row.id === null) row.id = newId();
  tables[name].push(row);
  return 1;
}

/** 加载仓库里的真实 v14 模板，填 8 个回次（孔号对上夹具里的 ZK1）后吐字节。 */
async function filledTemplate(): Promise<Uint8Array> {
  const url = '/src-tauri/resources/' + encodeURIComponent('岩心回次统计导入模板.xlsx');
  const r = await fetch(url);
  if (!r.ok) throw new Error('dev 夹具取不到真实模板：' + url + ' HTTP ' + r.status);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await r.arrayBuffer());
  const ws = wb.getWorksheet('岩心记录');
  if (!ws) throw new Error('dev 夹具：模板里没有「岩心记录」表，模板结构变了');
  // B1 = 钻孔编号（与 engine/excelImport.ts 的 COL_HOLE_NO 同口径）
  ws.getCell(1, 2).value = 'ZK1';
  for (let i = 0; i < 8; i++) {
    const rowNo = 3 + i; // 第 2 行是表头，数据从第 3 行起
    const set = (col: number, v: unknown) => {
      ws.getCell(rowNo, col).value = v as never;
    };
    set(1, i + 1); // 回次
    set(2, 5); // 进尺（m）
    set(3, 4.5); // 岩心长（m）
    set(4, '软质岩'); // 岩质
    set(5, '整体状或巨厚层状结构'); // 结构类型
    set(6, '较软岩'); // 坚硬程度
    // 第 7 列起是逐段岩心长度——模板说明写明**单位是米**（我上一版按 180/120/90/60 填，
    // 直接把 RQD 顶到 9000%，于是 7 行全被校验阻断，写库被正确拒绝）
    set(7, 1.8);
    set(8, 1.2);
    set(9, 0.9);
    set(10, 0.6);
  }
  const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  return new Uint8Array(buf);
}

/** 简单 UPDATE：支持 `UPDATE 表 SET a=?, b=? WHERE id=?`，让"保存后切回还在"能被真验证。 */
function applyUpdate(sql: string, params: unknown[]): number {
  const m = /update\s+([a-z_][a-z0-9_]*)\s+set\s+(.+?)\s+where\s+([a-z_][a-z0-9_]*)\s*=/i.exec(sql);
  if (!m) return 0;
  const name = m[1].toLowerCase();
  if (!(name in tables)) return 0;
  const cols = m[2]
    .split(',')
    .map((c) => c.trim().split(/\s*=\s*/)[0])
    .filter(Boolean);
  const key = m[3].toLowerCase();
  const keyVal = params[cols.length];
  let n = 0;
  for (const row of tables[name]) {
    if (row[key] !== keyVal) continue;
    cols.forEach((c, i) => {
      row[c] = params[i];
    });
    n++;
  }
  return n;
}

/** 逐表写入计数，供无头脚本读来验证"确实入库了"，而不是看界面猜。 */
const writeStats: Record<string, number> = {};
/** 按语句类型分派写入（不用正则，避免误判）：update 走更新，其余按插入处理。 */
function applyStatement(sql: string, params: unknown[]): number {
  const head = sql.trim().toLowerCase();
  return head.startsWith('update') ? applyUpdate(sql, params) : applyInsert(sql, params);
}

function bump(name: string, n: number) {
  writeStats[name] = (writeStats[name] || 0) + n;
}

/** 最近若干次 db_* 调用的原文，供无头脚本看清应用到底发了什么 SQL。 */
const callLog: { cmd: string; sql: string }[] = [];

/** 自进化返回的三态开关：让"失败时界面有没有说清楚"这种问题可被反复验证 */
let evolveMode: 'ok' | 'partial' | 'fail' = 'ok';
function evolveResult(extra: Record<string, unknown> = {}): Record<string, unknown> {
  if (evolveMode === 'fail')
    return {
      ok: false,
      code: 1,
      output: '[dev mock 注入] 失败：目标目录被其它程序占用（EBUSY），请关闭正在运行的 RockCore 后重试',
      ...extra,
    };
  if (evolveMode === 'partial')
    return {
      ok: true,
      code: 0,
      partial: true,
      output: '[dev mock 注入] 部分成功：42 个文件里有 3 个写入失败，已跳过并保留原文件',
      ...extra,
    };
  return { ok: true, code: 0, output: '[dev mock] 无头环境不执行真实自进化动作', ...extra };
}

function dispatch(cmd: string, args: Record<string, unknown>): unknown {
  if (cmd.startsWith('db_') || cmd.startsWith('evolve_')) {
    callLog.push({ cmd, sql: sqlOf(args) || JSON.stringify(args).slice(0, 160) });
    if (callLog.length > 200) callLog.shift();
  }
  switch (cmd) {
    case 'read_file_bytes':
    case 'bundled_template':
      // 不返回空字节（那只会让导入走"解析失败"分支，什么也测不到）：
      // 而是加载仓库里那份真实模板，用 exceljs 现填 8 个回次再吐字节，
      // 让前端的列校验、逐行警告、入库真的跑起来。
      return filledTemplate();
    case 'write_file_bytes':
      return null;
    case 'list_files_in_dir':
      return { files: [], truncated: false };
    case 'db_select': {
      const t = tableOf(sqlOf(args));
      return t ? tables[t].map((r) => ({ ...r })) : [];
    }
    case 'db_execute': {
      const t = tableOf(sqlOf(args));
      if (t && /^\s*(insert|update)/i.test(sqlOf(args))) {
        bump(t, applyStatement(sqlOf(args), paramsOf(args)));
      }
      return 1;
    }
    case 'db_transaction': {
      const list = Array.isArray(args.statements) ? (args.statements as unknown[]) : [];
      let n = 0;
      for (const st of list) {
        const rec = asRecord(st);
        const tn = tableOf(sqlOf(rec)) || 'unknown';
        const k = applyStatement(sqlOf(rec), paramsOf(rec));
        bump(tn, k);
        n += k;
      }
      return list.map(() => (n > 0 ? 1 : 0));
    }
    case 'db_sizes':
      return {
        dbPath: dbInfo.path,
        mainBytes: dbInfo.size_bytes,
        walBytes: 0,
        shmBytes: 0,
        totalBytes: dbInfo.size_bytes,
        pendingRestore: false,
      };
    case 'backup_database':
    case 'verify_backup':
      return { ...dbInfo };
    case 'stage_restore':
      return {
        pendingPath: 'C:/devmock/RockCore/rockcore.db.pending',
        safetyPath: 'C:/devmock/RockCore/rockcore.db.auto-20261220',
        sourceSizeBytes: dbInfo.size_bytes,
        tableCount: dbInfo.table_count,
      };
    case 'evolve_env':
      return { ...env };
    case 'evolve_backups':
      return [
        { id: 'web-20261219-2210', files: 42, bytes: 1_842_004 },
        { id: 'web-20261218-0932', files: 42, bytes: 1_830_112 },
      ];
    case 'evolve_serve':
    case 'evolve_reload':
    case 'evolve_run':
      return evolveResult();
    case 'evolve_deploy_web':
    case 'evolve_restore_backup':
    case 'evolve_prune_backups':
      return evolveResult({ restored: 0, removed: 0 });
    case 'save_front_log':
      console.warn('[dev mock] 前端日志', args);
      return true;
    case 'plugin:dialog|open':
    case 'plugin:dialog|save':
      return null; // 取消：无头环境没有文件可选
    case 'plugin:dialog|message':
    case 'plugin:dialog|ask':
    case 'plugin:dialog|confirm':
      return true;
    case 'plugin:opener|open_url':
    case 'plugin:opener|open_path':
      return null;
    case 'plugin:window|internal_current_window':
      return { label: 'main' };
    case 'plugin:window|scale_factor':
      return 1;
    case 'plugin:window|inner_size':
      return { Width: 1440, Height: 900 };
    case 'plugin:window|outer_position':
      return { X: 40, Y: 40 };
    case 'plugin:window|is_maximized':
    case 'plugin:window|is_visible':
    case 'plugin:window|is_focused':
      return true;
    case 'plugin:event|listen': {
      const name = typeof args.event === 'string' ? args.event : '';
      const handlerId = typeof args.handler === 'number' ? args.handler : null;
      if (name.includes('drag') && handlerId !== null) dragCbIds.push(handlerId);
      return handlerId ?? 1;
    }
    case 'plugin:event|unlisten':
    case 'plugin:event|emit':
      return null;
    default:
      console.warn('[dev mock] 未接线的命令：' + cmd, args);
      return null;
  }
}

/** 只认字符串形态的 sql；不是字符串就当空串，绝不对 unknown 做隐式字符串化。 */
function sqlOf(args: Record<string, unknown>): string {
  const v = args.sql;
  return typeof v === 'string' ? v : '';
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

const callbacks = new Map<number, (payload: unknown) => void>();
/** 桌面壳的拖放走 Tauri 事件（不是 HTML5 DnD）；这里记下监听器 id，测试台可以主动 fireDrop 唤起它。 */
const dragCbIds: number[] = [];
let nextCb = 1;

/** 安装假 __TAURI_INTERNALS__。只在 import.meta.env.DEV 且不在桌面壳时由入口调用。 */
export function install(): void {
  const w = window as unknown as Record<string, unknown>;
  const internals = {
    invoke: async (cmd: string, payload?: unknown, _rt?: unknown) => dispatch(String(cmd), asRecord(payload)),
    transformCallback: (cb?: (payload: unknown) => void) => {
      const id = nextCb++;
      if (cb) callbacks.set(id, cb);
      return id;
    },
    hasCallback: (id: number) => callbacks.has(id),
    runCallback: (id: number, payload?: unknown) => callbacks.get(id)?.(payload),
    registerPlugin: () => ({}),
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    image: {
      getImage: () => ({ width: 1, height: 1 }),
    },
    devMockMarker: DEV_MOCK_MARKER,
  };
  w.__TAURI_INTERNALS__ = internals;
  w.__TAURI_METADATA__ = internals.metadata;
  // 给无头测试台一个抓手：要到模板字节、读到真实写入计数（只有 dev 桥存在时才可用）
  (window as unknown as Record<string, unknown>).__devMock = {
    template: async () => Array.from(await filledTemplate()),
    stats: () => ({ ...writeStats }),
    calls: () => callLog.slice(-14),
    /** 无头取证用：**在应用内**按指定档位实跑一遍闸门，返回每个写工具的判定（不是测试脚本自己算） */
    gateProbe: (mode: AiMode) => AI_WRITE_TOOL_NAMES.map((name) => ({ name, ...gateDecision(name, mode) })),
    setEvolveMode: (m: 'ok' | 'partial' | 'fail') => {
      evolveMode = m;
      return evolveMode;
    },
    /** 唤起桌面壳那条拖放通道：测试台用它模拟"把 xlsx 拖进窗口" */
    fireDrop: (paths: string[]) => {
      let n = 0;
      for (const id of dragCbIds) {
        const cb = callbacks.get(id);
        if (!cb) continue;
        cb({
          event: 'tauri://drag-drop',
          id,
          // 真实 Tauri 载荷里 position 是 { Physical: [x, y] }；少这个字段，应用解构时就会
          // 报「Cannot use 'in' operator to search for 'Physical' in undefined」——别省。
          payload: { type: 'drop', paths, position: { Physical: [200, 200] } },
        });
        n++;
      }
      return n;
    },
  };
  console.warn('[dev mock] 已安装假 IPC 桥（' + DEV_MOCK_MARKER + '）：此处显示的数据均为夹具，不是真实工程数据');
}
