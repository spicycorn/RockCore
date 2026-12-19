/**
 * evolve 通用核心 —— 插件模型与热插拔运行时（阶段 4）。
 *
 * 设计：
 *  - 插件 = 一份 manifest（plugin.json）+ 一段 ESM 源码（默认 main.js）；
 *  - 存储由宿主提供（PluginFs：按插件 id 读/写/删；本核心不碰文件系统）；
 *  - 加载：源码 → Blob URL → dynamic import → 调 activate(ctx)；停用调 deactivate()；
 *  - 权限：插件只能拿到 ctx 里的三件事（callTool / registerCommand / log），
 *    callTool 走的是宿主同一套工具闸门（可操作开关 → 软件内确认 → 审计），没有别的后门；
 *  - 坏插件（manifest 不合法 / 加载或 activate 抛错）只标记该插件不可用，不影响本体。
 */

import type {
  PluginCommandSpec,
  PluginContext,
  PluginManifest,
  PluginModule,
} from "./types";

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const PLUGIN_MAX_COMMANDS = 20;
export const PLUGIN_MAIN_MAX_CHARS = 200_000;

export interface PluginFs {
  listIds(): Promise<string[]>;
  read(pluginId: string, file: string): Promise<string | null>;
  write(pluginId: string, file: string, content: string): Promise<void>;
  remove(pluginId: string): Promise<void>;
}

export type PluginStatus = "enabled" | "disabled" | "invalid" | "failed";

export interface PluginRecord {
  id: string;
  manifest: PluginManifest | null;
  status: PluginStatus;
  error?: string;
  commands: PluginCommandSpec[];
}

export interface PluginRuntimeDeps {
  fs: PluginFs;
  /** 调宿主工具（宿主实现：找到工具定义 → evolve 的 dispatchTool 同一套权限/确认/审计） */
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; content: string }>;
  /** 测试注入；省略用 defaultImportPluginModule（Blob URL + dynamic import） */
  importModule?: (code: string) => Promise<PluginModule>;
  /** 插件 log() 的去处（省略 = 不记） */
  log?: (pluginId: string, message: string) => void;
}

export function validatePluginManifest(
  raw: unknown,
): { ok: true; manifest: PluginManifest } | { ok: false; error: string } {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "plugin.json 必须是对象" };
  }
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  if (!PLUGIN_ID_RE.test(id)) {
    return {
      ok: false,
      error: "插件 id 必须是小写字母/数字/_/- 组成，1–40 字符",
    };
  }
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (name === "") return { ok: false, error: "插件 name 不能为空" };
  const version = typeof o.version === "string" ? o.version.trim() : "";
  if (!/^\d+\.\d+\.\d+$/.test(version))
    return { ok: false, error: "插件 version 必须是 x.y.z" };
  if (o.main != null && typeof o.main !== "string") {
    return { ok: false, error: "main 必须是字符串（默认 main.js）" };
  }
  const main =
    typeof o.main === "string" && o.main.trim() !== ""
      ? o.main.trim()
      : "main.js";
  if (
    main.includes("..") ||
    main.includes("/") ||
    main.includes("\\") ||
    /[:*?"<>|]/.test(main)
  ) {
    return { ok: false, error: "main 只能是插件内的相对文件名（不能带路径）" };
  }
  let permissions: string[] = [];
  if (o.permissions != null) {
    if (
      !Array.isArray(o.permissions) ||
      !o.permissions.every((x) => typeof x === "string")
    ) {
      return { ok: false, error: "permissions 必须是字符串数组" };
    }
    permissions = o.permissions as string[];
  }
  const description = typeof o.description === "string" ? o.description : "";
  return {
    ok: true,
    manifest: { id, name, version, description, permissions, main },
  };
}

/** 默认加载器：源码 → Blob URL → dynamic import（需要 CSP 允许 script-src blob:） */
export async function defaultImportPluginModule(
  code: string,
): Promise<PluginModule> {
  const blob = new Blob([code], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  try {
    const mod = (await import(/* @vite-ignore */ url)) as PluginModule;
    return mod;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface ActivePlugin {
  manifest: PluginManifest;
  module: PluginModule;
  commands: Map<string, PluginCommandSpec>;
}

export class PluginRuntime {
  private active = new Map<string, ActivePlugin>();
  private errors = new Map<string, string>();

  constructor(private deps: PluginRuntimeDeps) {}

  private async readManifest(
    id: string,
  ): Promise<{ manifest: PluginManifest | null; error?: string }> {
    const raw = await this.deps.fs.read(id, "plugin.json");
    if (raw == null || raw.trim() === "")
      return { manifest: null, error: "缺少 plugin.json" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { manifest: null, error: "plugin.json 不是合法 JSON" };
    }
    const v = validatePluginManifest(parsed);
    return v.ok ? { manifest: v.manifest } : { manifest: null, error: v.error };
  }

  async list(): Promise<PluginRecord[]> {
    const ids = await this.deps.fs.listIds();
    const out: PluginRecord[] = [];
    for (const id of ids) {
      const { manifest, error } = await this.readManifest(id);
      if (manifest == null) {
        out.push({
          id,
          manifest: null,
          status: "invalid",
          error: error ?? "plugin.json 不合法",
          commands: [],
        });
        continue;
      }
      const act = this.active.get(id);
      const fail = this.errors.get(id);
      out.push({
        id,
        manifest,
        status: act != null ? "enabled" : fail != null ? "failed" : "disabled",
        ...(fail != null ? { error: fail } : {}),
        commands:
          act != null ? [...act.commands.values()].map((c) => ({ ...c })) : [],
      });
    }
    return out;
  }

  /** 启用（热加载）：manifest 校验 → 读入口 → import → activate(ctx) */
  async enable(id: string): Promise<PluginRecord> {
    await this.disable(id);
    this.errors.delete(id);
    const { manifest, error } = await this.readManifest(id);
    if (manifest == null)
      throw new Error(`插件 ${id} 的 manifest 不合法：${error ?? ""}`);
    const main = manifest.main ?? "main.js";
    const code = await this.deps.fs.read(id, main);
    if (code == null || code.trim() === "")
      throw new Error(`插件 ${id} 缺少入口文件 ${main}`);
    if (code.length > PLUGIN_MAIN_MAX_CHARS)
      throw new Error(
        `插件 ${id} 入口文件过大（>${PLUGIN_MAIN_MAX_CHARS} 字符）`,
      );

    const commands = new Map<string, PluginCommandSpec>();
    const ctx: PluginContext = {
      manifest,
      callTool: (name, args = {}) => this.deps.callTool(name, args),
      registerCommand: (cmd) => {
        if (
          cmd == null ||
          typeof cmd.id !== "string" ||
          cmd.id.trim() === "" ||
          typeof cmd.title !== "string" ||
          typeof cmd.run !== "function"
        ) {
          throw new Error("registerCommand 需要 { id, title, run }");
        }
        if (commands.size >= PLUGIN_MAX_COMMANDS && !commands.has(cmd.id)) {
          throw new Error(`一个插件最多注册 ${PLUGIN_MAX_COMMANDS} 条命令`);
        }
        commands.set(cmd.id, cmd);
      },
      log: (message) => {
        this.deps.log?.(id, String(message));
      },
    };

    const importer = this.deps.importModule ?? defaultImportPluginModule;
    try {
      const mod = await importer(code);
      if (typeof mod.activate !== "function")
        throw new Error("入口模块必须导出 activate(ctx)");
      await mod.activate(ctx);
      this.active.set(id, { manifest, module: mod, commands });
    } catch (ex) {
      this.active.delete(id);
      const msg = ex instanceof Error ? ex.message : String(ex);
      this.errors.set(id, msg);
      const rec = (await this.list()).find((r) => r.id === id);
      return (
        rec ?? { id, manifest, status: "failed", error: msg, commands: [] }
      );
    }
    const rec = (await this.list()).find((r) => r.id === id);
    return (
      rec ?? {
        id,
        manifest,
        status: "enabled",
        commands: [...commands.values()],
      }
    );
  }

  /** 停用（热卸载）：调 deactivate（抛错不影响摘除）→ 摘掉命令 */
  async disable(id: string): Promise<void> {
    const act = this.active.get(id);
    if (act == null) return;
    this.active.delete(id);
    try {
      await act.module.deactivate?.();
    } catch {
      /* 停用失败也要摘掉：否则界面残留假命令 */
    }
  }

  /** 删除插件（先停用，再让宿主删存储） */
  async remove(id: string): Promise<void> {
    await this.disable(id);
    this.errors.delete(id);
    await this.deps.fs.remove(id);
  }

  async runCommand(pluginId: string, commandId: string): Promise<boolean> {
    const act = this.active.get(pluginId);
    const cmd = act?.commands.get(commandId);
    if (cmd == null) return false;
    await cmd.run();
    return true;
  }

  isEnabled(id: string): boolean {
    return this.active.has(id);
  }
}
