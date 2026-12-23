/**
 * 回归：装机上 `evolve_env` 返回的是 `\\?\C:\...` 这种**逐字（verbatim）路径**。
 * Windows 对逐字路径**不再规范化其中的 `/`**，而我们的 `joinWin()` 会拼出
 * `\\?\...\source\evolve/src` —— 目录因此打不开，`listDirSafe()` 把异常吞成 `[]`，
 * 结果：`source_list` / `source_diff` 在装机上是瞎的，守卫还把仍存在的 `evolve/src/**`
 * 报成「被删除」，`guard_run` 第一步恒红（2026-12-23 真机实测：`source_list` 只回 8 条顶层文件，
 * `src/**` 与 `evolve/**` 一条都没有）。
 *
 * 这几条用例复刻的是**装机同款输入**，所以先跑必须红；修好（`envOf()` 里一次性规范化路径）才转绿。
 */
import { describe, expect, it, vi } from 'vitest';

// 钉住 invoke 的**参数名**：Tauri v2 把 Rust 的 snake_case 形参映射成 camelCase，
// 传 `max_depth` 会让命令因缺参失败，而调用方把异常吞成 [] —— 这就是装机目录扫描全空的真根因。
const sent: { cmd: string; args?: Record<string, unknown> }[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    sent.push({ cmd, args });
    return Promise.resolve({ files: [], truncated: false });
  },
}));

import { createEvolveRuntime } from '../evolveRuntime';
import { listFilesInDir } from '../tauri';

const SOURCE_VERBATIM = '\\\\?\\C:\\install\\evolve-runtime\\source';

/** 复刻装机的 `evolve_env`：所有目录都带 `\\?\` 前缀 */
function verbatimEnv() {
  return {
    source_dir: SOURCE_VERBATIM,
    app_dir: `${SOURCE_VERBATIM}\\app`,
    base_dir: 'C:\\install',
    node_path: `${SOURCE_VERBATIM.replace(/^\\\\\\\\\?\\\\/, '')}\\node\\node.exe`,
    initial_web_dir: `${SOURCE_VERBATIM}\\initial-web`,
    web_dir: 'C:\\install\\web',
    backups_dir: 'C:\\install\\web-backups',
  };
}

/**
 * 复刻 Rust 侧目录枚举的真实行为：逐字路径里混进 `/` 就打不开目录（我们这边被 listDirSafe 吞成 []）。
 * 只有拿到干净路径（没有 `\\?\`、没有 `/`）才正常返回条目。
 */
function makeDeps() {
  const listDir = async (dir: string): Promise<{ files: { path: string; dir: boolean }[]; truncated: boolean }> => {
    const isVerbatim = dir.startsWith('\\\\?\\');
    const hasSlash = dir.includes('/');
    if (isVerbatim && hasSlash) throw new Error('EVOLVE_LIST_FAILED: 逐字路径里的 / 不会被 Windows 规范化，目录打不开');
    const clean = dir.replace(/^\\\\\?\\/, '').replace(/\//g, '\\');
    const upper = clean.toUpperCase();
    if (upper.endsWith('\\SOURCE\\APP\\SRC')) {
      return { files: [{ path: `${clean}\\App.tsx`, dir: false }], truncated: false };
    }
    if (upper.endsWith('\\SOURCE\\EVOLVE\\SRC')) {
      return {
        files: [
          { path: `${clean}\\guard.ts`, dir: false },
          { path: `${clean}\\agent.ts`, dir: false },
          { path: `${clean}\\__tests__\\guard.test.ts`, dir: false },
        ],
        truncated: false,
      };
    }
    return { files: [], truncated: false };
  };

  const readBytes = async (path: string): Promise<Uint8Array> => {
    // 守卫按精确路径读受保护文件；装机上这些读是能成功的，照实模拟
    return new TextEncoder().encode(`内容::${path.replace(/^\\\\\?\\/, '').toUpperCase()}`);
  };

  return {
    invoke: async <T>(_cmd: string): Promise<T> => verbatimEnv() as unknown as T,
    readBytes,
    listDir,
    writeBytes: async () => undefined,
  };
}

describe('装机逐字路径（\\\\?\\）不能让目录枚举失灵', () => {
  it('source_list 必须能列出 src/** 与 evolve/**（现在只有顶层文件 → 红）', async () => {
    const rt = createEvolveRuntime(makeDeps() as never);
    const files = await rt.listSource();
    // 真实契约：`listSource()` 推的是 `evolve/${rel}`，而 rel 已不含 `src/` → 形如 `evolve/guard.ts`。
    // 注意这里与 `protectedSnapshot()` 的 `evolve/src/guard.ts` **命名不一致**（既有实现如此），
    // 本用例只盯"目录能不能列出来"，命名对齐留给后续计划单独处理并加判据。
    expect(files).toContain('evolve/guard.ts');
    expect(files).toContain('evolve/agent.ts');
    expect(files).toContain('src/App.tsx');
  });

  it('守卫的受保护快照必须包含 evolve 侧文件，且一个都不许是 missing', async () => {
    const rt = createEvolveRuntime(makeDeps() as never);
    const snap = await rt.protectedSnapshot();
    const paths = snap.map((e) => e.path);
    expect(paths).toContain('evolve/src/guard.ts');
    const evolveMissing = snap.filter((e) => e.path.startsWith('evolve/') && e.sha256 === 'missing');
    expect(evolveMissing.map((e) => e.path)).toEqual([]);
  });

  it('反证：真被删掉时仍要报出来（证明上面两条不是恒绿的空话）', async () => {
    const deps = makeDeps();
    const original = deps.listDir;
    deps.listDir = async (dir: string) => {
      const r = await original(dir);
      return {
        files: r.files.filter((f) => !f.path.toUpperCase().includes('\\EVOLVE\\SRC\\GUARD.TS')),
        truncated: r.truncated,
      };
    };
    const rt = createEvolveRuntime(deps as never);
    const snap = await rt.protectedSnapshot();
    const paths = snap.map((e) => e.path);
    expect(paths).toContain('evolve/src/agent.ts');
    expect(paths).not.toContain('evolve/src/guard.ts');
  });
  it('发给 list_files_in_dir 的参数必须是 camelCase（这次的真根因，必须被钉住）', async () => {
    sent.length = 0;
    await listFilesInDir('C:\\x\\source\\evolve\\src', 8, 4000);
    expect(sent).toHaveLength(1);
    expect(sent[0].cmd).toBe('list_files_in_dir');
    expect(Object.keys(sent[0].args ?? {}).sort()).toEqual(['dir', 'maxDepth', 'maxFiles']);
  });
});
