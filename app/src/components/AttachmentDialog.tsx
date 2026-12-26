/**
 * 钻孔附件对话框：岩心照片等文件 base64 内嵌入库（rockcore.db），
 * 列表 / 添加（支持多选，带进度条，每批 ≤5 个文件分批提交）/ 另存 / 删除；
 * 图片双击或右键可放大预览（点击任意处或 Esc 关闭）。
 * 附件只做留档查看，不与数据行绑定。
 *
 * 对话框家族四员（PLAN-my4zpslg 整理核对：四者全部走 ui.tsx 的 AppDialog 基座，
 * 标题/页脚按钮/Esc 关闭口径已一致，故不做文件合并——行为回归代价大于整理收益）：
 * ①本文件=单孔附件（挑着传，入口在侧栏孔右键与孔页按钮）；
 * ②BatchAttachDialog=项目级批量挂附件（一摞交进来，按文件名自动配孔）；
 * ③BatchImportDialog=批量导入台账（多文件逐孔预览）；④EntityDialogs=项目/钻孔实体编辑。
 */

import { useCallback, useEffect, useState } from 'react';
import { AppDialog, askConfirm, Button, EmptyState, showContextMenu } from './ui';
import {
  addAttachments,
  deleteAttachment,
  getAttachment,
  listAttachments,
  type AttachmentRow,
  type BoreholeRow,
} from '../db/repos';
import { useApp } from '../store/app';
import { pickAttachmentFiles, saveFileAs } from '../lib/dialogs';
import { readFileBytes, writeFileBytes } from '../lib/tauri';
import { compressSettings } from '../lib/backup';
import { compressDecision } from '../lib/backup';
import { compressImageToJpeg } from '../lib/imageCompress';
import {
  ATTACH_EXT_MIME as EXT_MIME,
  ATTACH_WRITE_BATCH as WRITE_BATCH,
  attachmentExt,
  bytesToB64,
  maxAttachmentBytes,
} from '../lib/attachments';

// 单文件上限、写入分片粒度、类型白名单一律取自 lib/attachments：
// 上限是设置项 attachment.maxMb（出厂默认 30MB），不在此处写死。

/** 让出主线程，让 React 有机会重绘进度条，消除多选导入时的 UI 卡顿 */
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const isImage = (mime: string): boolean => mime.startsWith('image/');

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function fmtSize(n: number): string {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}

interface Preview {
  name: string;
  mime: string;
  dataUrl: string;
}

/** 多选导入进度：total/done 按当前阶段（reading=选中的文件数，writing=可写入的条目数）计数 */
interface ImportProgress {
  total: number;
  done: number;
  currentName: string;
  phase: 'reading' | 'writing';
}

export function AttachmentDialog({
  open,
  borehole,
  onClose,
}: {
  open: boolean;
  borehole: BoreholeRow | null;
  onClose: () => void;
}) {
  const db = useApp((s) => s.db);
  const toast = useApp((s) => s.toast);
  const [items, setItems] = useState<AttachmentRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  /** 多选导入进度；null = 当前没有导入在进行 */
  const [progress, setProgress] = useState<ImportProgress | null>(null);

  const reload = useCallback(async () => {
    if (db == null || borehole == null) return;
    setLoading(true);
    try {
      setItems(await listAttachments(db, borehole.id));
    } finally {
      setLoading(false);
    }
  }, [db, borehole]);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  // Esc 关闭预览（预览打开时 Esc 先关预览，再按才关对话框）
  useEffect(() => {
    if (preview == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPreview(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [preview]);

  async function addMany(): Promise<void> {
    if (db == null || borehole == null || progress != null) return;
    const paths = await pickAttachmentFiles();
    if (paths == null || paths.length === 0) return;
    const maxBytes = await maxAttachmentBytes(db);
    // 压缩阈值也是设置项（最长边 / 质量 / 多小不压），在 设置 → 数据备份与体积 改
    const cmp = await compressSettings(db);
    const maxMbText = (maxBytes / 1048576).toFixed(0);

    // 阶段一：逐文件读取 + base64，每处理完一个就让出主线程，UI 可刷新进度条
    const items: { fileName: string; mime: string; sizeBytes: number; dataB64: string }[] = [];
    const skipped: string[] = [];
    setProgress({ total: paths.length, done: 0, currentName: '', phase: 'reading' });
    const compressedNotes: string[] = [];
    const failedToCompress: string[] = [];
    try {
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        const fileName = path.replace(/^.*[\\/]/, '');
        setProgress({ total: paths.length, done: i, currentName: fileName, phase: 'reading' });
        try {
          const buf = await readFileBytes(path);
          if (buf.byteLength === 0) {
            skipped.push(`${fileName}（空文件）`);
          } else {
            let bytes = new Uint8Array(buf);
            let mime = EXT_MIME[attachmentExt(fileName)] ?? 'application/octet-stream';
            // 先按设置判断压不压（判断口径在 lib/backup.ts，有 20 多条用例盯着）
            const decision = compressDecision(mime, bytes.byteLength, cmp.maxEdge, cmp.minKb);
            if (decision.doCompress) {
              const out = await compressImageToJpeg(bytes, cmp.maxEdge, cmp.quality);
              if (out != null) {
                compressedNotes.push(`${fileName} ${fmtSize(bytes.byteLength)}→${fmtSize(out.data.byteLength)}`);
                bytes = out.data;
                mime = out.mime;
              } else {
                // 压不动、或本来就不大、或解码失败：一律保留原图，绝不静默降级
                failedToCompress.push(fileName);
              }
            }
            // 体积闸门放在压缩之后：否则一张 40MB 的照片明明能压进限额却先被拦掉
            if (bytes.byteLength > maxBytes) {
              skipped.push(`${fileName}（${fmtSize(bytes.byteLength)} 超${maxMbText}MB）`);
            } else {
              items.push({ fileName, mime, sizeBytes: bytes.byteLength, dataB64: bytesToB64(bytes) });
            }
          }
        } catch {
          skipped.push(`${fileName}（读取失败）`);
        }
        await yieldToUi();
      }

      // 阶段二：分批写库（每批 ≤5 个文件、各自一个事务），批间让出主线程；
      // 某批失败则记下该批文件名继续写后面的批，最后统一汇总
      let written = 0;
      const failed: string[] = [];
      for (let start = 0; start < items.length; start += WRITE_BATCH) {
        const batch = items.slice(start, start + WRITE_BATCH);
        setProgress({ total: items.length, done: written, currentName: '', phase: 'writing' });
        try {
          await addAttachments(db, borehole.id, batch);
          written += batch.length;
        } catch {
          failed.push(...batch.map((b) => b.fileName));
        }
        await yieldToUi();
      }

      // 汇总提示（toast 自动消失，即「短暂显示」）：成功 / 跳过 / 写入失败
      if (written > 0) toast('success', `已添加 ${written} 个附件`);
      if (compressedNotes.length > 0) {
        toast(
          'info',
          `已按设置压缩 ${compressedNotes.length} 张图片：${compressedNotes.slice(0, 3).join('、')}${compressedNotes.length > 3 ? ` 等 ${compressedNotes.length} 张` : ''}`,
        );
      }
      if (failedToCompress.length > 0) {
        toast('info', `${failedToCompress.length} 张图片未压缩原样保存（本来就不大或解码失败），不影响查看。`);
      }
      if (skipped.length > 0) toast('warn', `已跳过 ${skipped.length} 个：${skipped.join('、')}`);
      if (failed.length > 0) toast('error', `写入失败 ${failed.length} 个：${failed.join('、')}`);

      // 短暂显示 100%「导入完成」再恢复按钮，然后刷新列表
      setProgress({ total: items.length, done: items.length, currentName: '', phase: 'writing' });
      await new Promise((r) => setTimeout(r, 900));
      if (written > 0) await reload();
    } finally {
      setProgress(null);
    }
  }

  async function openPreview(a: AttachmentRow): Promise<void> {
    if (db == null) return;
    if (!isImage(a.mime)) {
      toast('info', '仅支持图片预览；PDF 可右键「另存…」导出后查看');
      return;
    }
    const full = await getAttachment(db, a.id);
    if (full == null) {
      void reload();
      return;
    }
    setPreview({ name: a.file_name, mime: a.mime, dataUrl: `data:${a.mime};base64,${full.data_b64}` });
  }

  async function saveOne(a: AttachmentRow): Promise<void> {
    if (db == null) return;
    const ext = attachmentExt(a.file_name);
    const path = await saveFileAs(a.file_name, [ext]);
    if (path == null) return;
    const full = await getAttachment(db, a.id);
    if (full == null) {
      toast('error', '附件已不存在，请刷新');
      return;
    }
    await writeFileBytes(path, b64ToBytes(full.data_b64));
    toast('success', `已导出到 ${path}`);
  }

  function removeOne(a: AttachmentRow): void {
    if (db == null) return;
    // 软件内对话框（用户硬规则：删除类不可逆操作不用系统原生弹窗）
    askConfirm({
      title: '删除附件',
      detail: `附件「${a.file_name}」将从数据库里删除。它是随库保存的副本，删掉后需要重新挂一次才能看。`,
      confirmText: '删除附件',
      onConfirm: () =>
        void (async () => {
          await deleteAttachment(db!, a.id);
          toast('success', '附件已删除');
          await reload();
        })(),
    });
  }

  const rowMenu = (e: React.MouseEvent, a: AttachmentRow) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      ...(isImage(a.mime)
        ? [
            {
              label: '预览',
              action: () => {
                void openPreview(a);
              },
            },
          ]
        : []),
      {
        label: '另存为…',
        action: () => {
          void saveOne(a);
        },
      },
      { sep: true },
      { label: '删除', danger: true, action: () => removeOne(a) },
    ]);
  };

  // 进度条百分比与文案（reading 显示当前文件名，writing 显示写库计数）
  const pct =
    progress == null || progress.total === 0 ? 100 : Math.min(100, Math.round((progress.done / progress.total) * 100));
  const progressLabel =
    progress == null
      ? ''
      : progress.phase === 'reading'
        ? `正在导入 ${progress.done}/${progress.total}：${progress.currentName}`
        : progress.done >= progress.total
          ? '导入完成'
          : `正在写入数据库 ${progress.done}/${progress.total}`;

  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o && preview == null) onClose();
      }}
      title={`钻孔 ${borehole?.number ?? ''} 的附件（岩心照片等）`}
      footer={
        <>
          <span className="mr-auto text-xs text-slate-400">
            附件保存在本机数据库内，仅用于留档查看；删除钻孔会一并删除。
          </span>
          <Button variant="primary" disabled={progress != null} onClick={() => void addMany()}>
            {progress == null ? '添加附件…' : '正在导入…'}
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </>
      }
    >
      {/* 多选导入进度条：导入期间实时显示 已处理/总数 + 当前文件名 */}
      {progress != null && (
        <div className="mb-2">
          <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200">
            <div className="h-full rounded bg-primary-500 transition-all duration-150" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1 truncate text-xs text-slate-500" title={progressLabel}>
            {progressLabel}
          </div>
        </div>
      )}
      <div className="min-h-40 max-h-80 overflow-auto -mx-1">
        {items.length === 0 ? (
          <EmptyState
            title="还没有附件"
            hint="点右下方「添加附件」选择岩心照片，可按住 Ctrl/Shift 多选（jpg/png/gif/webp/bmp/pdf，单个≤30MB）"
          />
        ) : (
          <table className="w-full text-[0.8125rem]">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-line">
                <th className="py-1.5 pr-2 font-medium">文件名</th>
                <th className="py-1.5 pr-2 font-medium w-20">大小</th>
                <th className="py-1.5 pr-2 font-medium w-36">添加时间</th>
                <th className="py-1.5 w-24 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr
                  key={a.id}
                  className="border-b border-line/60 hover:bg-slate-50 cursor-default"
                  onContextMenu={(e) => rowMenu(e, a)}
                  onDoubleClick={() => {
                    void openPreview(a);
                  }}
                  title="双击预览；右键更多操作"
                >
                  <td className="py-1.5 pr-2 text-slate-700 truncate max-w-64">{a.file_name}</td>
                  <td className="py-1.5 pr-2 text-slate-500">{fmtSize(a.size_bytes)}</td>
                  <td className="py-1.5 pr-2 text-slate-500">{a.created_at}</td>
                  <td className="py-1.5 text-right whitespace-nowrap">
                    {isImage(a.mime) && (
                      <button
                        type="button"
                        className="text-primary-600 hover:underline text-xs mr-2"
                        onClick={() => {
                          void openPreview(a);
                        }}
                      >
                        预览
                      </button>
                    )}
                    <button type="button" className="text-red-500 hover:underline text-xs" onClick={() => removeOne(a)}>
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {loading && <div className="text-xs text-slate-400 py-2">加载中…</div>}
      </div>

      {preview != null && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 flex flex-col items-center justify-center cursor-zoom-out"
          onClick={() => setPreview(null)}
        >
          <img src={preview.dataUrl} alt={preview.name} className="max-h-[85vh] max-w-[90vw] rounded shadow-2xl" />
          <div className="mt-3 text-white/85 text-sm">{preview.name}（点击任意处或 Esc 关闭）</div>
        </div>
      )}
    </AppDialog>
  );
}
