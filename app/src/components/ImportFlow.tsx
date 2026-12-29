/**
 * 全局导入流程：任何入口（工具栏按钮 / 侧栏右键 / 拖拽 / 菜单 / Ctrl+I）都走这里。
 * 选文件 → 解析预览（可改起始深度实时重算）→ 确认后落库。
 */

import { useEffect, useRef, useState } from 'react';
import { AppDialog, Button } from './ui';
import { pickExcelFiles } from '../lib/dialogs';
import { BATCH_CONFIRM_DEFAULT, BATCH_CONFIRM_KEY, BatchImportDialog, parseThreshold } from './BatchImportDialog';
import { PreviewRow } from './ImportPreviewRow';
import { DevVirtualReadout, useVirtualRows, VirtualSpacers } from './VirtualTable';
import { getSetting } from '../db/repos';
import { useApp } from '../store/app';
import {
  buildIssueList,
  normalizeHoleNo,
  TEMPLATE_PARAM_FIELDS,
  type ImportPreview,
  type TemplateHoleParams,
} from '../engine/excelImport';
import { saveIssueWorkbook } from '../lib/issueExport';
import type { BoreholeRow } from '../db/repos';
import { isTauri } from '../lib/tauri';

type Trigger = (paths?: string | string[]) => void;
let trigger: Trigger | null = null;

/** 参数区字段 → 数据库孔列（与 store 里的 templateParamsToPatch 同口径） */
const PARAM_TO_DB_FIELD: Record<keyof TemplateHoleParams, keyof BoreholeRow> = {
  collarX: 'orifice_x',
  collarY: 'orifice_y',
  collarElev: 'orifice_elevation',
  waterDepth: 'groundwater_depth',
  azimuth: 'azimuth',
  dip: 'inclination_angle',
  measuredDepth: 'measured_depth',
};

/** 参数区里真正填了数值的项（标签取自引擎，避免两处各写一份文案） */
function paramEntriesOf(
  params: TemplateHoleParams,
): Array<{ key: keyof TemplateHoleParams; label: string; value: number }> {
  return TEMPLATE_PARAM_FIELDS.filter((f) => params[f.key] != null).map((f) => ({
    key: f.key,
    label: f.label,
    value: params[f.key] as number,
  }));
}

/** 启动导入流程；paths 省略时弹文件选择框。选了多个文件（≥2）走批量导入对话框 */
export function startImport(paths?: string | string[]): void {
  trigger?.(paths);
}

export function ImportFlowHost() {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [startDepth, setStartDepth] = useState('0');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [working, setWorking] = useState(false);
  /** 孔号在项目里不存在时，是否按该孔号新建钻孔（默认不建，必须显式勾选，防止静默建出错孔） */
  const [createNewHole, setCreateNewHole] = useState(false);
  /** 是否把参数区读到的孔参数写入目标钻孔（空值不覆盖库里已有值，由落库层保证） */
  const [writeParams, setWriteParams] = useState(true);
  /** 批量导入的文件清单；非空时打开批量对话框 */
  const [batchPaths, setBatchPaths] = useState<string[]>([]);
  /** 超过确认阈值时先等人在软件内对话框里确认（阈值在批量面板里改，存 settings） */
  const [pendingBatch, setPendingBatch] = useState<{ paths: string[]; limit: number } | null>(null);
  const startDepthRef = useRef(startDepth);
  startDepthRef.current = startDepth;

  const boreholeId = useApp((s) => s.boreholeId);
  const boreholes = useApp((s) => s.boreholes);
  const toast = useApp((s) => s.toast);

  async function parse(p: string, depth: number): Promise<ImportPreview> {
    return useApp.getState().previewFile(p, depth);
  }

  async function run(p: string): Promise<void> {
    setWorking(true);
    try {
      const pv = await parse(p, Number(startDepthRef.current) || 0);
      setPath(p);
      setPreview(pv);
      setCreateNewHole(false); // 每次重新解析都回到"不自动建孔"
      setOpen(true);
    } catch (ex) {
      toast('error', `导入失败：${ex instanceof Error ? ex.message : String(ex)}`);
    } finally {
      setWorking(false);
    }
  }

  useEffect(() => {
    // Trigger 的签名是同步的（入口是点击与拖拽，没人等它的返回值）。
    // 原来直接把 async 函数交给它，类型上过得去、实际会留一个没人接的 Promise；
    // 这里显式包一层 void，把"不等待"写成看得见的决定（内部 run() 自己有 try/catch 与 toast）。
    trigger = (p?: string | string[]): void => {
      void (async (): Promise<void> => {
        const paths = typeof p === 'string' ? [p] : (p ?? (await pickExcelFiles()));
        if (paths == null || paths.length === 0) return;
        // 多选（≥2 个文件）走批量：归属按各文件表内孔号，不再受"当前选中孔"支配
        if (paths.length > 1) {
          const st = useApp.getState();
          const limit =
            st.db != null ? parseThreshold(await getSetting(st.db, BATCH_CONFIRM_KEY)) : BATCH_CONFIRM_DEFAULT;
          if (limit > 0 && paths.length > limit) setPendingBatch({ paths, limit });
          else setBatchPaths(paths);
          return;
        }
        await run(paths[0]);
      })();
    };
    return () => {
      trigger = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 改起始深度 → 用缓存字节重新解析（保持实时一致，不存中间态） */
  async function reparse(depth: number): Promise<void> {
    if (path == null) return;
    const pv = await parse(path, depth);
    setPreview(pv);
  }

  const blockedCount = preview?.rows.filter((r) => r.status === 'blocked').length ?? 0;
  const warnCount = preview?.rows.filter((r) => r.status === 'warning').length ?? 0;
  const selectedBorehole = boreholes.find((b) => b.id === boreholeId) ?? null;

  // —— v14 参数区核对：孔号对不对得上、参数要不要随表写入、读不出数值的格报出来 ——
  const templateNo = preview?.boreholeNo ?? null;
  // 孔号按归一化比对（全角/半角、空白、大小写差异视为同一个孔），展示仍用原文
  const matchedBorehole =
    templateNo != null
      ? (boreholes.find((b) => normalizeHoleNo(b.number) === normalizeHoleNo(templateNo)) ?? null)
      : null;
  const boreholeMismatch =
    templateNo != null &&
    selectedBorehole != null &&
    normalizeHoleNo(selectedBorehole.number) !== normalizeHoleNo(templateNo);
  /** 孔号在项目里找不到对应钻孔：必须显式勾选新建，或改选目标孔，不允许静默写入 */
  const unknownHoleNo = templateNo != null && matchedBorehole == null;
  const targetIsNew = unknownHoleNo && createNewHole;
  /** 表内没填孔号时只能落到当前选中孔；没选孔就不放行（不猜要写进哪个孔） */
  const noHoleNoTarget = templateNo == null && selectedBorehole == null;
  /** 参数比对的目标孔：新建场景没有现值；否则优先 Excel 对应的孔，退化到当前选中孔 */
  const targetBorehole = targetIsNew ? null : (matchedBorehole ?? selectedBorehole);
  const holeParams = preview?.holeParams ?? {};
  const paramEntries = paramEntriesOf(holeParams);
  const paramIssues = preview?.holeParamIssues ?? [];
  /** 与库内现值不一致时返回现值（核对块里标出来，让人一眼看出会改哪一项） */
  const paramDiffers = (key: keyof TemplateHoleParams, value: number): number | null => {
    const cur = targetBorehole?.[PARAM_TO_DB_FIELD[key]];
    return typeof cur === 'number' && Math.abs(cur - value) > 1e-9 ? cur : null;
  };
  const canImport =
    preview != null &&
    preview.error == null &&
    blockedCount === 0 &&
    !noHoleNoTarget &&
    !(unknownHoleNo && !createNewHole);

  const visibleRows =
    preview == null ? [] : onlyProblems ? preview.rows.filter((r) => r.status !== 'ok') : preview.rows;

  // 长表虚拟化：上千行的预览只渲染可视区 + 上下缓冲（行高从真实 DOM 量，缩放/字号档位自动跟随）
  const vscroll = useVirtualRows<HTMLDivElement>({ count: visibleRows.length });
  const vwindow = vscroll.window;

  return (
    <>
      <AppDialog
        open={open}
        onOpenChange={(o) => {
          if (!working) setOpen(o);
        }}
        title={`导入预览 — ${path?.split(/[\\/]/).pop() ?? ''}`}
        wide
        footer={
          <>
            {preview?.dataQualityNotes?.length ? (
              <div className="mb-1 text-xs text-amber-700">{preview.dataQualityNotes.join(' ')}</div>
            ) : null}
            <span className="mr-auto text-xs text-slate-500">
              {preview?.error != null ? (
                <span className="text-red-600">{preview.error}</span>
              ) : (
                `${preview?.rows.length ?? 0} 行 · 阻断 ${blockedCount} · 警告 ${warnCount} · ${preview?.segmentNote ?? ''}`
              )}
            </span>
            <DevVirtualReadout rendered={vscroll.rendered} total={visibleRows.length} />
            <Button onClick={() => setOpen(false)}>取消</Button>
            {preview != null && (blockedCount > 0 || warnCount > 0 || preview.error != null) && (
              <Button
                onClick={(): void => {
                  void (async (): Promise<void> => {
                    const rows = buildIssueList(preview).map((issue) => ({
                      fileName: path?.split(/[\\/]/).pop() ?? '',
                      holeNo: templateNo ?? selectedBorehole?.number ?? '',
                      issue,
                    }));
                    const saved = await saveIssueWorkbook(rows);
                    if (saved != null) toast('success', `问题清单已导出：${saved}（未写入数据库）`);
                  })();
                }}
                title="把红/黄问题导成 xlsx 清单（只检不入库），带去现场逐行补录"
              >
                导出问题清单
              </Button>
            )}
            <Button
              variant="primary"
              disabled={!canImport || working}
              title={
                blockedCount > 0
                  ? '存在阻断问题行，修正后重新导入'
                  : unknownHoleNo && !createNewHole
                    ? '孔号在项目里不存在：勾选「按该孔号新建钻孔」'
                    : noHoleNoTarget
                      ? '表内没填孔号，左侧也未选钻孔：先在左侧选一个钻孔，或把孔号填进 B1'
                      : '写入数据库（替换该钻孔旧批次）'
              }
              onClick={(): void => {
                // 写库失败必须看得见：这个 handler 内部已有 try/catch/finally，
                // 外面再挂一个没人接的 Promise 只会让"点了没反应"变成排查黑洞
                void (async (): Promise<void> => {
                  if (preview == null || !canImport) return;
                  setWorking(true);
                  try {
                    const store = useApp.getState();
                    let wroteParams = 0;
                    const targetId = targetIsNew ? null : (matchedBorehole?.id ?? boreholeId ?? null);
                    if (targetIsNew && templateNo != null) {
                      // 陌生孔号：先按模板参数建孔（建完自动切到该孔），再导入数据
                      const newId = await store.createBoreholeFromTemplate(templateNo, holeParams);
                      if (newId == null) throw new Error('新建钻孔失败（未选择项目？）');
                      await store.commitImport(
                        preview,
                        path?.split(/[\\/]/).pop() ?? '',
                        Number(startDepth) || 0,
                        newId,
                      );
                    } else {
                      if (writeParams && paramEntries.length > 0 && targetId != null) {
                        wroteParams = await store.applyTemplateParams(targetId, holeParams);
                      }
                      await store.commitImport(
                        preview,
                        path?.split(/[\\/]/).pop() ?? '',
                        Number(startDepth) || 0,
                        targetId ?? undefined,
                      );
                    }
                    setOpen(false);
                    if (targetIsNew) toast('success', `已按孔号「${templateNo}」新建钻孔并导入`);
                    else if (wroteParams > 0) toast('success', `已随表写入 ${wroteParams} 项孔参数`);
                  } catch (ex) {
                    toast('error', `写入失败：${ex instanceof Error ? ex.message : String(ex)}`);
                  } finally {
                    setWorking(false);
                  }
                })();
              }}
            >
              确认导入
            </Button>
          </>
        }
      >
        {preview != null && preview.error == null && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-3 text-[0.8125rem]">
              <label className="flex items-center gap-1.5">
                起始深度(m)
                <input
                  type="number"
                  className="h-7 w-24 rounded border border-line px-2 text-right"
                  value={startDepth}
                  step="0.001"
                  onChange={(e) => setStartDepth(e.target.value)}
                  onBlur={() => {
                    void reparse(Number(startDepth) || 0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void reparse(Number(startDepth) || 0);
                  }}
                />
              </label>
              <label className="flex items-center gap-1 text-slate-600">
                <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                只看问题行
              </label>
              {templateNo != null && (
                <span className="text-[0.8125rem] text-slate-600" title="来自 Excel「岩心记录」第 1 行参数区 B1">
                  Excel 孔号：{templateNo}
                </span>
              )}
              <span className="text-xs text-slate-400">确认导入将替换该钻孔的全部旧数据（回次记录与分段一并重建）</span>
            </div>

            {/* —— 参数区核对块（v14）：孔号对不对、参数写不写、读不出数值的格原样报出 —— */}
            <div
              className={
                unknownHoleNo
                  ? 'rc-notice rc-notice-block'
                  : noHoleNoTarget
                    ? 'rc-notice rc-notice-block'
                    : 'rc-notice rc-notice-idle'
              }
            >
              {templateNo == null ? (
                <div className="text-slate-500">
                  {selectedBorehole == null
                    ? 'Excel 第 1 行没填孔号，左侧也没有选中钻孔——请在左侧选一个钻孔再导入（或把孔号填进 B1）。'
                    : `Excel 第 1 行没填孔号——数据将写入当前选中钻孔「${selectedBorehole.number}」，孔参数保持不变。`}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span>
                    Excel 孔号：<b>{templateNo}</b>
                    {'／目标：'}
                    {unknownHoleNo ? <b className="text-red-600">项目内无此孔号</b> : <b>{matchedBorehole?.number}</b>}
                  </span>
                  {unknownHoleNo && (
                    <label className="flex items-center gap-1 font-medium text-red-700">
                      <input
                        type="checkbox"
                        checked={createNewHole}
                        onChange={(e) => setCreateNewHole(e.target.checked)}
                      />
                      按该孔号新建钻孔并写入参数（不勾选则本次不可导入，避免把数据静默写进别的孔）
                    </label>
                  )}
                  {!unknownHoleNo && boreholeMismatch && (
                    <span className="font-medium text-amber-700">
                      与左侧选中的「{selectedBorehole?.number}」不同——本次写入 Excel 孔号对应的「
                      {matchedBorehole?.number}
                      」。
                    </span>
                  )}
                  {paramEntries.length > 0 && !targetIsNew && (
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={writeParams} onChange={(e) => setWriteParams(e.target.checked)} />
                      随表写入孔参数（模板空着的项不覆盖库里已有值）
                    </label>
                  )}
                </div>
              )}
              {paramEntries.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                  {paramEntries.map((p) => {
                    const differs = paramDiffers(p.key, p.value);
                    return (
                      <span key={p.key} className={differs != null ? 'text-amber-700' : 'text-slate-600'}>
                        {p.label} {p.value}
                        {differs != null && `（库内 ${differs}）`}
                      </span>
                    );
                  })}
                </div>
              )}
              {templateNo != null && paramEntries.length === 0 && (
                <div className="mt-1 text-xs text-slate-500">
                  参数区只填了孔号（或用的是 v13 老表），孔参数保持不变。
                </div>
              )}
              {paramIssues.length > 0 && (
                <div className="mt-1 text-xs text-red-600">参数区有问题：{paramIssues.join('；')}</div>
              )}
            </div>

            <div className="max-h-[52vh] overflow-auto border border-line rounded" ref={vscroll.scrollRef}>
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
                  <VirtualSpacers padTop={vwindow.padTop} padBottom={0} />
                  {visibleRows.slice(vwindow.start, vwindow.end).map((r, i) => (
                    <PreviewRow key={`${r.rowNumber}-${r.runPartIndex}-${vwindow.start + i}`} row={r} />
                  ))}
                  <VirtualSpacers padTop={0} padBottom={vwindow.padBottom} />
                </tbody>
              </table>
            </div>
          </div>
        )}
        {preview != null && preview.error != null && <div className="text-red-600 leading-6">{preview.error}</div>}
      </AppDialog>
      {batchPaths.length > 0 && <BatchImportDialog paths={batchPaths} onClose={() => setBatchPaths([])} />}
      {pendingBatch != null && (
        <AppDialog
          open
          title="批量导入确认"
          onOpenChange={(o) => {
            if (!o) setPendingBatch(null);
          }}
          footer={
            <>
              <Button className="ml-auto" onClick={() => setPendingBatch(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const ps = pendingBatch.paths;
                  setPendingBatch(null);
                  setBatchPaths(ps);
                }}
              >
                继续导入 {pendingBatch.paths.length} 个文件
              </Button>
            </>
          }
        >
          <div className="text-[0.8125rem] text-slate-600 leading-6">
            一次要导入 <b className="text-slate-800">{pendingBatch.paths.length}</b> 个文件 （提醒阈值{' '}
            {pendingBatch.limit} 个，可在批量面板的工具条里改，0 = 不再提醒）。
            <br />
            每个文件按表内孔号写入对应钻孔；导入是<b className="text-slate-800">整体替换</b>该孔原有的回次与分段数据。
            确认继续？
          </div>
        </AppDialog>
      )}
    </>
  );
}

/** 供拖拽入口复用：Tauri 原生文件拖放给出真实路径，直接进同一条导入管线 */
export function useGlobalDrop(): void {
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void (async () => {
      if (!isTauri()) return;
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      const fn = await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== 'drop' && event.payload.type !== 'enter') return;
        if (event.payload.type === 'enter') return; // 悬停不处理
        const files = event.payload.paths.filter((p) => p.toLowerCase().endsWith('.xlsx'));
        if (files.length > 0) startImport(files);
      });
      if (cancelled) fn();
      else unlisten = fn;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
