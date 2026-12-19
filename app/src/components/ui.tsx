/**
 * 轻量 UI 套件：按钮/输入/下拉/对话框/右键菜单/标签页/提示条。
 * 统一浅色工程风；所有可交互元素都有 title 提示（悬停即说明）。
 */

import * as Dialog from '@radix-ui/react-dialog';
import clsx from 'clsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../store/app';

// ---------------------------------------------------------------------------
// 按钮
// ---------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'default' | 'ghost' | 'danger';

const buttonBase =
  'inline-flex items-center gap-1.5 rounded px-2.5 h-7 text-[0.8125rem] leading-none ' +
  'disabled:opacity-45 disabled:pointer-events-none transition-colors whitespace-nowrap';

const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-primary-500 text-white hover:bg-primary-600 active:bg-primary-700',
  default: 'bg-surface border border-line text-slate-700 hover:bg-primary-50 hover:border-primary-300',
  ghost: 'text-slate-600 hover:bg-primary-50 hover:text-primary-600',
  danger: 'bg-red-600 text-white hover:bg-red-700',
};

export function Button({
  variant = 'default',
  className,
  pending = false,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  /** 任务进行中：禁用并显示进度，防止连点重复触发 */ pending?: boolean;
}) {
  return (
    <button
      type="button"
      className={clsx(buttonBase, buttonVariants[variant], className, pending && 'opacity-70')}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      {pending && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current align-middle" />}
      {props.children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 输入
// ---------------------------------------------------------------------------

export function TextInput({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      type="text"
      className={clsx(
        'h-7 rounded border border-line bg-surface px-2 text-[0.8125rem] outline-none',
        'focus:border-primary-400 placeholder:text-slate-400',
        className,
      )}
      {...props}
    />
  );
}

export function Select<T extends string | number>({
  className,
  options,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { options: { value: T; label: string }[] }) {
  return (
    <select
      className={clsx(
        'h-7 rounded border border-line bg-surface px-1.5 text-[0.8125rem] outline-none',
        'focus:border-primary-400',
        className,
      )}
      {...props}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1" title={hint}>
      <span className="text-xs text-slate-500">{label}</span>
      {children}
    </label>
  );
}

// ---------------------------------------------------------------------------
// 对话框
// ---------------------------------------------------------------------------

import { Icon, type IconName } from './icons';
import { STATUS_TONE_LABEL, statusToneVar, type StatusTone } from '../lib/theme';

export function AppDialog({
  open,
  onOpenChange,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-slate-900/35 data-[state=open]:animate-in" />
        <Dialog.Content
          className={clsx(
            'fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-lg bg-surface shadow-2xl',
            'border border-line flex flex-col max-h-[86vh]',
            wide ? 'w-[min(1080px,94vw)]' : 'w-[min(520px,94vw)]',
          )}
        >
          <Dialog.Title className="px-4 h-11 flex items-center border-b border-line text-[0.9375rem] font-semibold text-slate-800 shrink-0">
            {title}
          </Dialog.Title>
          <div className="p-4 overflow-y-auto min-h-0">{children}</div>
          {footer != null && (
            <div className="px-4 h-12 flex items-center justify-end gap-2 border-t border-line shrink-0">{footer}</div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ---------------------------------------------------------------------------
// 右键菜单（全局单例：任何视图 showContextMenu(x, y, items)）
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 确认对话框（全局单例：任何视图 askConfirm({...})）
// 用户定的硬规则：删除一类不可逆操作一律走软件内对话框，不用系统原生弹窗。
// 与右键菜单同一套写法（模块级 setter + Host 组件），所以任何地方都能一行调用。
// ---------------------------------------------------------------------------

export interface ConfirmRequest {
  /** 标题，例如「删除钻孔 ZK3」 */
  title: string;
  /** 说明与后果：把会连带删掉什么写清楚 */
  detail?: string;
  /** 主按钮文字（默认「删除」） */
  confirmText?: string;
  cancelText?: string;
  /** 危险操作（默认 true）：主按钮红色并提示不可撤销 */
  danger?: boolean;
  onConfirm: () => void;
  /**
   * 用户取消 / 按 Esc / 点遮罩关闭时通知（可选）。
   * 有了它，await 式调用才能区分「确认」与「没确认」，流程不必回调嵌套。
   */
  onCancel?: () => void;
}

let confirmSetter: ((r: ConfirmRequest | null) => void) | null = null;

/**
 * 弹出软件内确认框。返回 false 表示确认框没能弹出（Host 未挂载），
 * 调用方据此**不要**继续执行破坏性动作——宁可什么都不做，也不绕过确认。
 */
export function askConfirm(req: ConfirmRequest): boolean {
  if (confirmSetter == null) return false;
  confirmSetter(req);
  return true;
}

/**
 * 确认框的 await 写法：备份、恢复这类「校验 → 确认 → 动手 → 再确认」的连串流程，
 * 用回调嵌套会读不动；用 Promise 一眼看得出卡在哪一步没确认。
 * 确认框弹不出来（Host 未挂载）时直接 false——与 askConfirm 同一口径：没拿到确认就不做事。
 */
export function askConfirmAsync(req: Omit<ConfirmRequest, 'onConfirm' | 'onCancel'>): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const shown = askConfirm({
      ...req,
      onConfirm: () => done(true),
      onCancel: () => done(false),
    });
    if (!shown) done(false);
  });
}

/** 挂在应用外壳里一次即可（与 ContextMenuHost 并列） */
export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  useEffect(() => {
    confirmSetter = setReq;
    return () => {
      confirmSetter = null;
    };
  }, []);
  /** 关掉对话框；confirmed=false 时补发 onCancel，await 式调用才不会永远挂着 */
  const close = (confirmed: boolean) => {
    const r = req;
    setReq(null);
    if (!confirmed) r?.onCancel?.();
  };
  const danger = req?.danger ?? true;
  return (
    <AppDialog
      open={req != null}
      onOpenChange={(o) => {
        if (!o) close(false);
      }}
      title={req?.title ?? ''}
      footer={
        <>
          <Button onClick={() => close(false)}>{req?.cancelText ?? '取消'}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              const r = req;
              close(true);
              r?.onConfirm();
            }}
          >
            {req?.confirmText ?? '删除'}
          </Button>
        </>
      }
    >
      <div className="text-[0.8125rem] leading-6 text-slate-700 whitespace-pre-line">{req?.detail ?? ''}</div>
      {danger && <div className="mt-2 text-xs text-state-block">此操作不可撤销。</div>}
    </AppDialog>
  );
}

export interface MenuItem {
  label?: string;
  action?: () => void;
  sep?: boolean;
  disabled?: boolean;
  danger?: boolean;
  hint?: string;
}

type MenuState = { x: number; y: number; items: MenuItem[] } | null;
let menuSetter: ((s: MenuState) => void) | null = null;

export function showContextMenu(x: number, y: number, items: MenuItem[]): void {
  menuSetter?.({ x, y, items });
}

export function ContextMenuHost() {
  const [state, setState] = useState<MenuState>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menuSetter = setState;
    return () => {
      menuSetter = null;
    };
  }, []);
  useEffect(() => {
    if (state == null) return;
    const close = () => setState(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', (e) => {
      if (ref.current != null && !ref.current.contains(e.target as Node)) close();
    });
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [state]);
  if (state == null) return null;
  // 防溢出：贴近视口边缘时回拉
  const width = 200;
  const estH = state.items.length * 28 + 8;
  const x = Math.min(state.x, window.innerWidth - width - 4);
  const y = Math.min(state.y, window.innerHeight - estH - 4);
  return createPortal(
    <div
      ref={ref}
      style={{ left: x, top: y, width }}
      className="fixed z-[999] rounded-md border border-line bg-surface py-1 shadow-xl"
    >
      {state.items.map((item, i) =>
        item.sep ? (
          <div key={i} className="my-1 border-t border-line" />
        ) : (
          <button
            key={i}
            type="button"
            disabled={item.disabled}
            title={item.hint}
            className={clsx(
              'block w-full px-3 h-7 text-left text-[0.8125rem] leading-7 disabled:opacity-40',
              item.danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-primary-50',
            )}
            onClick={() => {
              setState(null);
              item.action?.();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// 标签页
// ---------------------------------------------------------------------------

export function Tabs<T extends string>({
  items,
  active,
  onChange,
}: {
  items: { key: T; label: string; disabled?: boolean; icon?: IconName; tone?: StatusTone; hint?: string }[];
  active: T;
  onChange: (k: T) => void;
}) {
  return (
    <div role="tablist" className="flex items-end gap-0.5 px-2 pt-1.5 bg-surface-alt border-b border-line shrink-0">
      {items.map((it) => {
        const on = active === it.key;
        return (
          <button
            key={it.key}
            role="tab"
            aria-selected={on}
            type="button"
            disabled={it.disabled}
            title={it.hint}
            onClick={() => onChange(it.key)}
            className={clsx(
              'px-3 h-8 rounded-t text-[0.8125rem] border border-b-0 inline-flex items-center gap-1.5 transition-colors disabled:opacity-40',
              on
                ? 'bg-surface border-line text-primary-600 font-medium -mb-px z-10'
                : 'bg-transparent border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-200/50',
            )}
          >
            {/* 图标用 em 尺寸：字号档位调大时图标跟着长，不会出现字大图小 */}
            {it.icon != null && <Icon name={it.icon} className="text-[1.1em] opacity-90" />}
            {it.label}
            {/* 状态点只报"这个页有要你处理的事"，正常态不打点，避免六个点一排谁都不看 */}
            {it.tone != null && it.tone !== 'ok' && (
              <span
                className="rc-dot"
                style={{ backgroundColor: statusToneVar(it.tone) }}
                title={STATUS_TONE_LABEL[it.tone]}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 徽标 / 空态 / 加载
// ---------------------------------------------------------------------------

export function Badge({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span
      className="inline-flex items-center rounded px-1.5 h-[1.35rem] text-[0.6875rem] font-medium text-white"
      style={{ backgroundColor: color }}
    >
      {children}
    </span>
  );
}

const FLAG_CLASS: Record<StatusTone, string> = {
  idle: 'rc-flag-idle',
  info: 'rc-flag-info',
  ok: 'rc-flag-ok',
  warn: 'rc-flag-warn',
  block: 'rc-flag-block',
};

/**
 * 状态徽标（计划 12·S2/S4）：导入预览、批量列表、分段行里的"阻断/警告/已挂/跳过"
 * 一律用它，别再各处手写 bg-red-50 text-red-700——那正是"红黄提示刺眼"的来源。
 */
export function Flag({ tone, children, title }: { tone: StatusTone; children: ReactNode; title?: string }) {
  return (
    <span className={clsx('rc-flag', FLAG_CLASS[tone])} title={title ?? STATUS_TONE_LABEL[tone]}>
      {children}
    </span>
  );
}

/** 页面内提示条：一条顶三段红字。tone 只取 warn/block/info 三种常用语义 */
export function Banner({ tone, title, children }: { tone: StatusTone; title: string; children?: ReactNode }) {
  return (
    <div className={clsx('rc-flag w-full items-start py-1.5 px-2', FLAG_CLASS[tone])} style={{ whiteSpace: 'normal' }}>
      <Icon
        name={tone === 'block' ? 'block' : tone === 'warn' ? 'warn' : tone === 'ok' ? 'ok' : 'idle'}
        className="mt-[.15em] shrink-0"
      />
      <span className="min-w-0">
        <span className="font-medium">{title}</span>
        {children != null && <span className="ml-1 opacity-90">{children}</span>}
      </span>
    </div>
  );
}

export function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-2 text-center p-8">
      <div className="size-12 rounded-full bg-primary-100 flex items-center justify-center text-primary-500 text-[1.5rem]">
        <Icon name="import" />
      </div>
      <div className="text-slate-600 font-medium">{title}</div>
      {hint != null && <div className="text-xs text-slate-400 max-w-md leading-5">{hint}</div>}
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 提示条（Toast）
// ---------------------------------------------------------------------------

const toastStyles: Record<string, string> = {
  info: 'border-primary-200 bg-primary-50 text-primary-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warn: 'border-amber-300 bg-amber-50 text-amber-800',
  error: 'border-red-300 bg-red-50 text-red-700',
};

export function ToastHost() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return createPortal(
    <div className="fixed bottom-4 right-4 z-[998] flex flex-col gap-2 w-[420px]">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={clsx(
            'rounded-md border px-3 py-2 text-[0.8125rem] shadow-lg cursor-pointer leading-5',
            toastStyles[t.kind],
          )}
          onClick={() => dismiss(t.id)}
          title="点击关闭"
        >
          {t.text}
        </div>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// 开发模式渲染计数器（计划 11·S2）
// ---------------------------------------------------------------------------
// 用途：让「改一格只重渲染那一行」这类优化变成**可读数**，而不是嘴上说说。
// 行组件在真正重渲染时 +1，分段页工具条实时显示并可清零。
// 生产构建里 DEV 为 false：计数不累加、不建订阅、DevRenderCounter 返回 null，
// 正式版没有任何额外开销（vite 会把 import.meta.env.DEV 常量折叠掉）。
const DEV = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;

const renderStats = DEV ? { count: 0, listeners: new Set<() => void>() } : null;

/** 行组件在「重渲染」时调用（首帧不计）；生产构建里是空操作。 */
export function bumpRenderCounter(): void {
  if (renderStats == null) return;
  renderStats.count += 1;
  for (const l of renderStats.listeners) l();
}

/** 清零：手测时先清零，再改一格下拉，看读数是否只 +1。 */
export function resetRenderCounter(): void {
  if (renderStats != null) renderStats.count = 0;
}

/** 工具条上的实时读数（只在开发模式出现）。 */
export function DevRenderCounter() {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (renderStats == null) return;
    const l = (): void => setN(renderStats.count);
    renderStats.listeners.add(l);
    l();
    return () => {
      renderStats.listeners.delete(l);
    };
  }, []);
  if (!DEV) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-[0.6875rem] text-slate-500"
      title="开发模式专用：本次会话中分段行实际重渲染的次数。先点清零，再改一格下拉，读数应只 +1；若整表重画会一次 +数百。"
    >
      行重渲染 {n}
      <button
        className="underline"
        onClick={() => {
          resetRenderCounter();
          setN(0);
        }}
      >
        清零
      </button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// 进度反馈（计划 11·S6）
// ---------------------------------------------------------------------------
// 规则：凡是耗时操作（导入、重算、批量导入、出图导出、切孔、三维重建）都要有
// 看得见的推进——进度条 + 阶段文字，而不是状态栏一行小字。组件保持轻量、无新依赖。

/**
 * 进度条。percent 传 null 或省略表示进度未知（画不确定长度的流动条）。
 * 高度固定 4px、浅灰底 + 主色填充，跟整体浅灰工程风一致；缩放 125%/150% 下按比例不变形。
 */
export function ProgressBar({
  percent,
  className,
  title,
}: {
  percent?: number | null;
  className?: string;
  title?: string;
}) {
  const known = percent != null && Number.isFinite(percent);
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? Math.round(percent as number) : undefined}
      title={title}
      className={clsx(
        'relative inline-block h-1 w-28 overflow-hidden rounded-full bg-slate-200 align-middle',
        className,
      )}
    >
      {known ? (
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-primary-500 transition-[width] duration-150"
          style={{ width: `${Math.max(0, Math.min(100, percent as number))}%` }}
        />
      ) : (
        <span className="absolute inset-y-0 left-0 w-1/3 rounded-full bg-primary-400 animate-pulse" />
      )}
    </span>
  );
}

/** 骨架行：长任务期间的占位，避免整页空白一闪（用户明确要求不许只留一行小字） */
export function SkeletonRows({ rows = 8, className }: { rows?: number; className?: string }) {
  return (
    <div className={clsx('space-y-1.5 p-3', className)} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-5 rounded bg-slate-100 animate-pulse" style={{ width: `${72 + (i % 4) * 7}%` }} />
      ))}
    </div>
  );
}
