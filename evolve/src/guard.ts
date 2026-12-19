/**
 * evolve 通用核心 —— 自进化守卫（阶段 5）。
 * 纯逻辑：受保护路径、sha256、与随包基线比对、源码差异摘要、门禁步骤编排、备份 id 排序/保留。
 * 文件读写与命令执行由宿主注入（RockCore 的 app/src/lib/evolveRuntime.ts）。
 */

export interface FileHash {
  path: string;
  sha256: string;
}

export interface SourceFile {
  path: string;
  sha256: string;
  lines: number;
}

/**
 * 受保护路径（相对工作副本 / 源码根）：
 *  - 判定与口径文件（下面那份精确清单）——改它等于改判定结果。注意**不再按整条 src/engine/
 *    目录拦**：同目录里不定义口径的文件（导入解析、成果表与 DXF 导出、柱状图排版、几何、
 *    照片匹配）改起来照样要逐次确认；凡影响判定数值的，都会被门禁的**黄金哈希**阶段挡下
 *    （perfBaseline 覆盖了 previewWorkbook / buildRockSegments / classifySegments /
 *    judgeIntegrity / defaultConfig / enums，数值一改就红、应用不生效）。
 *  - scripts/perfBaseline.mjs + perfBaseline.hash.json  黄金哈希计算与基线；
 *  - evolve/src/       自进化核心本身（工具闸门/确认/审计/守卫）——不能靠改它绕过权限。
 */
export const PROTECTED_PREFIXES = [
  "scripts/perfBaseline.mjs",
  "scripts/perfBaseline.hash.json",
  "evolve/src/",
];

/**
 * 判定与口径文件（相对源码根的精确路径）。**边界只以这份清单为准**：evolveRuntime 采集随包
 * 基线、prepare-evolve-runtime 写 meta.json 的 protectedHashes，两处都必须与这里一一对应——
 * 清单与基线不一致会造成"改了口径文件却显示基线一致"的假绿，比误拦严重得多（一致性由
 * app/src/engine/__tests__/repoTextGuards.test.ts 的文本守卫锁住）。
 */
export const PROTECTED_FILES = [
  "src/engine/integrity.ts",
  "src/engine/classify.ts",
  "src/engine/classificationTable.ts",
  "src/engine/f02Rules.ts",
  "src/engine/config.ts",
  "src/engine/enums.ts",
  "src/engine/statsModel.ts",
];

export function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export function isProtectedPath(p: string): boolean {
  let rel = normalizeRelPath(p);
  if (rel === "" || rel.includes("..")) return false;
  if (rel.startsWith("app/")) rel = rel.slice(4);
  if (PROTECTED_PREFIXES.some((pre) => rel.startsWith(pre))) return true;
  return PROTECTED_FILES.includes(rel);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle == null)
    throw new Error("当前环境没有 Web Crypto（无法算 SHA-256）");
  const digest = await subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface ProtectedDiff {
  changed: string[];
  added: string[];
  removed: string[];
}

export function diffProtected(
  baseline: FileHash[],
  current: FileHash[],
): ProtectedDiff {
  const base = new Map(baseline.map((f) => [f.path, f.sha256]));
  const cur = new Map(current.map((f) => [f.path, f.sha256]));
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [path, sha] of cur) {
    const old = base.get(path);
    if (old == null) added.push(path);
    else if (old !== sha) changed.push(path);
  }
  for (const path of base.keys()) {
    if (!cur.has(path)) removed.push(path);
  }
  return {
    changed: changed.sort(),
    added: added.sort(),
    removed: removed.sort(),
  };
}

export function protectedDiffEmpty(d: ProtectedDiff): boolean {
  return (
    d.changed.length === 0 && d.added.length === 0 && d.removed.length === 0
  );
}

function diffParts(d: ProtectedDiff): string[] {
  return [
    ...d.changed.map((p) => `改 ${p}`),
    ...d.added.map((p) => `增 ${p}`),
    ...d.removed.map((p) => `删 ${p}`),
  ];
}

export type GuardStepId = "protected" | "tsc" | "perf" | "build";

export interface GuardStepResult {
  id: GuardStepId;
  title: string;
  ok: boolean;
  detail: string;
}

export interface GuardReport {
  ok: boolean;
  steps: GuardStepResult[];
}

export const GUARD_STEP_TITLES: Record<GuardStepId, string> = {
  protected: "受保护文件未改（判定与口径文件 / 黄金哈希基线 / evolve 核心）",
  tsc: "TypeScript 类型检查",
  perf: "判定数值黄金哈希",
  build: "前端构建",
};

export interface GuardInput {
  /** 工作副本当前受保护文件的哈希 */
  current: FileHash[];
  /** 随包发布的受保护基线（prepare 脚本写进 meta.json 的 protectedHashes） */
  baseline: FileHash[] | null;
  /** 跑一条构建命令（tsc / perf / build） */
  run: (
    id: "tsc" | "perf" | "build",
  ) => Promise<{ ok: boolean; output: string }>;
  /** 显式解锁：允许受保护文件改动（默认拦截） */
  allowProtectedChanges?: boolean;
}

function tail(text: string, n = 600): string {
  const t = text.trim();
  return t.length <= n ? t : `…${t.slice(t.length - n)}`;
}

/** 依次跑：受保护文件 → tsc → 黄金哈希 → 构建；任何一步失败即停，后面步骤标为跳过 */
export async function runGuard(input: GuardInput): Promise<GuardReport> {
  const steps: GuardStepResult[] = [];
  const skipRest = (): void => {
    for (const id of ["tsc", "perf", "build"] as const) {
      if (!steps.some((s) => s.id === id)) {
        steps.push({
          id,
          title: GUARD_STEP_TITLES[id],
          ok: false,
          detail: "跳过（前一步未通过）",
        });
      }
    }
  };

  if (input.baseline == null) {
    steps.push({
      id: "protected",
      title: GUARD_STEP_TITLES.protected,
      ok: true,
      detail: "随包没有受保护基线（按当前文件为准）",
    });
  } else {
    const diff = diffProtected(input.baseline, input.current);
    if (protectedDiffEmpty(diff)) {
      steps.push({
        id: "protected",
        title: GUARD_STEP_TITLES.protected,
        ok: true,
        detail: `与随包基线一致（${input.current.length} 个文件）`,
      });
    } else if (input.allowProtectedChanges === true) {
      steps.push({
        id: "protected",
        title: GUARD_STEP_TITLES.protected,
        ok: true,
        detail: `已显式解锁：${diffParts(diff).join("；")}`,
      });
    } else {
      steps.push({
        id: "protected",
        title: GUARD_STEP_TITLES.protected,
        ok: false,
        detail: `受保护文件被改动：${diffParts(diff).join("；")}（判定口径默认拦截，需显式解锁）`,
      });
      skipRest();
      return { ok: false, steps };
    }
  }

  for (const id of ["tsc", "perf", "build"] as const) {
    let res: { ok: boolean; output: string };
    try {
      res = await input.run(id);
    } catch (ex) {
      res = {
        ok: false,
        output: ex instanceof Error ? ex.message : String(ex),
      };
    }
    steps.push({
      id,
      title: GUARD_STEP_TITLES[id],
      ok: res.ok,
      detail: res.ok
        ? "通过"
        : tail(res.output !== "" ? res.output : "失败（无输出）"),
    });
    if (!res.ok) {
      skipRest();
      return { ok: false, steps };
    }
  }
  return { ok: true, steps };
}

export interface SourceDiffEntry {
  path: string;
  kind: "added" | "removed" | "modified";
  oldLines?: number;
  newLines?: number;
  deltaLines?: number;
}

export interface SourceDiff {
  files: SourceDiffEntry[];
  added: number;
  removed: number;
  modified: number;
  deltaLines: number;
}

/** 工作副本源码 vs 随包源码快照：哪些文件增/删/改，行数变化多少（给 AI 改代码的 diff 摘要与确认文案用） */
export function diffSource(
  baseline: SourceFile[],
  current: SourceFile[],
): SourceDiff {
  const base = new Map(baseline.map((f) => [f.path, f]));
  const cur = new Map(current.map((f) => [f.path, f]));
  const files: SourceDiffEntry[] = [];
  let added = 0;
  let removed = 0;
  let modified = 0;
  let deltaLines = 0;
  for (const [path, f] of cur) {
    const old = base.get(path);
    if (old == null) {
      files.push({
        path,
        kind: "added",
        newLines: f.lines,
        deltaLines: f.lines,
      });
      added += 1;
      deltaLines += f.lines;
    } else if (old.sha256 !== f.sha256) {
      const delta = f.lines - old.lines;
      files.push({
        path,
        kind: "modified",
        oldLines: old.lines,
        newLines: f.lines,
        deltaLines: delta,
      });
      modified += 1;
      deltaLines += delta;
    }
  }
  for (const [path, f] of base) {
    if (!cur.has(path)) {
      files.push({
        path,
        kind: "removed",
        oldLines: f.lines,
        deltaLines: -f.lines,
      });
      removed += 1;
      deltaLines -= f.lines;
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, added, removed, modified, deltaLines };
}

/** 备份 id：b<毫秒时间戳>（按数值排序 = 按时间排序） */
export function backupIdOf(now: number = Date.now()): string {
  return `b${Math.floor(now)}`;
}

export function backupTime(id: string): number {
  const m = /^b(\d+)$/.exec(id);
  return m != null ? Number(m[1]) : 0;
}

/** 新的在前 */
export function sortBackups(ids: string[]): string[] {
  return [...ids].sort(
    (a, b) => backupTime(b) - backupTime(a) || (a < b ? 1 : a > b ? -1 : 0),
  );
}

/** 保留最新 keep 个，返回应该删掉的旧备份 id */
export function backupsToPrune(ids: string[], keep: number): string[] {
  const k = Math.max(0, Math.floor(keep));
  return sortBackups(ids).slice(k);
}
