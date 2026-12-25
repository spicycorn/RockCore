/**
 * 源码改动的工作层：受保护文件闸 + 写前快照 / 回滚。
 *
 * 为什么单独一层：`evolveRuntime.writeSource()` 只校验路径形状（`checkSourceRelPath`），
 * **不拒绝受保护文件**——旧版靠"门禁事后发现 + 界面确认"兜底。给外部 agent 用的入口不能这样：
 * 判定口径文件必须在这里就被拒掉，任何档都不放行，否则黄金哈希那套基线就形同虚设。
 * 快照则由本层负责：改坏任何一个文件都能按原字节退回，不依赖 git。
 */
import { isProtectedPath } from '../../../evolve/src/index';
import { readFileBytes, writeFileBytes } from './tauri';

/** 批次戳：同一轮改动共用一份快照目录，便于整批回退 */
export function stampOf(nowMs: number): string {
  const d = new Date(nowMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 快照目录：<数据目录>/code-snapshots/<批次戳> */
export function snapshotDirOf(dataDir: string, stamp: string): string {
  return `${dataDir}/code-snapshots/${stamp}`;
}

/**
 * 校验"允许改"的源码相对路径：形状合法且**不在受保护清单里**。
 * 受保护清单只有 `evolve/src/guard.ts` 那一份真源（`isProtectedPath`），本层绝不另列清单。
 */
/**
 * MCP 侧额外的"绝不允许改"清单：`guard.ts` 那份只管**判定口径**文件，
 * 而依赖、打包配置、CI、schema 与迁移这些同样是硬约束禁止 agent 动的东西**不在那份清单里**
 * （实测：`isProtectedPath('package.json') === false`）。所以在这里再收紧一层——
 * 只加不减，且不动 `guard.ts`（它的清单被 `repoTextGuards.test.ts` 钉着与 prepare 脚本一一对应）。
 */
const FORBIDDEN_PREFIXES = ['.github/', 'app/src/db/migrations/', 'src/db/migrations/'];
const FORBIDDEN_FILES = [
  'package.json',
  'package-lock.json',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/.cargo/config.toml',
  '.cargo/config.toml',
  '.gitignore',
  'src/db/schema.ts',
];

/** 命中额外禁区时抛错（返回命中的项，方便报错里写清楚） */
function forbiddenHit(rel: string): string | null {
  if (FORBIDDEN_FILES.includes(rel)) return rel;
  for (const pre of FORBIDDEN_PREFIXES) if (rel.startsWith(pre)) return pre + '…';
  return null;
}

export function assertWritableSource(rel: string): string {
  const norm = String(rel).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (norm === '' || norm.includes('..')) throw new Error(`E_PARAM｜不合法的源码相对路径：${rel}`);
  if (isProtectedPath(norm)) {
    throw new Error(
      `E_PROTECTED｜${norm} 属于判定口径 / 门禁文件，任何权限档都不允许从 MCP 改（判定数值一变，黄金哈希基线就红）`,
    );
  }
  const hit = forbiddenHit(norm);
  if (hit != null) {
    throw new Error(
      `E_PROTECTED｜${hit} 属于依赖 / 打包配置 / CI / schema 禁区，MCP 不允许改（要改由人在仓库里做并另行评审）`,
    );
  }
  return norm;
}

/**
 * 校验"允许读"的源码相对路径：**只查路径形状**（禁空、禁 `..`、后续由 readSource 限死工作副本内），
 * **不查写禁区清单**。读不是写：`package.json`、`tauri.conf.json` 这些 agent 改不动的文件，
 * 恰恰最需要被读到（不读它们怎么知道自己为什么被拒、怎么规划改动）。
 * 写入口（source_write / source_patch / source_rollback）继续走 `assertWritableSource`，一字未动。
 */
export function assertReadableSource(rel: string): string {
  const norm = String(rel).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (norm === '' || norm.includes('..')) throw new Error(`E_PARAM｜不合法的源码相对路径：${rel}`);
  return norm;
}

/** 把改动前的原字节存进快照目录（保留相对路径结构） */
export async function snapshotSource(snapshotDir: string, rel: string, content: string): Promise<void> {
  await writeFileBytes(`${snapshotDir}/${rel}`, new TextEncoder().encode(content));
}

/** 读回某次快照里的原内容 */
export async function readSnapshot(snapshotDir: string, rel: string): Promise<string> {
  const bytes = await readFileBytes(`${snapshotDir}/${rel}`);
  return new TextDecoder().decode(bytes);
}

/**
 * 只在 oldText **恰好出现一次**时替换；出现多次或找不到都直接报错，不猜要改哪一处。
 * 返回替换后的内容与命中次数（恒为 1）。
 */
export function applyUniquePatch(content: string, oldText: string, newText: string): { text: string } {
  if (oldText === '') throw new Error('E_PARAM｜oldText 不能为空');
  const first = content.indexOf(oldText);
  if (first < 0)
    throw new Error('E_PATCH_MISS｜找不到要改的原文片段（可能被格式化改过，请重新 source_read 取最新内容）');
  if (content.indexOf(oldText, first + oldText.length) >= 0) {
    throw new Error('E_PATCH_AMBIGUOUS｜oldText 在文件里出现多次，无法确定改哪一处；请多带几行上下文让它唯一');
  }
  return { text: content.slice(0, first) + newText + content.slice(first + oldText.length) };
}
