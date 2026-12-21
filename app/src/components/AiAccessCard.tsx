/**
 * 「接入 AI」卡片：给**不懂 MCP 的普通用户**用。
 * 三步：① 看到本机装了哪些 AI 客户端 → ② 点「接入」（软件替它写好配置，写前先备份）→ ③ 看自检绿灯。
 * 另有权限档三选（只有这里能改，AI 自己改不了）与最近审计。
 * 这里没有任何对话入口——AI 只从外部客户端进来。
 */
import { useState } from 'react';
import { MODE_HINT, useAiAccess, type PolicyView } from '../lib/aiAccess';

const MODES: PolicyView['mode'][] = ['read', 'data', 'code'];

export function AiAccessCard() {
  const { clients, policy, audit, test, busy, error, refresh, install, uninstall, runSelftest, setMode } =
    useAiAccess();
  const [pending, setPending] = useState<PolicyView['mode'] | null>(null);

  const detected = clients.filter((c) => c.found);

  return (
    <section className="bg-white border border-line rounded-lg p-4">
      <h3 className="text-sm font-semibold text-slate-800">接入 AI（对外接口）</h3>
      <p className="mt-1 text-xs text-slate-500 leading-5">
        软件里没有 AI，也不会有。你可以用自己电脑上的 AI 工具（Claude、Cursor、opencode、goose 等）连上本软件，
        让它帮你查数据、导数据、改软件。下面这个卡片负责把这件事变简单。
      </p>

      <div className="mt-3 flex items-center gap-2">
        <button type="button" className="px-2 py-1 text-xs border border-line rounded" onClick={() => void refresh()}>
          重新检测
        </button>
        <button
          type="button"
          className="px-2 py-1 text-xs border border-line rounded"
          disabled={busy === 'selftest'}
          onClick={() => void runSelftest()}
        >
          {busy === 'selftest' ? '自检中…' : '接入自检'}
        </button>
        <span className="text-[0.7rem] text-slate-400">自检 = 真的起一次接口并列出工具，不是看界面上有字</span>
      </div>

      {test ? (
        <p className={`mt-2 text-xs leading-5 ${test.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
          {test.ok
            ? `连接成功：接口可用，工具 ${test.toolCount} 个，当前权限档 ${test.mode}（${test.elapsedMs}ms）`
            : `连接失败：${test.error || '未知原因'}`}
        </p>
      ) : null}

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第一步 · 选一个 AI 工具接入</h4>
        {detected.length === 0 ? (
          <div className="mt-2 text-xs text-slate-600 leading-5">
            没检测到可用的 AI 工具。你可以：
            <ol className="mt-1 ml-4 list-decimal">
              <li>先装一个（推荐 Claude 桌面版或 Cursor，装好回来点「重新检测」）；</li>
              <li>或者手动把下面这段配置贴进你用的工具的 MCP 设置里：</li>
            </ol>
            <pre className="mt-1 bg-slate-50 border border-line rounded p-2 text-[0.7rem] overflow-x-auto">{`{
  "mcpServers": {
    "rockcore": {
      "command": "软件安装目录\\\\rockcore.exe",
      "args": ["mcp", "--stdio"]
    }
  }
}`}</pre>
          </div>
        ) : (
          <ul className="mt-2">
            {detected.map((c) => (
              <li key={c.id} className="flex items-center gap-2 py-1 text-xs">
                <span className="w-40 text-slate-700">{c.name}</span>
                <span className={c.installed ? 'text-emerald-700' : 'text-slate-400'}>
                  {c.installed ? '已接入' : '未接入'}
                </span>
                {c.autoWritable ? (
                  c.installed ? (
                    <button
                      type="button"
                      className="px-2 py-0.5 border border-line rounded"
                      disabled={busy === `uninstall:${c.id}`}
                      onClick={() => void uninstall(c.id)}
                    >
                      {busy === `uninstall:${c.id}` ? '撤销中…' : '撤销接入'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="px-2 py-0.5 border border-line rounded"
                      disabled={busy === `install:${c.id}`}
                      onClick={() => void install(c.id)}
                    >
                      {busy === `install:${c.id}` ? '写入中…' : '接入'}
                    </button>
                  )
                ) : (
                  <span className="text-slate-400">{c.note || '这个工具需要手动配置'}</span>
                )}
                <span className="text-[0.65rem] text-slate-400 truncate max-w-[28ch]" title={c.path}>
                  {c.path}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-[0.7rem] text-slate-400 leading-5">
          接入 = 软件往那个工具的配置文件里加一条 RockCore
          接口。**写入前会先把你的原文件备份**，随时可「撤销接入」还原； 其它条目软件一个都不动。
        </p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第二步 · 决定 AI 能干什么（只有你能改）</h4>
        <div className="mt-2 flex items-center gap-2">
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`px-2 py-1 text-xs border rounded ${policy?.mode === m ? 'border-slate-700 bg-slate-100 text-slate-800' : 'border-line text-slate-500'}`}
              disabled={busy === `mode:${m}` || policy?.mode === m}
              onClick={() => setPending(m)}
            >
              {m === 'read' ? '只读' : m === 'data' ? '可改数据' : '可改软件'}
            </button>
          ))}
          <span className="text-[0.7rem] text-slate-400">当前：{policy?.mode ?? '未知'}</span>
        </div>
        <p className="mt-1 text-xs text-slate-500 leading-5">{policy ? MODE_HINT[policy.mode] : ''}</p>
        <p className="mt-0.5 text-[0.7rem] text-slate-400">
          策略文件：{policy?.path ?? '未找到（按最保守的只读运行）'}
        </p>
        {pending ? (
          <div className="mt-2 border border-amber-300 bg-amber-50 rounded p-2 text-xs text-amber-900 leading-5">
            确定切到「{pending === 'read' ? '只读' : pending === 'data' ? '可改数据' : '可改软件'}」吗？
            <div className="mt-1">{MODE_HINT[pending]}</div>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="px-2 py-0.5 border border-amber-400 rounded"
                onClick={() => {
                  const m = pending;
                  setPending(null);
                  void setMode(m);
                }}
              >
                确定切换
              </button>
              <button type="button" className="px-2 py-0.5 border border-line rounded" onClick={() => setPending(null)}>
                取消
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第三步 · AI 刚才做了什么（审计）</h4>
        {!audit || audit.items.length === 0 ? (
          <p className="mt-1 text-xs text-slate-400">还没有任何调用记录。接入后让 AI 查一次数据，这里就会出现记录。</p>
        ) : (
          <ul className="mt-1">
            {audit.items.slice(0, 8).map((r, i) => (
              <li key={`${r.at ?? 0}-${i}`} className="text-[0.7rem] text-slate-500 leading-5">
                {new Date(((r.at ?? 0) as number) * 1000).toLocaleString()} ｜ {r.tool} ｜ {r.mode} ｜ {r.outcome} ｜{' '}
                {r.ms}ms
              </li>
            ))}
          </ul>
        )}
        <p className="mt-0.5 text-[0.65rem] text-slate-400">审计文件：{audit?.path ?? ''}</p>
      </div>

      {error ? <p className="mt-2 text-xs text-rose-700">{error}</p> : null}
    </section>
  );
}
