/**
 * Tauri 命令封装：Rust 侧只有字节读写与内嵌模板三个命令，全部业务在 TS。
 */

import { invoke } from '@tauri-apps/api/core';

type Bytes = Uint8Array | number[];

function toBytes(data: Bytes): Uint8Array {
  return data instanceof Uint8Array ? data : Uint8Array.from(data);
}

/** 读任意本地文件字节（导入 Excel 用） */
export async function readFileBytes(path: string): Promise<ArrayBuffer> {
  const bytes = toBytes(await invoke<Bytes>('read_file_bytes', { path }));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 写字节到任意本地路径（导出报表用）；Uint8Array 走 Tauri IPC 原始字节通道，不逐元素装箱 */
export function writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
  return invoke<void>('write_file_bytes', { path, bytes });
}

/** 读取随安装包内嵌的导入模板字节 */
export async function bundledTemplate(): Promise<ArrayBuffer> {
  const bytes = toBytes(await invoke<Bytes>('bundled_template'));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 目录里的一个文件（Rust 只列出名字/路径/大小，不读内容） */
export interface DirFileEntry {
  name: string;
  path: string;
  size: number;
  /** 修改时间（unix 毫秒，Rust 侧取不到记 0）：批量挂接的快照一致性校验用它 */
  mtime_ms: number;
}

export interface DirListing {
  files: DirFileEntry[];
  truncated: boolean;
}

/**
 * 只读列出一个目录里的文件（递归深度与条数由调用方给——都是设置项，不在 Rust 里写死）。
 * 给"把整个文件夹拖进来批量挂附件"用：WebView 的拖拽事件拿不到文件夹内容，必须让 Rust 枚举。
 * truncated=true 表示还有没列出来的，界面必须明说，不能静默少挂。
 * 参数名用 snake_case 直接对上 Rust 形参，避免依赖驼峰自动转换。
 */
export function listFilesInDir(dir: string, maxDepth: number, maxFiles: number): Promise<DirListing> {
  // Tauri v2 的 invoke 参数默认按 **camelCase** 映射到 Rust 的 snake_case 形参
  // （Rust：`fn list_files_in_dir(dir, max_depth, max_files)`）。
  // 之前这里传 `max_depth`/`max_files`，命令因缺参直接失败；`evolveRuntime.listDirSafe()` 又把异常
  // 吞成 `[]`，于是装机上任何目录扫描都静默返回空——`source_list` 只剩 8 条不需要列目录的顶层文件，
  // 守卫把仍存在的 `evolve/src/**` 报成「被删除」，`guard_run` 第一步恒红（2026-12-23 真机复现）。
  // 这一行是本文件唯一的多参数 invoke，所以这个错误此前从没被别的调用暴露过。
  return invoke<DirListing>('list_files_in_dir', { dir, maxDepth, maxFiles });
}

/** 当前是否运行在 Tauri 桌面壳内（开发期浏览器里为 false） */
export function isTauri(): boolean {
  return '__TAURI_INTERNALS__' in window;
}

// ────────────────────────────── 备份与恢复（计划 8） ──────────────────────────────
// Rust 只做原语：VACUUM INTO 写副本、只读体检、写成待换身文件、报体积。
// 「要不要提醒」「这个备份能不能用」这些判断都在 lib/backup.ts（那边能被用例覆盖）。

/** 一个库文件的体检结果，字段名与 Rust 的 DbInfo 一一对应 */
export interface DbInfo {
  path: string;
  size_bytes: number;
  sqlite_version: string;
  schema_version: number;
  table_count: number;
  integrity: string;
}

/**
 * 备份当前库到指定路径。走 SQLite 的 VACUUM INTO，所以 -wal 里还没落盘的写入
 * 也会进副本；拿到手的是一个已合并 WAL 的紧凑单文件，直接拷 .db 是拿不到这些写入的。
 */
export function backupDatabase(dest: string): Promise<DbInfo> {
  return invoke<DbInfo>('backup_database', { dest });
}

/** 只读体检一个库文件（恢复前必须先过这一关） */
export function verifyBackup(path: string): Promise<DbInfo> {
  return invoke<DbInfo>('verify_backup', { path });
}

export interface RestorePlan {
  pendingPath: string;
  safetyPath: string;
  sourceSizeBytes: number;
  tableCount: number;
}

/**
 * 恢复第一步：校验来源 → 给当前库留自动留底 → 新库写成 .db.pending。
 * 不直接覆盖是因为本进程还占着 rockcore.db；换身发生在下次启动最开始。
 */
export function stageRestore(src: string, stamp: string): Promise<RestorePlan> {
  return invoke<RestorePlan>('stage_restore', { src, stamp });
}

export interface DbSizes {
  dbPath: string;
  mainBytes: number;
  walBytes: number;
  shmBytes: number;
  totalBytes: number;
  pendingRestore: boolean;
}

/** 库文件三件套（主库 / -wal / -shm）的体积与是否有待换身的恢复 */
export function dbSizes(): Promise<DbSizes> {
  return invoke<DbSizes>('db_sizes');
}
