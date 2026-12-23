/**
 * 自进化运行时适配（阶段 5）：把 Rust 侧的自进化运行时（运行目录、白名单构建命令、web/ 部署/备份/回滚）
 * 接到 guard 与 AI 工具上。所有外部依赖（invoke / 字节读写 / 列目录）可注入，单测用假 deps。
 *
 * 目录约定（Rust evolve_env 给绝对路径）：
 *   <软件根>/web/                   当前生效的前端（经应用自注册的 rockcore:// 协议加载）
 *   <软件根>/web-backups/<id>/      每次部署前的 web/ 备份
 *   <资源>/evolve-runtime/source/   工作副本：app/（前端源码+精简 node_modules+tsconfig.guard.json）与 evolve/src
 *   <资源>/evolve-runtime/meta.json 随包基线（protectedHashes / sourceHashes）
 */

import { invoke } from '@tauri-apps/api/core';
import { readFileBytes, writeFileBytes, listFilesInDir } from './tauri';
import {
  PROTECTED_FILES,
  PROTECTED_PREFIXES,
  backupsToPrune,
  backupIdOf,
  diffSource,
  isProtectedPath,
  normalizeRelPath,
  runGuard,
  sha256Hex,
  type FileHash,
  type GuardReport,
  type SourceDiff,
  type SourceFile,
} from '../../../evolve/src/index';

export interface EvolveEnv {
  base_dir: string;
  web_dir: string;
  backups_dir: string;
  source_dir: string;
  app_dir: string;
  node_path: string;
  initial_web_dir: string;
}

export interface EvolveRunResult {
  ok: boolean;
  code: number;
  output: string;
}

export interface EvolveBackupEntry {
  id: string;
  files: number;
  bytes: number;
}

export interface EvolveMeta {
  generatedAt?: string;
  nodeVersion?: string;
  protectedHashes?: FileHash[];
  sourceHashes?: SourceFile[];
  sizesText?: Record<string, string>;
}

export interface DirEntryLike {
  name: string;
  path: string;
  size: number;
}

export interface EvolveRuntimeDeps {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  readBytes: (path: string) => Promise<Uint8Array>;
  writeBytes: (path: string, bytes: Uint8Array) => Promise<void>;
  listDir: (dir: string, maxDepth: number, maxFiles: number) => Promise<{ files: DirEntryLike[]; truncated: boolean }>;
}

export const defaultEvolveRuntimeDeps: EvolveRuntimeDeps = {
  invoke: <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => invoke<T>(cmd, args),
  readBytes: async (path: string): Promise<Uint8Array> => new Uint8Array(await readFileBytes(path)),
  writeBytes: async (path: string, bytes: Uint8Array): Promise<void> => {
    await writeFileBytes(path, bytes);
  },
  listDir: (dir, maxDepth, maxFiles) => listFilesInDir(dir, maxDepth, maxFiles),
};

const enc = new TextEncoder();
const dec = new TextDecoder();

/** 源码快照里固定要带的 app 顶层文件（与 prepare-evolve-runtime.mjs 的清单对齐） */
export const APP_TOP_FILES = [
  'index.html',
  'package.json',
  'scripts/perfBaseline.hash.json',
  'scripts/perfBaseline.mjs',
  'tsconfig.app.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'vite.config.ts',
];

/** 路径拼接（Windows 应用；统一用反斜杠） */
export function joinWin(dir: string, rel: string): string {
  return `${dir.replace(/[\\/]+$/, '')}\\${normalizeRelPath(rel).replace(/\//g, '\\')}`;
}

/**
 * 规范化 `evolve_env` 回来的目录（装机实测形如 `\\?\C:\...\source`）。
 *
 * 为什么必须剥 `\\?\`：那是 Windows 的**逐字（verbatim）路径**，系统**不再规范化其中的 `/`**。
 * 我们下游一律用 `joinWin()` 拼路径，它会留下 `/`（如 `\\?\...\source\evolve/src`），
 * 于是目录打不开：`evolve_list` 失败 → `listDirSafe()` 把异常吞成 `[]` →
 * `source_list` / `source_diff` 在装机上什么都看不见，守卫还把仍存在的 `evolve/src/**`
 * 报成「被删除」、`guard_run` 第一步恒红（2026-12-23 真机复现：`source_list` 只回 8 条顶层文件）。
 * 这里只做**表示层**规范化（去逐字前缀、统一分隔符、去尾部分隔符），不改任何判定逻辑与清单。
 */
export function normalizeWinPath(p: string): string {
  const verbatim = '\\\\?\\';
  let out = p;
  if (out.startsWith('\\\\?\\UNC\\')) out = `\\\\${out.slice('\\\\?\\UNC\\'.length)}`;
  else if (out.startsWith(verbatim)) out = out.slice(verbatim.length);
  return out.replace(/\//g, '\\').replace(/\\+$/, '');
}

export function countSourceLines(text: string): number {
  return text.split(/\r?\n/).length;
}

function relativeIn(dir: string, path: string): string | null {
  const normDir = `${dir.replace(/\\/g, '/').replace(/\/+$/, '')}/`;
  const normPath = path.replace(/\\/g, '/');
  return normPath.startsWith(normDir) ? normPath.slice(normDir.length) : null;
}

export interface EvolveRuntime {
  env(): Promise<EvolveEnv>;
  run(kind: 'tsc' | 'perf' | 'build'): Promise<EvolveRunResult>;
  backups(): Promise<EvolveBackupEntry[]>;
  deploy(opts?: { keep?: number; now?: number }): Promise<{ backupId: string; bytes: number; pruned: string[] }>;
  restore(id: string): Promise<void>;
  reload(): Promise<string>;
  listSource(): Promise<string[]>;
  readSource(rel: string): Promise<string>;
  writeSource(rel: string, content: string): Promise<void>;
  readMeta(): Promise<EvolveMeta | null>;
  protectedSnapshot(): Promise<FileHash[]>;
  sourceSnapshot(): Promise<SourceFile[]>;
  sourceDiff(): Promise<{ diff: SourceDiff; changedProtected: string[] }>;
  guard(opts?: { allowProtectedChanges?: boolean }): Promise<{ report: GuardReport; env: EvolveEnv }>;
}

/** 工作副本内的相对路径校验（只允许 source/app 里的相对路径；不许 ../、盘符、绝对路径） */
export function checkSourceRelPath(rel: string): string {
  const raw = rel.trim();
  if (raw === '') throw new Error('路径不能为空');
  if (raw.includes('..') || raw.includes(':') || raw.startsWith('/') || raw.startsWith('\\')) {
    throw new Error(`路径不合法（只允许工作副本内的相对路径）：${rel}`);
  }
  const norm = normalizeRelPath(raw);
  if (norm === '') throw new Error(`路径不合法：${rel}`);
  return norm;
}

export function createEvolveRuntime(overrides: Partial<EvolveRuntimeDeps> = {}): EvolveRuntime {
  const deps: EvolveRuntimeDeps = { ...defaultEvolveRuntimeDeps, ...overrides };

  async function envOf(): Promise<EvolveEnv> {
    const raw = await deps.invoke<EvolveEnv>('evolve_env');
    // 所有目录在这里就规范化掉，避免每个调用点各自处理（漏一处就复现装机的瞎眼问题）
    return {
      ...raw,
      source_dir: normalizeWinPath(raw.source_dir),
      app_dir: normalizeWinPath(raw.app_dir),
      base_dir: normalizeWinPath(raw.base_dir),
      node_path: normalizeWinPath(raw.node_path),
      web_dir: normalizeWinPath(raw.web_dir),
      backups_dir: normalizeWinPath(raw.backups_dir),
      initial_web_dir: normalizeWinPath(raw.initial_web_dir),
    };
  }

  async function readMeta(): Promise<EvolveMeta | null> {
    const env = await envOf();
    const root = env.source_dir.replace(/[\\/]source[\\/]?$/, '');
    try {
      const text = dec.decode(await deps.readBytes(joinWin(root, 'meta.json')));
      return JSON.parse(text) as EvolveMeta;
    } catch {
      return null;
    }
  }

  async function listDirSafe(dir: string, maxDepth: number, maxFiles: number): Promise<DirEntryLike[]> {
    try {
      return (await deps.listDir(dir, maxDepth, maxFiles)).files;
    } catch {
      return [];
    }
  }

  async function protectedSnapshot(): Promise<FileHash[]> {
    const env = await envOf();
    const out: FileHash[] = [];
    // 与 guard.ts 同源：口径文件走精确清单，perfBaseline 两项从前缀清单里挑出"像文件"的那几条
    const hardFiles = [...PROTECTED_FILES, ...PROTECTED_PREFIXES.filter((p) => !p.endsWith('/'))];
    for (const rel of hardFiles) {
      try {
        const bytes = await deps.readBytes(joinWin(env.app_dir, rel));
        out.push({ path: rel, sha256: await sha256Hex(bytes) });
      } catch {
        out.push({ path: rel, sha256: 'missing' });
      }
    }
    const evolveSrcDir = joinWin(env.source_dir, 'evolve/src');
    for (const f of await listDirSafe(evolveSrcDir, 8, 4000)) {
      const rel = relativeIn(evolveSrcDir, f.path);
      if (rel == null) continue;
      out.push({ path: `evolve/src/${rel}`, sha256: await sha256Hex(await deps.readBytes(f.path)) });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async function sourceSnapshot(): Promise<SourceFile[]> {
    const env = await envOf();
    const out: SourceFile[] = [];
    const add = async (absPath: string, key: string): Promise<void> => {
      try {
        const text = dec.decode(await deps.readBytes(absPath));
        out.push({
          path: key,
          sha256: await sha256Hex(enc.encode(text)),
          lines: countSourceLines(text),
        });
      } catch {
        /* 不存在就跳过 */
      }
    };
    for (const f of await listDirSafe(joinWin(env.app_dir, 'src'), 8, 4000)) {
      const rel = relativeIn(env.app_dir, f.path);
      if (rel != null) await add(f.path, `app/${rel}`);
    }
    for (const top of APP_TOP_FILES) await add(joinWin(env.app_dir, top), `app/${top}`);
    const evolveSrcDir = joinWin(env.source_dir, 'evolve/src');
    for (const f of await listDirSafe(evolveSrcDir, 8, 4000)) {
      const rel = relativeIn(evolveSrcDir, f.path);
      if (rel != null) await add(f.path, `evolve/src/${rel}`);
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async function readSource(rel: string): Promise<string> {
    const env = await envOf();
    const norm = checkSourceRelPath(rel);
    return dec.decode(await deps.readBytes(joinWin(env.app_dir, norm)));
  }

  async function writeSource(rel: string, content: string): Promise<void> {
    const env = await envOf();
    const norm = checkSourceRelPath(rel);
    await deps.writeBytes(joinWin(env.app_dir, norm), enc.encode(content));
  }

  async function listSource(): Promise<string[]> {
    const env = await envOf();
    const out: string[] = [];
    for (const top of APP_TOP_FILES) out.push(top);
    for (const f of await listDirSafe(joinWin(env.app_dir, 'src'), 8, 4000)) {
      const rel = relativeIn(env.app_dir, f.path);
      if (rel != null) out.push(rel);
    }
    for (const f of await listDirSafe(joinWin(env.source_dir, 'evolve/src'), 8, 4000)) {
      const rel = relativeIn(joinWin(env.source_dir, 'evolve/src'), f.path);
      if (rel != null) out.push(`evolve/${rel}`);
    }
    return out.sort((a, b) => a.localeCompare(b));
  }

  async function guard(
    opts: { allowProtectedChanges?: boolean } = {},
  ): Promise<{ report: GuardReport; env: EvolveEnv }> {
    const env = await envOf();
    const meta = await readMeta();
    const current = await protectedSnapshot();
    const baseline =
      Array.isArray(meta?.protectedHashes) && meta.protectedHashes.length > 0 ? meta.protectedHashes : null;
    const report = await runGuard({
      current,
      baseline,
      ...(opts.allowProtectedChanges === true ? { allowProtectedChanges: true } : {}),
      run: async (id) => {
        const r = await deps.invoke<EvolveRunResult>('evolve_run', { kind: id });
        return { ok: r.ok, output: r.output };
      },
    });
    return { report, env };
  }

  return {
    env: envOf,
    run: (kind) => deps.invoke<EvolveRunResult>('evolve_run', { kind }),
    backups: () => deps.invoke<EvolveBackupEntry[]>('evolve_backups'),
    async deploy(opts = {}) {
      const backupId = backupIdOf(opts.now ?? Date.now());
      const bytes = await deps.invoke<number>('evolve_deploy_web', { backupId });
      const keep = Math.max(1, Math.floor(opts.keep ?? 3));
      const all = await deps.invoke<EvolveBackupEntry[]>('evolve_backups');
      const pruned = backupsToPrune(
        all.map((b) => b.id),
        keep,
      );
      if (pruned.length > 0) await deps.invoke<number>('evolve_prune_backups', { keep });
      return { backupId, bytes, pruned };
    },
    async restore(id: string) {
      await deps.invoke<void>('evolve_restore_backup', { id });
    },
    reload: () => deps.invoke<string>('evolve_reload'),
    listSource,
    readSource,
    writeSource,
    readMeta,
    protectedSnapshot,
    sourceSnapshot,
    async sourceDiff() {
      const meta = await readMeta();
      const current = await sourceSnapshot();
      const base = Array.isArray(meta?.sourceHashes) ? meta.sourceHashes : [];
      const diff = diffSource(base, current);
      const changedProtected = diff.files.filter((f) => isProtectedPath(f.path)).map((f) => f.path);
      return { diff, changedProtected };
    },
    guard,
  };
}

let runtime: EvolveRuntime | null = null;

export function getEvolveRuntime(): EvolveRuntime {
  runtime ??= createEvolveRuntime();
  return runtime;
}

/** 用例用：清掉单例 */
export function resetEvolveRuntimeForTest(): void {
  runtime = null;
}
