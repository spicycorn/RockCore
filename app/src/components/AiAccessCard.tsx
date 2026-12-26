/**
 * 「接入 AI」卡片：给**不懂 MCP 的普通用户**用的说明书（PLAN-my49wqw0 重写）。
 *
 * 2026-12-26 用户裁定：删掉"自动检测客户端 + 一键写配置 + 接入自检"——
 * 扫盘识别不准、自检起子进程还会把界面卡死。现在这里只是一份**照着做就能接上**的说明书：
 * ① 选你的 AI 工具、找到它的 MCP 设置入口 → ② 复制现成配置片段贴进去 → ③ 重启工具、让它列工具验证。
 * 下面保留两件必须留在软件里的事：**权限档（只有你能改）**与**最近审计**。
 * 这里没有任何 AI 对话入口，也绝不出现"检测中/自检中"这类会卡住的按钮。
 */
import { useState } from 'react';
import { MANUAL_CLIENTS, MODE_HINT, useAiAccess, type PolicyView } from '../lib/aiAccess';

const MODES: PolicyView['mode'][] = ['read', 'data', 'code'];

export function AiAccessCard() {
  const { policy, audit, busy, error, setMode, exePath } = useAiAccess();
  const [pending, setPending] = useState<PolicyView['mode'] | null>(null);
  const [clientId, setClientId] = useState(MANUAL_CLIENTS[0].id);
  const [copied, setCopied] = useState('');
  const client = MANUAL_CLIENTS.find((c) => c.id === clientId) ?? MANUAL_CLIENTS[0];
  const snippet = client.snippet(exePath);

  const copy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      window.setTimeout(() => setCopied(''), 2500);
    } catch {
      setCopied('fail');
    }
  };

  return (
    <section className="bg-white border border-line rounded-lg p-4">
      <h3 className="text-sm font-semibold text-slate-800">接入 AI（对外接口 · 配置说明书）</h3>
      <p className="mt-1 text-xs text-slate-500 leading-5">
        软件里没有 AI，也不会有。你可以用自己电脑上的 AI 工具（Claude、Cursor、opencode、goose、DSH 等）
        连上本软件，让它帮你查数据、导数据、改软件。照下面三步做就能接上——
        软件不猜你装了哪些工具（猜不准反而误事），配置由你亲手贴，两分钟搞定。
      </p>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第一步 · 选你的 AI 工具，找到它的 MCP 设置入口</h4>
        <div className="mt-2 flex flex-wrap gap-1">
          {MANUAL_CLIENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`px-2 py-1 text-xs border rounded ${
                clientId === c.id ? 'border-slate-700 bg-slate-100 text-slate-800' : 'border-line text-slate-500'
              }`}
              onClick={() => setClientId(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-600 leading-5">{client.where}</p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第二步 · 复制这段配置，贴进去</h4>
        <p className="mt-1 text-xs text-slate-500 leading-5">
          路径已按本机安装位置自动填好：<span className="font-mono">{exePath}</span>
          {exePath.includes('software') ? '' : '（若与实际安装位置不符，请把路径改成你的安装目录）'}
        </p>
        <pre className="mt-2 bg-slate-50 border border-line rounded p-2 text-[0.7rem] overflow-x-auto select-all whitespace-pre-wrap">
          {snippet}
        </pre>
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            className="px-2 py-1 text-xs border border-line rounded"
            onClick={() => void copy(snippet, 'snippet')}
          >
            {copied === 'snippet' ? '已复制 ✓' : '复制上面这段'}
          </button>
          <button
            type="button"
            className="px-2 py-1 text-xs border border-line rounded"
            onClick={() => void copy(exePath, 'exe')}
          >
            {copied === 'exe' ? '已复制 ✓' : '只复制 exe 路径'}
          </button>
          {copied === 'fail' ? (
            <span className="text-[0.7rem] text-rose-700">剪贴板不可用：请在上面文本框里手动全选复制</span>
          ) : null}
        </div>
        {client.note ? <p className="mt-1 text-[0.7rem] text-slate-400 leading-5">{client.note}</p> : null}
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第三步 · 重启 AI 工具，一句话验证接上了</h4>
        <p className="mt-1 text-xs text-slate-600 leading-5">
          重启那个 AI 工具（配置只在启动时读取），对它说：
          <span className="text-slate-800">「列出你可用的 MCP 工具里跟 rockcore 有关的」</span>
          ——能报出 rockcore 的工具名就接上了。接不上按这三条查： ① 配置里的 exe 路径是否真是你的安装位置；②
          客户端要不要先退出重开；③ 下面的权限档是不是你想要的档。 每一步的详细说明见仓库文档{' '}
          <span className="font-mono">docs/AI接入说明书.md</span>。
        </p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">权限档 · 决定 AI 能干什么（只有你能改）</h4>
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
        <h4 className="text-xs font-semibold text-slate-700">审计 · AI 刚才做了什么</h4>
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
