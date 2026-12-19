/**
 * 右侧 AI 助手抽屉（Ctrl+Shift+I 开合，任何视图都能叫出）。
 *
 * 这里只做界面：消息气泡、流式文字、工具卡片、可操作开关、未配置引导。
 * 对话/工具循环/权限/确认/审计的规则全在 evolve 核心与 evolveAdapter 里——界面不重复判、不绕过。
 */

import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store/app';
import { Button, askConfirmAsync } from './ui';
import {
  HISTORY_KEY,
  createEvolve,
  parseHistory,
  type ChatMessage,
  type Evolve,
  type ToolProgress,
} from '../../../evolve/src/index';
import {
  AI_DEFAULTS,
  isAiConfigured,
  isAiReady,
  isLocalEndpoint,
  loadAiConfig,
  saveAiConfig,
  type AiConfig,
} from '../lib/aiConfig';
import { createRockCoreEvolveAdapter } from '../lib/evolveAdapter';
import { getSetting } from '../db/repos';
import { pickAttachmentFiles } from '../lib/dialogs';
import { bundledTemplate, readFileBytes } from '../lib/tauri';
import {
  AI_IMAGE_MAX_MB_KEY,
  DEFAULT_AI_IMAGE_MAX_MB,
  checkAiImageSize,
  formatKb,
  imageBytesToDataUrl,
  parseAiImageMaxMb,
} from '../lib/aiImage';
import { normalizeHoleNo, previewWorkbook } from '../engine/excelImport';
import {
  VISION_HISTORY_KEY,
  VISION_SYSTEM_PROMPT,
  recognizeVisionRecord,
  recordToWorkbookBytes,
  summarizeVisionPreview,
} from '../lib/aiVisionImport';

let toggleListener: (() => void) | null = null;

/** 供 App（快捷键 / 顶栏按钮）开合抽屉 */
export function toggleAiDrawer(): void {
  toggleListener?.();
}

interface ToolItem extends ToolProgress {
  key: number;
}

function contentText(content: ChatMessage['content']): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  return content
    .filter((p) => p.type === 'text')
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('\n');
}

/** 工具进度卡片：start 新开一条，done/error/denied 合并回最近一条同工具的 start */
function applyProgress(list: ToolItem[], p: ToolProgress): ToolItem[] {
  if (p.phase === 'start') return [...list, { ...p, key: list.length }];
  for (let i = list.length - 1; i >= 0; i--) {
    const it = list[i];
    if (it.tool === p.tool && it.phase === 'start') {
      const next = list.slice();
      next[i] = { ...it, ...p, key: it.key };
      return next;
    }
  }
  return [...list, { ...p, key: list.length }];
}

function phaseLabel(phase: ToolProgress['phase']): string {
  if (phase === 'start') return '执行中…';
  if (phase === 'done') return '完成';
  if (phase === 'denied') return '已拒绝';
  return '失败';
}

/** fetch 取消抛的是 DOMException（不一定是 Error 实例），按 name 判；消息字段统一取 */
function errorText(ex: unknown): string {
  if (ex instanceof Error) return ex.message;
  if (typeof ex === 'object' && ex !== null && 'message' in ex) return String((ex as { message?: unknown }).message);
  return String(ex);
}

function isAbortError(ex: unknown): boolean {
  return typeof ex === 'object' && ex !== null && (ex as { name?: unknown }).name === 'AbortError';
}

interface ImageAttachment {
  id: number;
  name: string;
  sizeBytes: number;
  dataUrl: string;
}

export function AiDrawer() {
  const [open, setOpen] = useState(false);
  const [adapter] = useState(() => createRockCoreEvolveAdapter());
  const [evolve] = useState<Evolve>(() => createEvolve(adapter));
  const toast = useApp((s) => s.toast);
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState('');
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [imageMaxMb, setImageMaxMb] = useState(DEFAULT_AI_IMAGE_MAX_MB);
  const imageSeqRef = useRef(0);
  const [visionNote, setVisionNote] = useState<string | null>(null);

  useEffect(() => {
    toggleListener = (): void => setOpen((o) => !o);
    return (): void => {
      toggleListener = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async (): Promise<void> => {
      const db = useApp.getState().db;
      let cfg: AiConfig = { ...AI_DEFAULTS };
      if (db != null) {
        try {
          cfg = await loadAiConfig(db);
        } catch {
          /* 读不到配置就按未配置显示 */
        }
      }
      if (alive) setConfig(cfg);
      if (db != null) {
        try {
          setImageMaxMb(parseAiImageMaxMb(await getSetting(db, AI_IMAGE_MAX_MB_KEY)));
        } catch {
          /* 用默认上限 */
        }
      }
      const saved = await adapter.storage.get(HISTORY_KEY);
      if (alive) setMessages(parseHistory(saved));
    })();
    return (): void => {
      alive = false;
    };
  }, [open, adapter]);

  const cfg: AiConfig = config ?? { ...AI_DEFAULTS };
  const configured = isAiConfigured(cfg);
  const ready = isAiReady(cfg);
  const external = configured && !isLocalEndpoint(cfg.baseUrl);

  function stop(): void {
    controllerRef.current?.abort();
  }

  async function addImageBytes(name: string, buffer: ArrayBuffer): Promise<void> {
    const bytes = new Uint8Array(buffer);
    const sizeError = checkAiImageSize(name, bytes.byteLength, imageMaxMb);
    if (sizeError != null) {
      toast('warn', sizeError);
      return;
    }
    const dataUrl = imageBytesToDataUrl(name, bytes);
    if (dataUrl == null) {
      toast('warn', `「${name}」不是支持的图片格式（jpg/png/gif/webp/bmp）`);
      return;
    }
    imageSeqRef.current += 1;
    const id = imageSeqRef.current;
    setImages((list) => [...list, { id, name, sizeBytes: bytes.byteLength, dataUrl }]);
  }

  async function pickImages(): Promise<void> {
    const picked = await pickAttachmentFiles();
    if (picked == null) return;
    for (const path of picked) {
      const name = path.split(/[\\/]/).pop() ?? path;
      try {
        await addImageBytes(name, await readFileBytes(path));
      } catch (ex) {
        toast('error', `读取图片失败：${ex instanceof Error ? ex.message : String(ex)}`);
      }
    }
  }

  async function addFileObjects(files: File[]): Promise<void> {
    for (const file of files) {
      const name = file.name !== '' ? file.name : `paste.${(file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg')}`;
      try {
        await addImageBytes(name, await file.arrayBuffer());
      } catch (ex) {
        toast('error', `读取图片失败：${ex instanceof Error ? ex.message : String(ex)}`);
      }
    }
  }

  async function send(): Promise<void> {
    const text = input.trim();
    const imgs = images;
    if ((text === '' && imgs.length === 0) || sending) return;
    if (imgs.length > 0) {
      await sendVision(text, imgs);
      return;
    }
    const effectiveText = text !== '' ? text : '请识别这张图片里的岩心记录。';
    setInput('');
    setError(null);
    setStreaming('');
    setTools([]);
    setSending(true);
    const controller = new AbortController();
    controllerRef.current = controller;
    setMessages((m) => [...m, { role: 'user', content: effectiveText }]);
    try {
      await evolve.send(effectiveText, {
        signal: controller.signal,
        images: imgs.map((i) => i.dataUrl),
        onDelta: (d) => setStreaming((s) => s + d),
        onTool: (p) => setTools((list) => applyProgress(list, p)),
      });
      // 以核心持久化的历史为准（成功才落库，失败/取消的那一轮不在里面）
      const saved = await adapter.storage.get(HISTORY_KEY);
      setMessages(parseHistory(saved));
      setStreaming('');
      setImages([]);
    } catch (ex) {
      setError(isAbortError(ex) ? '已取消：这一轮没有写入历史，输入已退回输入框，可以改完再发。' : errorText(ex));
      setMessages((m) => m.slice(0, -1));
      setInput(text);
    } finally {
      setSending(false);
      setStreaming('');
      setTools([]);
      controllerRef.current = null;
    }
  }

  /**
   * 手写/照片 → 导入：视觉识别 → 回填 v14 模板 → previewWorkbook 校验 → 摘要 → 用户确认 → 提交。
   * 识别结果只是草稿：必须经现有导入校验；有阻断行一律不写库；未知孔号按孔号新建；
   * 提交前的确认走软件内确认框（危险样式），与手工导入的"整体替换"语义一致。
   */
  async function sendVision(text: string, imgs: ImageAttachment[]): Promise<void> {
    setInput('');
    setError(null);
    setStreaming('');
    setTools([]);
    setVisionNote(null);
    setSending(true);
    const controller = new AbortController();
    controllerRef.current = controller;
    setMessages((m) => [...m, { role: 'user', content: text !== '' ? text : '（识别图片里的岩心记录）' }]);
    try {
      const visionEvolve = createEvolve(
        { ...adapter, tools: [], systemPrompt: () => VISION_SYSTEM_PROMPT },
        { historyKey: VISION_HISTORY_KEY },
      );
      const rec = await recognizeVisionRecord(
        visionEvolve,
        imgs.map((i) => i.dataUrl),
        {
          signal: controller.signal,
          ...(text !== '' ? { hint: text } : {}),
          onDelta: (d) => setStreaming((s) => s + d),
        },
      );
      if (!rec.ok) {
        setError(rec.error);
        setInput(text);
        return;
      }
      const template = await bundledTemplate();
      const bytes = await recordToWorkbookBytes(rec.record, template);
      const preview = await previewWorkbook(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        useApp.getState().config,
      );
      if (preview.error != null) {
        setError(`识别结果无法导入：${preview.error}`);
        setInput(text);
        return;
      }
      const summary = summarizeVisionPreview(preview);
      const lines = [
        `孔号：${summary.boreholeNo ?? '（表内没填）'}`,
        `回次行：${summary.rowCount} 行 · 阻断 ${summary.blockedCount} · 警告 ${summary.warningCount} · ${summary.segmentNote}`,
      ];
      if (summary.issues.length > 0) {
        lines.push('', '问题行（前 10 条）：');
        for (const issue of summary.issues) {
          lines.push(
            `第 ${issue.rowNumber} 行（回次 ${issue.runNo ?? '—'}）${issue.status === 'blocked' ? '阻断' : '警告'}：${issue.messages.join('；')}`,
          );
        }
      }
      setVisionNote(lines.join('\n'));
      if (summary.blockedCount > 0) {
        setError('识别结果里有阻断行：请重新拍摄/识别，或改用「导入 Excel」手工填。未写入数据库。');
        return;
      }
      const ok = await askConfirmAsync({
        title: 'AI 识别结果确认导入',
        detail: `${lines.join('\n')}\n\n确认后将整体替换目标钻孔的旧回次与分段数据。`,
        confirmText: '确认导入',
        danger: true,
      });
      if (!ok) {
        setError('已取消：识别结果没有写入数据库。');
        return;
      }
      const state = useApp.getState();
      const templateNo = preview.boreholeNo;
      const matched =
        templateNo != null
          ? (state.boreholes.find((b) => normalizeHoleNo(b.number) === normalizeHoleNo(templateNo)) ?? null)
          : null;
      let targetId: number | null = null;
      let createdHole = false;
      if (matched != null) {
        targetId = matched.id;
      } else if (templateNo == null) {
        targetId = state.boreholeId;
        if (targetId == null) {
          setError('表内没填孔号，当前也没有选中钻孔：请先在左侧选一个钻孔再识别导入。');
          return;
        }
      } else {
        const newId = await state.createBoreholeFromTemplate(templateNo, preview.holeParams);
        if (newId == null) {
          setError('新建钻孔失败（数据库未就绪？）');
          return;
        }
        targetId = newId;
        createdHole = true;
      }
      const paramCount = Object.values(preview.holeParams).filter((v) => typeof v === 'number').length;
      if (!createdHole && paramCount > 0) await state.applyTemplateParams(targetId, preview.holeParams);
      const fileName = `AI识别-${new Date().toISOString().slice(0, 10)}.xlsx`;
      const committed = await state.commitImport(preview, fileName, 0, targetId);
      if (!committed) {
        setError('提交导入失败（数据库未就绪？）');
        return;
      }
      setImages([]);
      setVisionNote(`已导入：${summary.rowCount} 行 / ${summary.segmentCount} 段（孔号 ${templateNo ?? '—'}）`);
      toast('success', `AI 识别并导入完成：${summary.rowCount} 行、${summary.segmentCount} 个分段`);
    } catch (ex) {
      setError(isAbortError(ex) ? '已取消识别。' : errorText(ex));
      setInput(text);
    } finally {
      setSending(false);
      setStreaming('');
      setTools([]);
      controllerRef.current = null;
    }
  }

  function toggleOperable(next: boolean): void {
    const nextCfg = { ...cfg, operable: next };
    setConfig(nextCfg);
    const db = useApp.getState().db;
    if (db == null) return;
    void (async (): Promise<void> => {
      await saveAiConfig(db, nextCfg);
      toast('success', next ? '已打开「可操作」：写数据/操作前仍会逐次确认。' : '已切换为只读：只能读数据与回答。');
    })();
  }

  function newSession(): void {
    if (sending) return;
    void (async (): Promise<void> => {
      await evolve.reset();
      setMessages([]);
      setStreaming('');
      setTools([]);
      setError(null);
    })();
  }

  if (!open) return null;

  return (
    <aside
      className="w-[380px] shrink-0 border-l border-line bg-surface flex flex-col min-h-0"
      aria-label="AI 助手"
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
        if (files.length === 0) return;
        e.preventDefault();
        void addFileObjects(files);
      }}
    >
      <div className="shrink-0 flex items-center gap-2 px-3 h-10 border-b border-line">
        <span className="text-sm font-semibold text-slate-700">AI 助手</span>
        {external && (
          <span className="text-[0.6875rem] text-amber-700" title="端点不在本机：对话内容与工程数据会发送到该服务">
            外部端点·数据外发
          </span>
        )}
        <Button
          className="ml-auto h-6 px-2 text-xs"
          onClick={() => useApp.getState().setTab('settings')}
          title="去设置里改 AI 端点 / 模型 / Key"
        >
          设置
        </Button>
        <Button className="h-6 px-2 text-xs" onClick={() => setOpen(false)} title="收起（Ctrl+Shift+I）">
          收起
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3">
        {!ready ? (
          <div className="rc-notice rc-notice-info text-xs leading-6">
            <div className="font-medium mb-1">{configured ? 'AI 端点还差一点配置' : '还没有配置 AI 端点'}</div>
            <div>
              到「设置 → AI 助手」填接口地址、模型名；云端端点还要填 API Key。本机 Ollama 等 OpenAI 兼容服务可填
              http://127.0.0.1:11434/v1（本地端点不外发数据）。
            </div>
            <Button className="mt-2" onClick={() => useApp.getState().setTab('settings')}>
              去设置
            </Button>
          </div>
        ) : (
          <>
            {messages.map((m, i) => {
              const text = contentText(m.content);
              if (m.role === 'user') {
                return (
                  <div key={i} className="flex justify-end">
                    <div className="max-w-[85%] rounded-lg bg-primary-500 px-2.5 py-1.5 text-[0.8125rem] leading-5 text-white whitespace-pre-wrap break-words">
                      {text}
                    </div>
                  </div>
                );
              }
              if (m.role !== 'assistant' || text === '') return null;
              return (
                <div key={i} className="flex justify-start">
                  <div className="max-w-[90%] rounded-lg bg-slate-100 px-2.5 py-1.5 text-[0.8125rem] leading-5 text-slate-700 whitespace-pre-wrap break-words">
                    {text}
                  </div>
                </div>
              );
            })}
            {streaming !== '' && (
              <div className="flex justify-start">
                <div className="max-w-[90%] rounded-lg bg-slate-100 px-2.5 py-1.5 text-[0.8125rem] leading-5 text-slate-700 whitespace-pre-wrap break-words">
                  {streaming}
                </div>
              </div>
            )}
            {tools.map((t) => (
              <div key={t.key} className="rounded border border-line bg-slate-50 px-2 py-1 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-slate-700">{t.title}</span>
                  <span className={t.phase === 'denied' || t.phase === 'error' ? 'text-amber-700' : 'text-slate-400'}>
                    {phaseLabel(t.phase)}
                  </span>
                </div>
                {t.argsPreview != null && (
                  <div className="truncate text-slate-400" title={t.argsPreview}>
                    {t.argsPreview}
                  </div>
                )}
                {t.summary != null && t.summary !== '' && <div className="break-all text-slate-500">{t.summary}</div>}
              </div>
            ))}
            {error != null && <div className="rc-notice rc-notice-warn text-xs leading-5">{error}</div>}
            {visionNote != null && (
              <div className="rounded border border-line bg-slate-50 px-2 py-1.5 text-[0.6875rem] leading-5 text-slate-600 whitespace-pre-line">
                {visionNote}
              </div>
            )}
          </>
        )}
      </div>

      <div className="shrink-0 border-t border-line p-2 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <label className="flex items-center gap-1.5 text-slate-600">
            <input type="checkbox" checked={cfg.operable} onChange={(e) => toggleOperable(e.target.checked)} />
            可操作（关 = 只读）
            <span
              className="text-[0.6875rem] text-slate-400"
              title="打开后 AI 还能改自进化源码并应用（门禁 + 确认 + 可回滚）"
            >
              含自进化
            </span>
          </label>
          <button
            type="button"
            className="text-slate-500 hover:underline"
            onClick={newSession}
            title="清空对话历史（下一轮从空白开始）"
          >
            新会话
          </button>
        </div>
        <textarea
          className="w-full rounded border border-line bg-white p-1.5 text-[0.8125rem] resize-none"
          rows={3}
          placeholder="问 AI：当前项目有哪些孔 / 读一下 1 号分段…（Enter 发送，Shift+Enter 换行）"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
            if (files.length === 0) return;
            e.preventDefault();
            void addFileObjects(files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {images.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {images.map((img) => (
              <div key={img.id} className="relative">
                <img
                  src={img.dataUrl}
                  alt={img.name}
                  title={`${img.name} · ${formatKb(img.sizeBytes)}`}
                  className="h-12 w-12 rounded border border-line object-cover"
                />
                <button
                  type="button"
                  className="absolute -right-1.5 -top-1.5 h-4 w-4 rounded-full bg-slate-600 text-[0.625rem] leading-4 text-white"
                  title="移除这张图片"
                  aria-label={`移除图片 ${img.name}`}
                  onClick={() => setImages((list) => list.filter((x) => x.id !== img.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button
            disabled={sending || !ready}
            title="选择现场照片/手写记录图片（也可以粘贴或拖入图片）"
            onClick={() => void pickImages()}
          >
            图片…
          </Button>
          <span className="text-[0.6875rem] text-slate-400">
            {external ? '数据会发到外部端点' : configured ? '本地端点' : ''}
          </span>
          {sending ? (
            <Button className="ml-auto" onClick={stop}>
              停止
            </Button>
          ) : (
            <Button
              className="ml-auto"
              variant="primary"
              disabled={!ready || (input.trim() === '' && images.length === 0)}
              onClick={() => void send()}
            >
              发送
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
