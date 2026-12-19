/**
 * 批量导入对话框（计划 3）：一次选一批 xlsx，逐个解析并按表内孔号对上目标钻孔，
 * 逐孔报红黄绿，默认只勾没问题的孔，行可展开看逐行明细；提交按孔逐个入库（失败互不影响）。
 * 解析与判级口径完全复用单孔流程（previewFile → 同一引擎），本文件不产生任何计算口径。
 *
 * 归属规则（用户已定 A）：以表内孔号（第 1 行 B1）为准——归一化后按孔号在项目内找钻孔；
 * 找不到标为「陌生孔号」，必须显式勾选才按该孔号建孔；表内没填孔号时才退回当前选中孔兜底。
 * 绝不把 A 孔的数据静默写进 B 孔。
 */

import { Fragment, useEffect, useRef, useState } from 'react';
import { AppDialog, Button, EmptyState } from './ui';
import { PreviewRow } from './ImportPreviewRow';
import {
  buildIssueList,
  duplicateHoleKeys,
  normalizeHoleNo,
  type ImportPreview,
  type IssueExportRow,
} from '../engine/excelImport';
import { getSetting, setSetting } from '../db/repos';
import type { BatchCommitItem } from '../db/batchImport';
import { saveIssueWorkbook } from '../lib/issueExport';
import { useApp } from '../store/app';

/** 一个待批量处理的文件；解析后填 preview 或 parseError，其余为派生的核对信息 */
export interface BatchEntry {
  path: string;
  fileName: string;
  preview: ImportPreview | null;
  /** 文件读不出或解析抛错（整文件级，与行级阻断不同） */
  parseError: string | null;
  /** 按表内孔号对上（或兜底）的目标孔；陌生孔号为 null */
  targetId: number | null;
  targetNumber: string | null;
  /** 表内孔号在项目里不存在：不勾选建孔就不允许提交 */
  unknownHoleNo: boolean;
  /** 归一化后的表内孔号（''=表内未填）：批次内撞车检测与对上库内孔都按它 */
  holeKey: string;
  /** 表内没填孔号：用当前选中孔兜底，需要显式提示 */
  noHoleNo: boolean;
  blocked: number;
  warnings: number;
  runs: number;
  segments: number;
  state: 'pending' | 'imported' | 'failed' | 'skipped';
  message: string | null;
}

interface BatchProgress {
  total: number;
  done: number;
  currentName: string;
  phase: 'reading' | 'writing';
}

/** 一次批量多少个文件以上要先确认一次（0=不提示）；用户改过的值存 settings，代码里只留出厂默认 */
export const BATCH_CONFIRM_KEY = 'import.batchConfirmCount';
export const BATCH_CONFIRM_DEFAULT = 20;

/** 解析阈值设置；不是整数或负数一律回落到出厂默认（防手滑填错把提示关掉） */
export function parseThreshold(raw: string | null): number {
  if (raw == null) return BATCH_CONFIRM_DEFAULT;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : BATCH_CONFIRM_DEFAULT;
}

/** 可以提交的孔：解析成功、无阻断、没撞车，且孔号已对上（陌生孔号要已勾选"按该孔号新建"） */
function submittable(e: BatchEntry, conflicts: Set<string>, createOk: Set<string>): boolean {
  return (
    e.preview != null &&
    e.parseError == null &&
    e.blocked === 0 &&
    !(e.holeKey !== '' && conflicts.has(e.holeKey)) &&
    (!e.unknownHoleNo || createOk.has(e.path))
  );
}

export function BatchImportDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const db = useApp((s) => s.db);
  const boreholeId = useApp((s) => s.boreholeId);
  const boreholes = useApp((s) => s.boreholes);
  const toast = useApp((s) => s.toast);
  const [entries, setEntries] = useState<BatchEntry[]>([]);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  /** 勾选要提交的文件（按路径） */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** 展开看逐行明细的文件（一次只展开一个，避免几十孔的明细堆在一起） */
  const [expanded, setExpanded] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(BATCH_CONFIRM_DEFAULT);
  /** 陌生孔号：已勾选"按该孔号新建钻孔"的文件 */
  const [createOk, setCreateOk] = useState<Set<string>>(new Set());
  /** 是否把参数区读到的孔参数随表写入（空值不覆盖由落库层保证） */
  const [writeParams, setWriteParams] = useState(true);
  /** 体检模式：一批文件只看问题、一个字节都不写库，导出清单带去现场补录 */
  const [checkOnly, setCheckOnly] = useState(false);
  const autoPicked = useRef(false);

  const selected = boreholes.find((b) => b.id === boreholeId) ?? null;

  /** 读「多少个文件以上先确认」的用户值 */
  useEffect(() => {
    if (db == null) return;
    void (async () => setThreshold(parseThreshold(await getSetting(db, BATCH_CONFIRM_KEY))))();
  }, [db]);

  /** 逐个解析：一个文件只解析一次（用户定的口径），解析完立刻能在表里看到红黄绿 */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list: BatchEntry[] = paths.map((p) => ({
        path: p,
        fileName: p.replace(/^.*[\\/]/, ''),
        preview: null,
        parseError: null,
        targetId: null,
        targetNumber: null,
        unknownHoleNo: false,
        holeKey: '',
        noHoleNo: false,
        blocked: 0,
        warnings: 0,
        runs: 0,
        segments: 0,
        state: 'pending' as const,
        message: null,
      }));
      setEntries(list);
      for (let i = 0; i < list.length; i++) {
        if (cancelled) return;
        setProgress({ total: list.length, done: i, currentName: list[i].fileName, phase: 'reading' });
        let patch: Partial<BatchEntry>;
        try {
          const pv = await useApp.getState().previewFile(list[i].path, 0);
          const no = pv.boreholeNo?.trim() ?? '';
          // 归一化后才算对上：现场常把同一个孔写成 ZK3 / ｚｋ３ / ZK 3
          const key = no === '' ? '' : normalizeHoleNo(no);
          const matched =
            key !== '' ? (useApp.getState().boreholes.find((b) => normalizeHoleNo(b.number) === key) ?? null) : null;
          patch = {
            preview: pv,
            parseError: pv.error ?? null,
            blocked: pv.rows.filter((r) => r.status === 'blocked').length,
            warnings: pv.rows.filter((r) => r.status === 'warning').length,
            runs: new Set(pv.rows.filter((r) => r.status !== 'blocked' && r.runNo != null).map((r) => r.runNo)).size,
            segments: pv.segments.length,
            noHoleNo: no === '',
            unknownHoleNo: no !== '' && matched == null,
            holeKey: key,
            targetId: matched?.id ?? (no === '' ? useApp.getState().boreholeId : null),
            targetNumber:
              matched?.number ??
              (no === '' ? (boreholes.find((b) => b.id === useApp.getState().boreholeId)?.number ?? null) : null),
          };
        } catch (ex) {
          patch = { parseError: ex instanceof Error ? ex.message : String(ex) };
        }
        if (cancelled) return;
        setEntries((prev) => prev.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));
      }
      if (!cancelled) setProgress(null);
    })();
    return () => {
      cancelled = true;
    };
    // 只在打开时跑一次：文件清单由调用方一次性给定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const conflictKeys = duplicateHoleKeys(entries.map((e) => e.holeKey));

  /** 全部解析完，默认勾上没问题的孔（只自动一次，之后以人的勾选为准） */
  useEffect(() => {
    if (progress != null || autoPicked.current || entries.length === 0) return;
    autoPicked.current = true;
    setPicked(new Set(entries.filter((e) => submittable(e, conflictKeys, createOk)).map((e) => e.path)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, progress]);

  const parsed = entries.filter((e) => e.preview != null);
  const totalBlocked = parsed.reduce((n, e) => n + e.blocked, 0);
  const totalWarn = parsed.reduce((n, e) => n + e.warnings, 0);
  const unknown = parsed.filter((e) => e.unknownHoleNo).length;
  const conflictNumbers = [...conflictKeys].map((k) => entries.find((e) => e.holeKey === k)?.preview?.boreholeNo ?? k);
  /** 体检清单条目：每个文件的问题都挂上文件名与孔号，现场按孔号排序就能分包 */
  const issueRows: IssueExportRow[] = entries.flatMap((e) => {
    if (e.preview == null) return [];
    const holeNo = e.preview.boreholeNo ?? e.targetNumber ?? '';
    return buildIssueList(e.preview).map((issue) => ({ fileName: e.fileName, holeNo, issue }));
  });
  const cleanFiles = parsed.filter((e) => buildIssueList(e.preview as ImportPreview).length === 0).length;

  const eligible = entries.filter((e) => submittable(e, conflictKeys, createOk));
  const pickedEligible = entries.filter((e) => picked.has(e.path) && submittable(e, conflictKeys, createOk));

  function toggle(path: string, on: boolean): void {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  }
  function pickAll(list: BatchEntry[]): void {
    setPicked(new Set(list.map((e) => e.path)));
  }
  async function changeThreshold(v: string): Promise<void> {
    const n = parseThreshold(v === '' ? null : v);
    setThreshold(n);
    if (db != null) await setSetting(db, BATCH_CONFIRM_KEY, String(n));
  }

  /** 体检模式导出：一批文件一次成表，只读预览结果，绝不碰数据库 */
  async function exportIssues(): Promise<void> {
    if (issueRows.length === 0) return;
    try {
      const saved = await saveIssueWorkbook(issueRows);
      if (saved != null) toast('success', `问题清单已导出：${saved}（共 ${issueRows.length} 条，未写入数据库）`);
    } catch (ex) {
      toast('error', `导出失败：${ex instanceof Error ? ex.message : String(ex)}`);
    }
  }

  /** 逐孔提交：一孔一事务，某孔失败不影响其余孔，结果按入参顺序回填到行上 */
  async function submit(): Promise<void> {
    const chosen = entries.filter((e) => picked.has(e.path) && submittable(e, conflictKeys, createOk));
    if (chosen.length === 0) return;
    const items: BatchCommitItem[] = chosen.map((e) => ({
      fileName: e.fileName,
      preview: e.preview!,
      boreholeId: e.targetId,
      createNumber: e.targetId == null ? (e.preview?.boreholeNo?.trim() ?? null) : null,
      writeParams,
    }));
    setProgress({ total: items.length, done: 0, currentName: '', phase: 'writing' });
    const results = await useApp.getState().commitBatch(items, (done, total, current) => {
      setProgress({ total, done, currentName: current, phase: 'writing' });
    });
    setEntries((prev) =>
      prev.map((p) => {
        const idx = chosen.findIndex((c) => c.path === p.path);
        if (idx < 0) return p;
        const r = results[idx];
        return {
          ...p,
          state: r.ok ? ('imported' as const) : ('failed' as const),
          message: r.message,
          targetId: r.boreholeId ?? p.targetId,
        };
      }),
    );
    setPicked(new Set());
    setProgress(null);
  }

  return (
    <AppDialog
      open
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={`批量导入（${paths.length} 个文件）`}
      footer={
        <>
          <span className="mr-auto text-xs text-slate-500">
            {progress != null
              ? `${progress.phase === 'writing' ? '正在写入第' : '正在解析第'} ${Math.min(progress.done + 1, progress.total)} / ${progress.total} 个${progress.phase === 'writing' ? '孔' : ''}${progress.currentName ? `：${progress.currentName}` : ''}`
              : `已解析 ${parsed.length}/${entries.length} 个；阻断 ${totalBlocked} 行、警告 ${totalWarn} 行` +
                `${unknown > 0 ? `、陌生孔号 ${unknown} 个文件` : ''}；已勾 ${pickedEligible.length} 个孔待提交`}
          </span>
          {checkOnly ? (
            <Button
              variant="primary"
              disabled={progress != null || issueRows.length === 0}
              onClick={() => void exportIssues()}
              title={
                issueRows.length === 0
                  ? '这批文件没有发现问题，不用导出'
                  : `导出 ${issueRows.length} 条问题到 xlsx（只检不入库）`
              }
            >
              导出问题清单（{issueRows.length} 条）
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={progress != null || conflictKeys.size > 0 || pickedEligible.length === 0}
              onClick={() => void submit()}
              title={
                conflictKeys.size > 0
                  ? '批次内有孔号重复，先移除其中一个文件'
                  : pickedEligible.length === 0
                    ? '没有勾选可提交的孔'
                    : `逐孔提交勾选的 ${pickedEligible.length} 个孔（整体替换各孔旧数据）`
              }
            >
              提交勾选的 {pickedEligible.length} 个孔
            </Button>
          )}
          <Button onClick={onClose}>关闭</Button>
        </>
      }
    >
      {progress != null && (
        <div className="mb-3">
          <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200">
            <div
              className="h-full bg-sky-600 transition-[width] duration-150"
              style={{ width: `${(progress.done / progress.total) * 100}%` }}
            />
          </div>
        </div>
      )}

      {entries.length === 0 ? (
        <EmptyState title="正在准备…" hint="读取文件清单中。" />
      ) : (
        <>
          {conflictKeys.size > 0 && (
            <div className="mb-2 rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 leading-5">
              本批次内孔号重复：<b>{conflictNumbers.join('、')}</b>。
              同一次批量里两个文件写同一个钻孔会互相覆盖（导入是整体替换，先写的白做），
              因此整批已禁止提交——请移除其中一个文件，或先在库里改掉孔号。
            </div>
          )}

          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <Button onClick={() => pickAll(eligible)} title="把没有阻断、孔号已对上、不撞车的孔全部勾上">
              只选无问题的
            </Button>
            <Button onClick={() => pickAll(entries)}>全部勾选</Button>
            <Button onClick={() => pickAll([])}>清空勾选</Button>
            <span className="text-slate-400">
              可提交 {eligible.length} / {entries.length} 个
            </span>
            <label
              className="flex items-center gap-1"
              title="只检不入库：一批文件一次体检，问题导成 xlsx 清单带去现场补录"
            >
              <input type="checkbox" checked={checkOnly} onChange={(e) => setCheckOnly(e.target.checked)} />
              只体检不入库
            </label>
            {checkOnly && (
              <span className="text-slate-500">
                {parsed.length === 0
                  ? '解析中…'
                  : `${cleanFiles} 个文件无问题、${entries.length - cleanFiles} 个有问题，共 ${issueRows.length} 条`}
              </span>
            )}
            <label
              className="flex items-center gap-1"
              title="把各文件参数区里填了的孔参数写入目标钻孔；模板里空着的项不会覆盖库里已有值"
            >
              <input type="checkbox" checked={writeParams} onChange={(e) => setWriteParams(e.target.checked)} />
              随表写入孔参数
            </label>
            <label
              className="ml-auto flex items-center gap-1.5"
              title="一次批量超过这个数量先弹一次确认；0 = 不提示。改了就记住"
            >
              超过
              <input
                type="number"
                min={0}
                className="h-7 w-16 rounded border border-line px-2 text-right"
                value={threshold}
                onChange={(e) => void changeThreshold(e.target.value)}
              />
              个文件先确认
            </label>
          </div>

          <div className="max-h-[52vh] overflow-auto border border-line rounded">
            <table className="rc-table">
              <thead>
                <tr>
                  <th className="w-8">选</th>
                  <th>文件</th>
                  <th>表内孔号</th>
                  <th>写入钻孔</th>
                  <th className="rc-num">回次</th>
                  <th className="rc-num">分段</th>
                  <th className="rc-num">阻断</th>
                  <th className="rc-num">警告</th>
                  <th>核对</th>
                  <th className="w-14">明细</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => {
                  const conflicted = e.holeKey !== '' && conflictKeys.has(e.holeKey);
                  const bad = conflicted || e.parseError != null || e.blocked > 0;
                  const canPick = submittable(e, conflictKeys, createOk);
                  const open = expanded === e.path;
                  return (
                    <Fragment key={e.path}>
                      <tr className={bad ? 'rc-row-blocked' : e.warnings > 0 ? 'rc-row-warning' : undefined}>
                        <td>
                          <input
                            type="checkbox"
                            disabled={!canPick}
                            checked={picked.has(e.path)}
                            onChange={(ev) => toggle(e.path, ev.target.checked)}
                            title={
                              canPick ? '提交这个孔' : '这个孔现在不能提交（有阻断 / 孔号未对上 / 批次内孔号重复）'
                            }
                          />
                        </td>
                        <td className="whitespace-normal" title={e.path}>
                          {e.fileName}
                        </td>
                        <td>{e.preview?.boreholeNo ?? <span className="text-slate-400">未填</span>}</td>
                        <td>
                          {conflicted ? (
                            <span className="text-red-600">撞车（批次内多个文件同孔号）</span>
                          ) : e.unknownHoleNo ? (
                            <span className="text-red-600">项目内无此孔号</span>
                          ) : e.targetNumber != null ? (
                            e.targetNumber
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                          {e.noHoleNo && e.targetNumber != null && (
                            <span className="ml-1 text-xs text-slate-400">（表内未填孔号，按当前选中孔）</span>
                          )}
                        </td>
                        <td className="rc-num">{e.preview != null ? e.runs : '—'}</td>
                        <td className="rc-num">{e.preview != null ? e.segments : '—'}</td>
                        <td className="rc-num">
                          {e.blocked > 0 ? <span className="text-red-600">{e.blocked}</span> : 0}
                        </td>
                        <td className="rc-num">
                          {e.warnings > 0 ? <span className="text-amber-700">{e.warnings}</span> : 0}
                        </td>
                        <td className="whitespace-normal text-xs">
                          {e.state === 'imported' ? (
                            <span className="text-emerald-700">{e.message}</span>
                          ) : e.state === 'failed' ? (
                            <span className="text-red-600">失败：{e.message}</span>
                          ) : e.preview == null ? (
                            <span className="text-slate-400">解析中…</span>
                          ) : e.parseError != null ? (
                            <span className="text-red-600">{e.parseError}</span>
                          ) : conflicted ? (
                            <span className="text-red-600">与本批次内另一个文件孔号相同，整批禁止提交</span>
                          ) : e.blocked > 0 ? (
                            <span className="text-red-600">有阻断，修正后重新导入该文件</span>
                          ) : e.unknownHoleNo ? (
                            <label className="flex items-center gap-1 text-red-700">
                              <input
                                type="checkbox"
                                checked={createOk.has(e.path)}
                                onChange={(ev) =>
                                  setCreateOk((prev) => {
                                    const next = new Set(prev);
                                    if (ev.target.checked) next.add(e.path);
                                    else next.delete(e.path);
                                    return next;
                                  })
                                }
                              />
                              项目内无此孔号，按「{e.preview?.boreholeNo}」新建钻孔
                            </label>
                          ) : (
                            <span className="text-emerald-700">可提交</span>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="text-xs text-sky-700 hover:underline disabled:text-slate-300"
                            disabled={e.preview == null}
                            onClick={() => setExpanded(open ? null : e.path)}
                          >
                            {open ? '收起' : '展开'}
                          </button>
                        </td>
                      </tr>
                      {open && e.preview != null && (
                        <tr>
                          <td colSpan={10} className="p-0">
                            <div className="max-h-[32vh] overflow-auto bg-slate-50/60 px-3 py-2">
                              <table className="rc-table">
                                <thead>
                                  <tr>
                                    <th>状态</th>
                                    <th>回次</th>
                                    <th>深度 (m)</th>
                                    <th className="rc-num">本段厚(m)</th>
                                    <th className="rc-num">回次进尺(m)</th>
                                    <th className="rc-num">n</th>
                                    <th className="rc-num">S(cm)</th>
                                    <th className="rc-num">RQD(%)</th>
                                    <th className="rc-num">取芯率(%)</th>
                                    <th>完整性</th>
                                    <th>岩质/结构/坚硬</th>
                                    <th className="rc-num">碎屑 长/块·破碎</th>
                                    <th className="rc-num">分段</th>
                                    <th>提示</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {e.preview.rows.map((r, i) => (
                                    <PreviewRow key={`${r.rowNumber}-${r.runPartIndex}-${i}`} row={r} />
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {selected != null && (
        <div className="mt-2 text-xs text-slate-500 leading-5">
          归属规则：按每个文件第 1 行的孔号写入对应钻孔；表内没填孔号的文件落到当前选中的
          <b className="text-slate-700"> {selected.number} </b>
          钻孔。批量模式按 0m 起点整孔替换，起始深度补录请用单孔导入。
        </div>
      )}
    </AppDialog>
  );
}
