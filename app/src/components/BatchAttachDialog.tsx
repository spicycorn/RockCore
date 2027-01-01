/**
 * 项目级批量挂附件（计划 3·S6）：一次选一批岩心照片，按文件名自动配到各钻孔，
 * 配不上的列成清单由人选孔或跳过；也可以由人**明确指定一个默认孔**兜住这批未匹配的（报告 F-02）。
 * 软件自己始终不猜孔：默认没设就是不挂。
 * 入口在侧栏项目节点右键（AttachmentDialog 是孔级对话框，跨孔必须另开入口）。
 * 计划 13·S4：可以真的把**整个文件夹**交进来了——拖到窗口上（桌面壳的拖拽事件由 Rust 给出路径），
 * 或点「选择文件夹…」；文件夹内容由 Rust 的只读列目录命令枚举，递归深度与扫描条数都在工具条上可调。
 */

import { useEffect, useRef, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { AppDialog, Button, EmptyState, Select } from './ui';
import { pickAttachmentFiles, pickFolder } from '../lib/dialogs';
import { addAttachments, setSetting, type BoreholeRow } from '../db';
import { SKIP_HOLE, matchHoleByFileName, resolveAttachHole } from '../engine/attachmentMatch';
import {
  ATTACH_SCAN_DEPTH_KEY,
  ATTACH_SCAN_FILES_KEY,
  ATTACH_WRITE_BATCH,
  ATTACH_TYPE_LABEL,
  filterAttachablePaths,
  maxAttachmentBytes,
  parseScanDepth,
  parseScanFiles,
  readAttachment,
  scanLimitLabel,
  scanSettings,
  splitDropPaths,
  type AttachmentItem,
} from '../lib/attachments';
import { isTauri, listFilesInDir } from '../lib/tauri';
import { useApp } from '../store/app';

interface AttachRow {
  path: string;
  fileName: string;
  /** 按文件名自动配到的孔号；null = 没配上 */
  auto: string | null;
  /** 人工指定的孔号（覆盖 auto）；空 = 按自动匹配，SKIP = 明确跳过 */
  manual: string;
  state: 'pending' | 'done' | 'failed' | 'skipped';
  message: string | null;
}

interface Progress {
  total: number;
  done: number;
  currentName: string;
  phase: 'reading' | 'writing';
}

export function BatchAttachDialog({
  open,
  boreholes,
  onClose,
}: {
  open: boolean;
  boreholes: BoreholeRow[];
  onClose: () => void;
}) {
  const db = useApp((s) => s.db);
  const toast = useApp((s) => s.toast);
  const refreshBoreholes = useApp((s) => s.refreshBoreholes);
  const currentHoleId = useApp((s) => s.boreholeId);
  const [rows, setRows] = useState<AttachRow[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [maxMb, setMaxMb] = useState(30);
  /** 文件夹扫描参数（设置项：attachment.scanDepth / attachment.scanFiles） */
  const [scan, setScan] = useState<{ depth: number; maxFiles: number }>({ depth: 3, maxFiles: 5000 });
  /** 一次扫描的结果说明（列了多少、忽略了多少、有没有被上限截断） */
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * 未匹配文件的默认孔（报告 F-02）：空＝不启用，逐个人工指定。
   * 软件自己不会因为"当前正好选中某孔"就替人挂上去，所以这里必须由人主动选。
   */
  const [defaultHole, setDefaultHole] = useState('');

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setProgress(null);
    setNotice(null);
    setDefaultHole('');
    void (async () => {
      setMaxMb(Math.round((await maxAttachmentBytes(db)) / 1048576));
      setScan(await scanSettings(db));
    })();
  }, [open, db]);

  const holeNumbers = boreholes.map((b) => b.number);
  const currentHole = boreholes.find((b) => b.id === currentHoleId) ?? null;
  /** 默认孔下拉：当前孔排在最前并标明，省得在几十个孔里找 */
  const defaultOptions = [
    { value: '', label: '（逐个人工指定）' },
    ...(currentHole != null ? [{ value: currentHole.number, label: `${currentHole.number}（当前孔）` }] : []),
    ...boreholes.filter((b) => b.id !== currentHoleId).map((b) => ({ value: b.number, label: b.number })),
  ];

  /**
   * 把选出来/拖进来的路径落成待挂行。
   * 文件夹交给 Rust 的只读列目录枚举（深度与条数按设置传入）；文件直接进表。
   * 只收图片/PDF 白名单，其余**报数不偷偷丢**；被扫描上限截断时明确提示列表可能不全。
   */
  async function addPaths(incoming: string[]): Promise<void> {
    if (incoming.length === 0) return;
    const { dirs, files } = splitDropPaths(incoming);
    const found: string[] = [...files];
    let scanned = 0;
    let truncated = false;
    let failedDir: string | null = null;
    for (const dir of dirs) {
      try {
        const listing = await listFilesInDir(dir, scan.depth, scan.maxFiles);
        found.push(...listing.files.map((f) => f.path));
        truncated = truncated || listing.truncated;
        scanned += 1;
      } catch (ex) {
        failedDir = `列目录失败：${dir}（${ex instanceof Error ? ex.message : String(ex)}）`;
      }
    }
    const { keep, skipped } = filterAttachablePaths(found);
    // 类型不收的文件单独算一下"名字其实能配上孔号"的有几个（报告 F-02：只报一个忽略总数容易误读）
    const matchedButUnsupported = skipped.filter(
      (s) => matchHoleByFileName(s.path.replace(/^.*[\\/]/, ''), holeNumbers) != null,
    ).length;
    setRows((prev) => {
      const seen = new Set(prev.map((r) => r.path));
      const added: AttachRow[] = [];
      for (const p of keep) {
        if (seen.has(p)) continue;
        seen.add(p);
        const fileName = p.replace(/^.*[\\/]/, '');
        added.push({
          path: p,
          fileName,
          auto: matchHoleByFileName(fileName, holeNumbers),
          manual: '',
          state: 'pending' as const,
          message: null,
        });
      }
      return [...prev, ...added];
    });
    const bits: string[] = [];
    if (scanned > 0)
      bits.push(`扫了 ${scanned} 个文件夹（${scan.depth === 0 ? '只看这一层' : `往里 ${scan.depth} 层`}）`);
    if (files.length > 0) bits.push(`直接选了 ${files.length} 个文件`);
    bits.push(`可挂 ${keep.length} 个`);
    if (skipped.length > 0)
      bits.push(
        `类型不收 ${skipped.length} 个（只收 ${ATTACH_TYPE_LABEL}）` +
          (matchedButUnsupported > 0 ? `，其中 ${matchedButUnsupported} 个文件名能配上孔号、只是格式不收` : ''),
      );
    if (truncated) bits.push(`已到扫描上限（${scanLimitLabel(scan.maxFiles)}），列表可能不全：把上限调大或分次挑`);
    if (failedDir != null) bits.push(failedDir);
    setNotice(bits.join(' · '));
  }
  // 拖拽事件只订阅一次，但 addPaths 要看到最新的孔表与扫描参数 → 走 ref 转发
  const addRef = useRef<(paths: string[]) => void>(() => {});
  addRef.current = (paths) => void addPaths(paths);

  useEffect(() => {
    if (!open || !isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type !== 'drop') return;
        addRef.current(event.payload.paths);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [open]);

  async function chooseFiles(): Promise<void> {
    const paths = await pickAttachmentFiles();
    if (paths != null) await addPaths(paths);
  }

  async function chooseFolder(): Promise<void> {
    const dir = await pickFolder();
    if (dir != null) await addPaths([dir]);
  }

  /** 这一行最终挂到哪个孔号；空串 = 跳过（选了跳过，或没配上也没人工指定） */
  function placeOf(r: AttachRow): { hole: string; via: 'manual' | 'auto' | 'default' | 'none' } {
    return resolveAttachHole(r.auto, r.manual, defaultHole);
  }
  /** 真·没着落的行：既没配上也没人工指定，且没设默认孔 */
  const unmatched = rows.filter((r) => r.state === 'pending' && placeOf(r).hole === '');
  const ready = rows.filter((r) => r.state === 'pending' && placeOf(r).hole !== '');

  function setManual(path: string, value: string): void {
    setRows((prev) =>
      prev.map((r) => (r.path === path ? { ...r, manual: value, state: 'pending' as const, message: null } : r)),
    );
  }
  function skipAllUnmatched(): void {
    setRows((prev) =>
      prev.map((r) =>
        r.state === 'pending' && placeOf(r).hole === ''
          ? { ...r, state: 'skipped' as const, message: '已跳过（没配上孔号，也没设默认孔）' }
          : r,
      ),
    );
  }

  async function run(): Promise<void> {
    if (db == null || progress != null) return;
    const maxBytes = maxMb * 1024 * 1024;
    const queue = rows.filter((r) => r.state === 'pending' && placeOf(r).hole !== '');
    setProgress({ total: queue.length, done: 0, currentName: '', phase: 'reading' });
    const byHole = new Map<string, { row: AttachRow; item: AttachmentItem }[]>();
    const failed: Array<{ path: string; reason: string }> = [];
    let done = 0;

    for (const row of queue) {
      setProgress({ total: queue.length, done, currentName: row.fileName, phase: 'reading' });
      const out = await readAttachment(row.path, maxBytes);
      if (!out.ok) {
        failed.push({ path: row.path, reason: out.reason });
      } else {
        const hole = placeOf(row).hole;
        const list = byHole.get(hole) ?? [];
        list.push({ row, item: out.item });
        byHole.set(hole, list);
      }
      done++;
      // 让进度条有机会重绘（读大文件是同步等待，不让界面看着像卡死）
      await new Promise((r) => setTimeout(r, 0));
    }

    const holeCount = byHole.size;
    setProgress({ total: holeCount, done: 0, currentName: '', phase: 'writing' });
    const written: Array<{ path: string; note: string }> = [];
    let holeIdx = 0;
    for (const [holeNumber, list] of byHole) {
      const hole = boreholes.find((b) => b.number === holeNumber);
      if (hole == null) {
        for (const e of list) failed.push({ path: e.row.path, reason: `项目里找不到钻孔 ${holeNumber}` });
        holeIdx++;
        continue;
      }
      setProgress({ total: holeCount, done: holeIdx, currentName: holeNumber, phase: 'writing' });
      for (let i = 0; i < list.length; i += ATTACH_WRITE_BATCH) {
        const chunk = list.slice(i, i + ATTACH_WRITE_BATCH);
        try {
          await addAttachments(
            db,
            hole.id,
            chunk.map((c) => c.item),
          );
          for (const c of chunk) written.push({ path: c.row.path, note: `已挂到 ${holeNumber}` });
        } catch (ex) {
          for (const c of chunk) {
            failed.push({ path: c.row.path, reason: `写入失败：${ex instanceof Error ? ex.message : String(ex)}` });
          }
        }
      }
      holeIdx++;
    }

    setRows((prev) =>
      prev.map((r) => {
        const f = failed.find((x) => x.path === r.path);
        if (f != null) return { ...r, state: 'failed' as const, message: f.reason };
        const w = written.find((x) => x.path === r.path);
        if (w != null) return { ...r, state: 'done' as const, message: w.note };
        if (r.state === 'pending' && placeOf(r).hole === '') {
          return { ...r, state: 'skipped' as const, message: '没配上孔号，已跳过' };
        }
        return r;
      }),
    );
    setProgress(null);
    await refreshBoreholes();
    const skipped = rows.length - written.length - failed.length;
    toast(
      failed.length === 0 ? 'success' : 'warn',
      `批量挂附件：成功 ${written.length} 个、失败 ${failed.length} 个、跳过 ${skipped} 个`,
    );
  }

  return (
    <AppDialog
      open={open}
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="批量挂附件（按文件名自动配孔）"
      footer={
        <>
          <span className="mr-auto text-xs text-slate-500">
            {progress != null
              ? `${progress.phase === 'writing' ? '正在写入钻孔' : '正在读取'} ${progress.done}/${progress.total}${progress.currentName ? `：${progress.currentName}` : ''}`
              : rows.length === 0
                ? `扫描 ${scanLimitLabel(scan.maxFiles)} · 递归 ${scan.depth} 层：还没有交进来的文件`
                : `共 ${rows.length} 个：将挂 ${ready.length} 个、没着落 ${unmatched.length} 个` +
                  (defaultHole !== '' ? `｜未匹配的按默认孔 ${defaultHole}` : '')}
          </span>
          <Button onClick={onClose}>关闭</Button>
          <Button variant="primary" disabled={progress != null || ready.length === 0} onClick={() => void run()}>
            挂接到 {new Set(ready.map((r) => placeOf(r).hole)).size} 个钻孔（{ready.length} 个文件）
          </Button>
        </>
      }
    >
      {progress != null && (
        <div className="mb-3">
          <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200">
            <div
              className="h-full bg-sky-600 transition-[width] duration-150"
              style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }}
            />
          </div>
        </div>
      )}

      <div className="mb-2 flex items-center gap-2">
        <Button
          variant="primary"
          onClick={() => void chooseFolder()}
          disabled={progress != null}
          title="整个文件夹交进来：内容按下面的递归深度列出（也可以直接把文件夹拖到这个窗口上）"
        >
          选择文件夹…
        </Button>
        <Button
          onClick={() => void chooseFiles()}
          disabled={progress != null}
          title="只想挑其中几个文件时用这个（可多选）"
        >
          选若干文件…
        </Button>
        <Button onClick={skipAllUnmatched} disabled={unmatched.length === 0 || progress != null}>
          没着落的全部跳过（{unmatched.length}）
        </Button>
        <Button onClick={() => setRows([])} disabled={rows.length === 0 || progress != null}>
          清空列表
        </Button>
        <label
          className="ml-auto flex items-center gap-1 text-xs text-slate-600"
          title="文件名配不上孔号的那些，统一挂到哪个孔。留空＝逐个人工指定；软件自己不猜孔，选了什么就在列表里写明。"
        >
          未匹配的默认挂到
          <Select
            value={defaultHole}
            onChange={(e) => setDefaultHole(e.target.value)}
            options={defaultOptions}
            className="h-7 min-w-28 text-xs"
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-600"
          title="把文件夹往里钻几层。0=只看这一层；现场常见 年份/孔号/日期 三级。"
        >
          递归深度
          <input
            type="number"
            min={0}
            max={64}
            step={1}
            className="h-7 w-16 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
            value={scan.depth}
            disabled={progress != null}
            onChange={(e) => {
              const n = parseScanDepth(e.target.value);
              setScan((s) => ({ ...s, depth: n }));
              if (db != null) void setSetting(db, ATTACH_SCAN_DEPTH_KEY, String(n));
            }}
          />
        </label>
        <label
          className="flex items-center gap-1 text-xs text-slate-600"
          title="一次最多列出多少个文件；填 0 = 不限（自己清楚挑的是哪个文件夹时再放开）。"
        >
          扫描上限
          <input
            type="number"
            min={0}
            step={500}
            className="h-7 w-20 rounded border border-line bg-white px-1.5 text-xs text-slate-700"
            value={scan.maxFiles}
            disabled={progress != null}
            onChange={(e) => {
              const n = parseScanFiles(e.target.value);
              setScan((s) => ({ ...s, maxFiles: n }));
              if (db != null) void setSetting(db, ATTACH_SCAN_FILES_KEY, String(n));
            }}
          />
        </label>
      </div>

      {notice != null && (
        <div
          className="mb-2 rounded border border-line bg-slate-50 px-2 py-1.5 text-xs text-slate-600"
          title="上一次挑选/拖入的扫描结果"
        >
          {notice}
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState
          title="把岩心照片交进来"
          hint="把文件夹拖到本窗口，或点「选择文件夹…」；文件名开头写钻孔编号即可自动归位。"
        />
      ) : (
        <div className="max-h-[52vh] overflow-auto border border-line rounded">
          <table className="rc-table">
            <thead>
              <tr>
                <th>文件</th>
                <th>按文件名配到</th>
                <th>改挂 / 跳过</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.path} className={r.state === 'failed' ? 'rc-row-blocked' : undefined}>
                  <td className="whitespace-normal" title={r.path}>
                    {r.fileName}
                  </td>
                  <td>
                    {r.auto != null ? (
                      <span className="text-emerald-700">{r.auto}</span>
                    ) : (
                      <span className="text-amber-700">没配上</span>
                    )}
                  </td>
                  <td>
                    <Select
                      value={r.manual}
                      onChange={(e) => setManual(r.path, e.target.value)}
                      options={[
                        {
                          value: '',
                          label:
                            r.auto != null
                              ? '（按自动匹配）'
                              : defaultHole !== ''
                                ? `（按默认孔 ${defaultHole}）`
                                : '（请选择钻孔）',
                        },
                        ...holeNumbers.map((n) => ({ value: n, label: n })),
                        { value: SKIP_HOLE, label: '跳过这个文件' },
                      ]}
                      className="h-7 min-w-32 text-xs"
                    />
                    {r.manual === SKIP_HOLE && <span className="ml-1 text-xs text-slate-400">已标为跳过</span>}
                  </td>
                  <td className="whitespace-normal text-xs">
                    {r.state === 'pending' &&
                      (placeOf(r).via === 'default' ? (
                        <span className="text-sky-700">按默认孔 {defaultHole}</span>
                      ) : (
                        <span className="text-slate-400">待处理</span>
                      ))}
                    {r.state === 'done' && <span className="text-emerald-700">{r.message}</span>}
                    {r.state === 'failed' && <span className="text-red-600">{r.message}</span>}
                    {r.state === 'skipped' && <span className="text-slate-400">{r.message}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-2 text-xs text-slate-400 leading-5">
        归位规则：文件名开头是孔号（DXK02-1.jpg 归
        DXK02）；箱装原始名（如「第3箱5-7m.jpg」）配不上，用上面的默认孔或逐个改挂。 收 {ATTACH_TYPE_LABEL}，单文件 ≤
        {maxMb}MB，原样入库不压缩；只写附件表，不动回次与分段，重复挂接会重复入库一份。
      </div>
    </AppDialog>
  );
}
