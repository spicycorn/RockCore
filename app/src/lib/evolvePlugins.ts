/**
 * 宿主侧插件接线（阶段 4）：
 *  - 插件存储：用 settings 表模拟目录（键 evolve.plugins.index + 每个插件的 plugin.json / main.js），
 *    不改 Rust、不用额外文件系统命令；删除 = 清掉键并移出索引（失败的旧键不再列出）。
 *  - callTool：插件只能走与 AI 同一套工具闸门（dispatchTool：可操作开关 → 软件内确认 → 审计），
 *    没有别的后门（不给文件系统 / shell）。
 */

import { getSetting, setSetting } from '../db/repos';
import { useApp } from '../store/app';
import { PluginRuntime, dispatchTool, type PluginFs, type PluginRuntimeDeps } from '../../../evolve/src/index';
import { createRockCoreEvolveAdapter } from './evolveAdapter';

export const PLUGIN_INDEX_KEY = 'evolve.plugins.index';
const pluginKey = (id: string, file: string): string => `evolve.plugin.${id}.${file}`;

/** 设置表版的插件存储：listIds 读索引；read/write/remove 读/写/清具体文件键 */
export const pluginSettingsFs: PluginFs = {
  async listIds(): Promise<string[]> {
    const db = useApp.getState().db;
    if (db == null) return [];
    const raw = await getSetting(db, PLUGIN_INDEX_KEY);
    if (raw == null || raw.trim() === '') return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },
  async read(pluginId: string, file: string): Promise<string | null> {
    const db = useApp.getState().db;
    if (db == null) return null;
    return getSetting(db, pluginKey(pluginId, file));
  },
  async write(pluginId: string, file: string, content: string): Promise<void> {
    const db = useApp.getState().db;
    if (db == null) throw new Error('数据库未就绪');
    await setSetting(db, pluginKey(pluginId, file), content);
    const ids = await pluginSettingsFs.listIds();
    if (!ids.includes(pluginId)) {
      await setSetting(db, PLUGIN_INDEX_KEY, JSON.stringify([...ids, pluginId]));
    }
  },
  async remove(pluginId: string): Promise<void> {
    const db = useApp.getState().db;
    if (db == null) return;
    await setSetting(db, pluginKey(pluginId, 'plugin.json'), '');
    await setSetting(db, pluginKey(pluginId, 'main.js'), '');
    const ids = (await pluginSettingsFs.listIds()).filter((x) => x !== pluginId);
    await setSetting(db, PLUGIN_INDEX_KEY, JSON.stringify(ids));
  },
};

/** 插件调宿主工具：与 AI 走同一个 dispatchTool（可操作开关 / 确认 / 审计都由它管） */
export async function callHostTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; content: string }> {
  const adapter = createRockCoreEvolveAdapter();
  const def = adapter.tools.find((t) => t.name === name);
  if (def == null) return { ok: false, content: `没有这个工具：${name}` };
  try {
    const cfg = await adapter.getConfig();
    const res = await dispatchTool(def, args, adapter, cfg.operable);
    return { ok: res.ok, content: res.content };
  } catch (ex) {
    return { ok: false, content: `工具执行失败：${ex instanceof Error ? ex.message : String(ex)}` };
  }
}

/** 插件 log() 的去处：写控制台（不静默吞） */
function logPlugin(pluginId: string, message: string): void {
  console.warn(`[plugin ${pluginId}] ${message}`);
}

let runtime: PluginRuntime | null = null;

/** 进程内单例运行时（同一份启停状态） */
export function getPluginRuntime(): PluginRuntime {
  if (runtime == null) {
    const deps: PluginRuntimeDeps = {
      fs: pluginSettingsFs,
      callTool: callHostTool,
      log: logPlugin,
    };
    runtime = new PluginRuntime(deps);
  }
  return runtime;
}

/** 用例/测试用：清掉单例（下次 getPluginRuntime 会新建） */
export function resetPluginRuntimeForTest(): void {
  runtime = null;
}
