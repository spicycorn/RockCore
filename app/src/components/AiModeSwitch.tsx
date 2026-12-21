/**
 * AI 工作台的三档模式开关（计划 / 操作软件 / 修改软件）。
 *
 * 单独成一个组件有两个原因：一是它自己持有订阅，不必把 hook 塞进 AiDrawer 那一长串状态里；
 * 二是模式是**权限档**，界面上必须一直看得见——看不见就容易在操作软件档下以为在只读状态。
 * 模式只由用户手动点选，代码不会自动改档（用户明确要求：需要时自己切）。
 */
import { useEffect, useState } from 'react';
import { AI_MODES, getAiMode, setAiMode, subscribeAiMode } from '../lib/aiMode';
import { openAiEvolvePanel } from './AiEvolvePanel';

/**
 * 只读的权限说明（不是开关）：告诉现场"当前这一档 AI 能做什么"。
 * 原来这里是「可操作（关 = 只读）」勾选框，与三档模式重复表达权限、还会互相打架，已收编为模式驱动。
 */
export function AiPermissionNote() {
  const [mode, setMode] = useState(getAiMode());
  useEffect(() => subscribeAiMode(setMode), []);
  const m = AI_MODES.find((x) => x.id === mode);
  return (
    <span
      className="flex items-center gap-1.5 text-slate-600"
      title="权限由档位决定：计划模式只读；操作软件与修改软件可写。写与危险操作仍会逐次确认并留审计"
    >
      权限：{mode === 'plan' ? '只读（计划模式）' : `可操作（${m?.label ?? mode}）`}
    </span>
  );
}

export function AiModeSwitch() {
  const [mode, setMode] = useState(getAiMode());
  useEffect(() => subscribeAiMode(setMode), []);

  return (
    <div className="ml-auto flex items-center gap-1" role="group" aria-label="AI 工作台模式">
      {AI_MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          aria-pressed={m.id === mode}
          // 档位全称放 title：抽屉头部宽度有限，正文里塞长句会把整行挤断（1440 宽下实测过）
          title={`${m.label}：${m.hint}`}
          onClick={() => setAiMode(m.id)}
          className={
            'h-6 px-2 rounded border text-[0.6875rem] whitespace-nowrap shrink-0 ' +
            (m.id === mode
              ? 'bg-primary-600 text-white border-primary-600'
              : 'bg-surface text-slate-600 border-line hover:bg-primary-50')
          }
        >
          {m.label}
        </button>
      ))}
      {/* 模式只是权限档，点它不该弹窗（用户纠正）；这一档要看改软件的状态与回滚时，才由人按需打开 */}
      {mode === 'modify' && (
        <button
          type="button"
          className="h-6 px-2 rounded border border-line text-[0.6875rem] text-slate-600 hover:bg-primary-50 whitespace-nowrap shrink-0"
          title="改软件的状态、检查结果与回滚点（不自动弹出，你点才看）"
          onClick={openAiEvolvePanel}
        >
          改软件状态
        </button>
      )}
    </div>
  );
}
