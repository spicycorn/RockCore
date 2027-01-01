/**
 * 「接入 AI」卡片：接入只有一条路——把随包的 DSH 插件包装进 DSH。
 *
 * 不猜你装了哪些 AI 工具、不替你写别人家软件的配置、不起 MCP 子进程自检（实测会卡住界面）。
 * DSH 里装没装、开没开，本软件看不见，界面上就只报"随包插件包在不在"这一件我们真知道的事。
 */
import { useAiAccess } from '../lib/aiAccess';

export function AiAccessCard() {
  const { bundle, audit, probe, busy, error, verify, openBundle } = useAiAccess();

  return (
    <section className="bg-white border border-line rounded-lg p-4">
      <h3 className="text-sm font-semibold text-slate-800">接入 AI（DSH 插件包 · 一条路）</h3>
      <p className="mt-1 text-xs text-slate-500 leading-5">
        软件里没有 AI，也不会有。装上随包的 DSH 插件包，DSH 里就会出现本软件的工具：查数据、导数据、
        改工程数据、操作界面。
      </p>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第一步 · 随包插件包</h4>
        <p className="mt-1 text-xs leading-5">
          <span className={bundle?.ready ? 'text-emerald-700' : 'text-rose-700'}>
            {bundle == null
              ? '状态未知（读取失败）'
              : bundle.ready
                ? `已就绪 · ${bundle.files.length} 个文件`
                : '读不到'}
          </span>
          <span className="ml-2 font-mono text-[0.75rem] text-slate-500">{bundle?.dir ?? ''}</span>
        </p>
        <button
          type="button"
          className="mt-1 px-2 py-1 text-xs border border-line rounded"
          onClick={() => void openBundle()}
        >
          打开这个文件夹
        </button>
        <p className="mt-1 text-[0.75rem] text-slate-400 leading-5">
          DSH 里装没装、开没开，本软件看不到——以 DSH 的「插件」页为准；这里只报随包文件在不在。
        </p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第二步 · 在 DSH 里装它（约一分钟）</h4>
        <ol className="mt-1 list-decimal pl-5 text-xs text-slate-600 leading-5">
          <li>DSH → 侧栏「插件」→「添加插件」；</li>
          <li>选上面那个文件夹（安装时安装器已把里面的 exe 路径写成真实位置）；</li>
          <li>
            装完新开一个会话，对它说：<span className="text-slate-800">「列出你可用的 rockcore 工具」</span>。
          </li>
        </ol>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">第三步 · 软件侧自检</h4>
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            className="px-2 py-1 text-xs border border-slate-700 bg-slate-800 text-white rounded disabled:opacity-50"
            disabled={busy === 'verify'}
            onClick={() => void verify()}
          >
            {busy === 'verify' ? '读取中…' : '跑一次只读查询'}
          </button>
          {probe ? (
            <span className="text-xs text-slate-700 tabular-nums">
              SQLite {probe.sqlite} ｜ 表 {probe.tables} ｜ 钻孔 {probe.holes} ｜ 分段 {probe.segments}
            </span>
          ) : (
            <span className="text-[0.75rem] text-slate-400">还没跑过</span>
          )}
        </div>
        <p className="mt-1 text-[0.75rem] text-slate-400 leading-5">
          这只证明软件侧的只读通道活着，不代表 DSH 已连上；DSH 真接上了没有，看下面的审计有没有新记录。
        </p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">数据权限 · 只有一档，不用你配</h4>
        <p className="mt-1 text-xs text-slate-600 leading-5">
          AI 能做的只有读数据与改工程数据两件事；改数据的那些（提交导入、改分段、批量应用、重算）要求它
          <span className="text-slate-800">本次会话里先成功备份</span>，没备份就直接拒绝。判定阈值、判级表与 F.0.2
          定名规则在工具表里根本没有写入口，软件本身它也改不动。
        </p>
        <p className="mt-0.5 text-[0.75rem] text-slate-400">
          必须先备份的工具清单由你在 <span className="font-mono">mcp-policy.json</span> 的 requireBackup
          里维护，改完立即生效，不用重连。
        </p>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="text-xs font-semibold text-slate-700">审计 · AI 刚才做了什么</h4>
        {!audit || audit.items.length === 0 ? (
          <p className="mt-1 text-xs text-slate-400">还没有任何调用记录。接入后让 AI 查一次数据，这里就会出现记录。</p>
        ) : (
          <ul className="mt-1">
            {audit.items.slice(0, 8).map((r, i) => (
              <li key={`${r.at ?? 0}-${i}`} className="text-[0.75rem] text-slate-500 leading-5">
                {new Date(((r.at ?? 0) as number) * 1000).toLocaleString()} ｜ {r.tool} ｜ {r.outcome} ｜ {r.ms}ms
              </li>
            ))}
          </ul>
        )}
        <p className="mt-0.5 text-[0.75rem] text-slate-400">审计文件：{audit?.path ?? ''}</p>
      </div>

      {error ? <p className="mt-2 text-xs text-rose-700">{error}</p> : null}
    </section>
  );
}
