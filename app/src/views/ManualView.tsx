/**
 * 内置说明书视图：左列章节、右侧要点，数据全部来自 manual/manual.ts（唯一数据源）。
 * 首次启动自动打开一次；此后从图标条最后一页「说明书」或设置页进入。
 */

import { useState } from 'react';
import clsx from 'clsx';
import { MANUAL } from '../manual/manual';

export function ManualView() {
  const [chapterKey, setChapterKey] = useState(MANUAL[0].key);
  const chapter = MANUAL.find((c) => c.key === chapterKey) ?? MANUAL[0];

  return (
    <div className="rc-view h-full flex min-h-0">
      <nav className="w-40 shrink-0 border-r border-line bg-surface py-2 overflow-y-auto" aria-label="说明书目录">
        {MANUAL.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-current={c.key === chapter.key ? 'page' : undefined}
            onClick={() => setChapterKey(c.key)}
            className={clsx(
              'block w-full text-left px-3 py-2 text-[0.8125rem] border-l-2 transition-colors',
              c.key === chapter.key
                ? 'border-primary-500 bg-primary-50 text-primary-700 font-medium'
                : 'border-transparent text-slate-600 hover:bg-slate-100',
            )}
          >
            {c.title}
          </button>
        ))}
      </nav>
      <div className="flex-1 min-w-0 overflow-y-auto px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-800 mb-3">{chapter.title}</h2>
        <div className="max-w-[80ch] space-y-4">
          {chapter.sections.map((s) => (
            <section key={s.title}>
              <h3 className="text-[0.8125rem] font-semibold text-primary-700 mb-1">{s.title}</h3>
              <ul className="space-y-1">
                {s.lines.map((line) => (
                  <li key={line} className="text-[0.8125rem] text-slate-700 leading-5 flex gap-1.5">
                    <span className="text-slate-400 shrink-0">·</span>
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
