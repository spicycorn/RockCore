import { describe, expect, it, vi } from "vitest";
import {
  PluginRuntime,
  defaultImportPluginModule,
  validatePluginManifest,
  type PluginFs,
} from "../plugins";
import type { PluginContext, PluginModule } from "../types";

function makeFs(seed: Record<string, Record<string, string>> = {}): {
  fs: PluginFs;
  store: Map<string, Record<string, string>>;
} {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, { ...v }]));
  const fs: PluginFs = {
    listIds: async () => [...store.keys()],
    read: async (id, file) => store.get(id)?.[file] ?? null,
    write: async (id, file, content) => {
      const dir = store.get(id) ?? {};
      dir[file] = content;
      store.set(id, dir);
    },
    remove: async (id) => {
      store.delete(id);
    },
  };
  return { fs, store };
}

const manifestOf = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ id: "demo", name: "演示插件", version: "1.0.0", ...over });

describe("validatePluginManifest", () => {
  it("合法 manifest（含默认 main、permissions 可省）", () => {
    const r = validatePluginManifest({
      id: "demo",
      name: "演示插件",
      version: "1.0.0",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest).toMatchObject({
        id: "demo",
        name: "演示插件",
        version: "1.0.0",
        main: "main.js",
      });
    }
  });

  it("非法 id / 空名 / 版本不是 x.y.z / main 带路径 / permissions 非数组 → 可读错误", () => {
    const cases: Array<[unknown, RegExp]> = [
      [null, /必须是对象/],
      [{ id: "Demo!", name: "x", version: "1.0.0" }, /id 必须是/],
      [{ id: "demo", name: " ", version: "1.0.0" }, /name 不能为空/],
      [{ id: "demo", name: "x", version: "1.0" }, /version 必须是 x\.y\.z/],
      [
        { id: "demo", name: "x", version: "1.0.0", main: "../evil.js" },
        /main 只能是/,
      ],
      [
        { id: "demo", name: "x", version: "1.0.0", main: "a/b.js" },
        /main 只能是/,
      ],
      [
        { id: "demo", name: "x", version: "1.0.0", permissions: "tool" },
        /permissions 必须是字符串数组/,
      ],
    ];
    for (const [raw, re] of cases) {
      const r = validatePluginManifest(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(re);
    }
  });
});

describe("PluginRuntime：列表与热插拔", () => {
  it("list：缺 manifest → invalid；好插件 → disabled", async () => {
    const { fs } = makeFs({
      broken: {},
      bad: { "plugin.json": "{ not json" },
      good: {
        "plugin.json": manifestOf(),
        "main.js": "export function activate(){}",
      },
    });
    const rt = new PluginRuntime({
      fs,
      callTool: async () => ({ ok: true, content: "" }),
    });
    const list = await rt.list();
    expect(list.map((p) => [p.id, p.status])).toEqual([
      ["broken", "invalid"],
      ["bad", "invalid"],
      ["good", "disabled"],
    ]);
    expect(list[2].manifest?.name).toBe("演示插件");
  });

  it("enable：import → activate(ctx)；注册的命令进 list；runCommand 能执行", async () => {
    const { fs } = makeFs({
      demo: {
        "plugin.json": manifestOf(),
        "main.js": "export function activate(){}",
      },
    });
    const ran = vi.fn();
    const importModule = vi.fn(async (): Promise<PluginModule> => ({
      activate: (ctx: PluginContext) => {
        ctx.registerCommand({ id: "hello", title: "打个招呼", run: ran });
      },
    }));
    const callTool = vi.fn(async () => ({ ok: true, content: "ok" }));
    const rt = new PluginRuntime({ fs, callTool, importModule });
    const rec = await rt.enable("demo");
    expect(rec.status).toBe("enabled");
    expect(rec.commands.map((c) => c.id)).toEqual(["hello"]);

    const list = await rt.list();
    expect(list[0].status).toBe("enabled");
    expect(await rt.runCommand("demo", "hello")).toBe(true);
    expect(ran).toHaveBeenCalledTimes(1);
    expect(await rt.runCommand("demo", "nope")).toBe(false);
    expect(rt.isEnabled("demo")).toBe(true);
  });

  it("ctx.callTool 透传给宿主（同一套权限/确认/审计由宿主负责）", async () => {
    const { fs } = makeFs({
      demo: { "plugin.json": manifestOf(), "main.js": "x" },
    });
    const callTool = vi.fn(async () => ({ ok: true, content: "tool-result" }));
    let got: unknown = null;
    const rt = new PluginRuntime({
      fs,
      callTool,
      importModule: async () => ({
        activate: async (ctx: PluginContext) => {
          got = await ctx.callTool("list_projects", { a: 1 });
        },
      }),
    });
    await rt.enable("demo");
    expect(callTool).toHaveBeenCalledWith("list_projects", { a: 1 });
    expect(got).toEqual({ ok: true, content: "tool-result" });
  });

  it("activate 抛错 / 缺 activate 导出 → 标记 failed，不进入 active", async () => {
    const { fs } = makeFs({
      boom: { "plugin.json": manifestOf({ id: "boom" }), "main.js": "x" },
      noact: { "plugin.json": manifestOf({ id: "noact" }), "main.js": "x" },
    });
    const rt = new PluginRuntime({
      fs,
      callTool: async () => ({ ok: true, content: "" }),
      importModule: async (code) => {
        if (code === "noop") return {} as PluginModule;
        return {
          activate: () => {
            throw new Error("激活失败");
          },
        };
      },
    });
    const a = await rt.enable("boom");
    expect(a.status).toBe("failed");
    expect(a.error).toContain("激活失败");
    expect(rt.isEnabled("boom")).toBe(false);

    const { fs: fs2 } = makeFs({
      noact: { "plugin.json": manifestOf({ id: "noact" }), "main.js": "noop" },
    });
    const rt2 = new PluginRuntime({
      fs: fs2,
      callTool: async () => ({ ok: true, content: "" }),
      importModule: async () => ({}),
    });
    const b = await rt2.enable("noact");
    expect(b.status).toBe("failed");
    expect(b.error).toContain("activate");
  });

  it("disable：调 deactivate、摘掉命令；随后可再 enable", async () => {
    const { fs } = makeFs({
      demo: { "plugin.json": manifestOf(), "main.js": "x" },
    });
    const deactivate = vi.fn();
    const importModule = vi.fn(async (): Promise<PluginModule> => ({
      activate: (ctx: PluginContext) => {
        ctx.registerCommand({ id: "c", title: "C", run: () => undefined });
      },
      deactivate,
    }));
    const rt = new PluginRuntime({
      fs,
      callTool: async () => ({ ok: true, content: "" }),
      importModule,
    });
    await rt.enable("demo");
    await rt.disable("demo");
    expect(deactivate).toHaveBeenCalledTimes(1);
    expect(rt.isEnabled("demo")).toBe(false);
    expect((await rt.list())[0].status).toBe("disabled");
    expect((await rt.list())[0].commands).toEqual([]);

    const again = await rt.enable("demo");
    expect(again.status).toBe("enabled");
  });

  it("remove：先停用，再删存储", async () => {
    const { fs, store } = makeFs({
      demo: { "plugin.json": manifestOf(), "main.js": "x" },
    });
    const deactivate = vi.fn();
    const rt = new PluginRuntime({
      fs,
      callTool: async () => ({ ok: true, content: "" }),
      importModule: async () => ({ activate: () => undefined, deactivate }),
    });
    await rt.enable("demo");
    await rt.remove("demo");
    expect(deactivate).toHaveBeenCalledTimes(1);
    expect(store.has("demo")).toBe(false);
    expect(await rt.list()).toEqual([]);
  });

  it("registerCommand 坏参数/超 20 条 → activate 失败（failed）", async () => {
    const { fs } = makeFs({
      demo: { "plugin.json": manifestOf(), "main.js": "x" },
    });
    const rt = new PluginRuntime({
      fs,
      callTool: async () => ({ ok: true, content: "" }),
      importModule: async () => ({
        activate: (ctx: PluginContext) => {
          for (let i = 0; i < 21; i++)
            ctx.registerCommand({
              id: `c${i}`,
              title: "t",
              run: () => undefined,
            });
        },
      }),
    });
    const rec = await rt.enable("demo");
    expect(rec.status).toBe("failed");
    expect(rec.error).toContain("最多注册");
  });

  it("defaultImportPluginModule 是函数（浏览器侧才真跑 Blob import；jsdom/node 下不在这里测）", () => {
    expect(typeof defaultImportPluginModule).toBe("function");
  });

  it("CSP 放行 script-src blob:（插件热加载靠 Blob URL import）；其它指令不变", async () => {
    const fs = (await import(/* @vite-ignore */ "node:" + "fs")) as { readFileSync(p: string, e: string): string };
    const proc = (globalThis as { process?: { cwd(): string } }).process;
    const p = `${proc != null ? proc.cwd() : "."}/src-tauri/tauri.conf.json`;
    const conf = JSON.parse(fs.readFileSync(p, "utf8")) as { app: { security: { csp: string } } };
    const csp = conf.app.security.csp;
    expect(csp).toContain("script-src 'self' blob:");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("connect-src 'self' https: http:");
  });
});
