/**
 * 改软件（code 档）：全部薄封装 evolveRuntime，不写第二套逻辑；受保护文件在本层就被拒。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import {
  applyUniquePatch,
  assertReadableSource,
  assertWritableSource,
  readSnapshot,
  snapshotDirOf,
  snapshotSource,
  stampOf,
} from '../codeWork';
import { getEvolveRuntime } from '../evolveRuntime';
import { hotupdateGates, invalidateHotupdateGates, recordBuildResult, recordGuardResult } from './gates';
import { currentDbPath, num, obj, str } from './support';
import type { ControlOp } from './types';

/** 源码快照根：<库文件同级>/code-snapshots/<批次戳> —— 不新增 IPC，数据目录从库路径推 */
export async function codeSnapshotDir(stamp: string): Promise<string> {
  const p = await currentDbPath();
  if (p === '') throw new Error('数据库路径未知，无法定位快照目录');
  return snapshotDirOf(p.replace(/[\\/][^\\/]+$/, ''), stamp);
}

export const SELF_EVOLVE_OPS: ControlOp[] = [
  {
    name: 'code_env',
    description:
      '读"改软件"这件事的工作环境：工作副本源码目录在哪、有没有随包的基线哈希。改代码前先看清自己在改哪一份。说法：「现在能改的是哪份源码」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => ({ env: await getEvolveRuntime().env(), meta: await getEvolveRuntime().readMeta() }),
  },

  {
    name: 'source_list',
    description: '列出工作副本里可改的前端源码相对路径（工作副本根之下的文件）。说法：「前端有哪些源码文件」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const files = await getEvolveRuntime().listSource();
      return { count: files.length, files: files.slice(0, 400) };
    },
  },

  {
    name: 'source_read',
    description:
      '读工作副本里一个文件的当前内容（相对路径，如 src/views/StatsView.tsx）。' +
      '**只限工作副本内路径；读不受写禁区限制**——`package.json`、`tauri.conf.json` 这类改不动的文件允许读（读不是写）。' +
      '说法：「把统计页源码给我看看」',
    inputSchema: obj({ path: str('相对工作副本根的路径') }, ['path']),
    requiredMode: 'code',
    run: async ({ path }: { path: string }) => {
      const rel = assertReadableSource(String(path));
      const text = await getEvolveRuntime().readSource(rel);
      return { path: rel, bytes: text.length, lines: text.split('\n').length, content: text };
    },
  },

  {
    name: 'source_write',
    description:
      '整体改写工作副本里的一个源码文件。**写之前先把原字节存进快照目录**（返回 snapshotDir 与 stamp，可整批回退）；' +
      '判定口径与门禁文件（`src/engine/**` 口径、黄金哈希基线、`package.json`、`tauri.conf.json` 等）**一律 E_PROTECTED 拒绝，任何档都改不动**。' +
      '改完必须 guard_run 再 build_frontend / web_apply，否则不算生效。说法：「把统计页那个提示文案改掉」',
    inputSchema: obj({ path: str('相对路径'), content: str('新内容（整份替换）') }, ['path', 'content']),
    requiredMode: 'code',
    run: async ({ path, content }: { path: string; content: string }) => {
      const rel = assertWritableSource(String(path));
      const rt = getEvolveRuntime();
      const stamp = stampOf(Date.now());
      const dir = await codeSnapshotDir(stamp);
      const old = await rt.readSource(rel).catch(() => null);
      if (old != null) await snapshotSource(dir, rel, old);
      await rt.writeSource(rel, String(content));
      invalidateHotupdateGates();
      return {
        path: rel,
        written: true,
        previousExisted: old != null,
        stamp,
        snapshotDir: dir,
        下一步: 'guard_run → build_frontend → web_apply',
      };
    },
  },

  {
    name: 'source_patch',
    description:
      '对源码做**小范围替换**（比整份写 safer）：oldText 必须在文件里恰好出现一次，找不到报 E_PATCH_MISS、出现多次报 E_PATCH_AMBIGUOUS，绝不猜改哪一处。同样先存快照、同样拒绝受保护文件。说法：「把那句提示里的『保存』改成『写入』」',
    inputSchema: obj(
      { path: str('相对路径'), oldText: str('要被替换的原文（必须唯一）'), newText: str('替换成什么') },
      ['path', 'oldText', 'newText'],
    ),
    requiredMode: 'code',
    run: async ({ path, oldText, newText }: { path: string; oldText: string; newText: string }) => {
      const rel = assertWritableSource(String(path));
      const rt = getEvolveRuntime();
      const before = await rt.readSource(rel);
      const { text } = applyUniquePatch(before, String(oldText), String(newText));
      const stamp = stampOf(Date.now());
      const dir = await codeSnapshotDir(stamp);
      await snapshotSource(dir, rel, before);
      await rt.writeSource(rel, text);
      invalidateHotupdateGates();
      return {
        path: rel,
        patched: true,
        linesBefore: before.split('\n').length,
        linesAfter: text.split('\n').length,
        stamp,
        snapshotDir: dir,
      };
    },
  },

  {
    name: 'source_rollback',
    description:
      '把某个源码文件退回快照里的原字节（用 source_write / source_patch 返回的 stamp）。改坏了不用靠 git 恢复。说法：「刚才那个文件改坏了，退回去」',
    inputSchema: obj({ path: str('相对路径'), stamp: str('批次戳（改动工具返回的）') }, ['path', 'stamp']),
    requiredMode: 'code',
    run: async ({ path, stamp }: { path: string; stamp: string }) => {
      const rel = assertWritableSource(String(path));
      const original = await readSnapshot(await codeSnapshotDir(String(stamp)), rel);
      await getEvolveRuntime().writeSource(rel, original);
      invalidateHotupdateGates();
      return { path: rel, restored: true, stamp: String(stamp), lines: original.split('\n').length };
    },
  },

  {
    name: 'source_diff',
    description:
      '对照随包基线给出工作副本改了什么（含**受保护文件是否被改**的清单）。说法：「我改了哪些文件，动没动判定文件」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const { diff, changedProtected } = await getEvolveRuntime().sourceDiff();
      return { changedProtected, diff };
    },
  },

  {
    name: 'guard_run',
    description:
      '跑四步门禁（受保护哈希 → tsc → 黄金哈希 → 构建），任何一步失败即停、后面步骤标跳过。MCP 侧**不提供解锁受保护改动**的开关，所以动了判定口径一定红。说法：「跑一遍门禁看看能不能出包」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const { report, env } = await getEvolveRuntime().guard({ allowProtectedChanges: false });
      // 只记"最后一次真实读数"：绿了才算通过，红了立刻作废（下一步 web_apply 会拒）
      recordGuardResult(report.ok === true);
      return { ok: report.ok, steps: report.steps, env };
    },
  },

  {
    name: 'build_frontend',
    description:
      '用随包构建链出前端产物（vite build）。改完代码要先 guard_run 全绿再这里出 dist。说法：「重新构建一下前端」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const r = await getEvolveRuntime().run('build');
      recordBuildResult(r.ok === true);
      return { ok: r.ok, code: r.code, output: r.output.slice(-4000) };
    },
  },

  {
    name: 'web_apply',
    description:
      '把新构建出的前端换进正在装的软件里（先自动把现有 web/ 备份成 backupId，再换入，然后触发重载）。' +
      '**重载失败会自动回滚到刚才那份备份**并把原因报出来。这一步之前必须先 guard_run 全绿。说法：「让刚才的改动生效」',
    inputSchema: obj({ keep: num('保留几份历史备份，默认沿用软件内的保留策略') }),
    requiredMode: 'code',
    run: async ({ keep }: { keep?: number }) => {
      const rt = getEvolveRuntime();
      // 热更前的硬闸：没跑过门禁、门禁是红、或最近一次构建失败，一律不许把新前端换上去。
      // 换上去的 dist 直接决定现场能不能用，坏 dist 只能靠重装解决，所以这里宁可拒。
      const gates = hotupdateGates();
      if (!gates.guard || !gates.build) {
        throw new Error(
          `E_GUARD_NOT_GREEN｜换前端之前必须先 guard_run 全绿、再 build_frontend 成功` +
            `（当前 guard=${gates.guard ? '绿' : '未通过或没跑过'}，build=${gates.build ? '成功' : '未通过或没跑过'}）；` +
            `任何一次源码改动都会把这两项重新置为未验证`,
        );
      }
      const r = await rt.deploy({ keep: keep == null ? undefined : Number(keep) });
      try {
        const reloaded = await rt.reload();
        return { applied: true, backupId: r.backupId, bytes: r.bytes, pruned: r.pruned, reload: reloaded };
      } catch (ex) {
        await rt.restore(r.backupId).catch(() => undefined);
        throw new Error(
          `换入后重载失败：${ex instanceof Error ? ex.message : String(ex)}；已自动回滚到备份 ${r.backupId}`,
        );
      }
    },
  },

  {
    name: 'web_backups',
    description: '列出前端热更的历史备份（id、文件数、字节），供回滚挑对那一份。说法：「之前换过几次前端，各是多大」',
    inputSchema: obj({}),
    requiredMode: 'code',
    run: async () => {
      const list = await getEvolveRuntime().backups();
      return { count: list.length, backups: list };
    },
  },

  {
    name: 'web_rollback',
    description:
      '把前端退回某一次备份（配合 web_backups 的 id）。这是"改坏了立刻恢复现场"的入口。说法：「刚那次热更不对劲，退回上一个版本」',
    inputSchema: obj({ backupId: str('备份 id') }, ['backupId']),
    requiredMode: 'code',
    run: async ({ backupId }: { backupId: string }) => {
      await getEvolveRuntime().restore(String(backupId));
      return { restored: true, backupId: String(backupId) };
    },
  },
];
