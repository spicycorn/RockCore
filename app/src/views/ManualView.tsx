/**
 * 内置说明书视图：章节标签横排在顶部，正文按窗口宽度分栏；数据全部来自 manual/manual.ts（唯一数据源）。
 * 首次启动自动打开一次；此后从图标条最后一页「说明书」或设置页进入。
 */

import { useState } from 'react';
import clsx from 'clsx';
import { MANUAL } from '../manual/manual';

export function ManualView() {
  const [chapterKey, setChapterKey] = useState(MANUAL[0].key);
  const chapter = MANUAL.find((c) => c.key === chapterKey) ?? MANUAL[0];

  return (
    <div className="rc-view h-full flex min-h-0 flex-col">
      <nav
        className="shrink-0 flex flex-wrap items-center gap-1 border-b border-line bg-surface px-3 py-1.5"
        aria-label="说明书目录"
      >
        {MANUAL.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-current={c.key === chapter.key ? 'page' : undefined}
            onClick={() => setChapterKey(c.key)}
            className={clsx(
              'inline-flex items-center rounded border px-2 py-1 text-[0.8125rem] transition-colors',
              c.key === chapter.key
                ? 'border-primary-500 bg-primary-50 font-medium text-primary-700'
                : 'border-line bg-surface text-slate-600 hover:bg-slate-100',
            )}
          >
            {c.title}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
        <h2 className="mb-3 text-sm font-semibold text-slate-800">{chapter.title}</h2>
        <div className="rc-manual-grid">
          {chapter.sections.map((s) => (
            <section key={s.title} className="min-w-0">
              <h3 className="mb-1 text-[0.8125rem] font-semibold text-primary-700">{s.title}</h3>
              <ul className="space-y-1">
                {s.lines.map((line) => (
                  <li key={line} className="flex gap-1.5 text-[0.8125rem] leading-5 text-slate-700">
                    <span className="shrink-0 text-slate-400">·</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
