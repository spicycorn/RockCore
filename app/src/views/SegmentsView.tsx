/**
 * 分段与围岩分类编辑器：
 *  - 每段录入 F.0.2 六参数（岩质/结构/坚硬/均一/地下水/洞轴夹角），结构下拉按岩质+完整性级联；
 *  - 完整性等级默认自动判级，可逐段覆盖；
 *  - 地下水、洞轴夹角默认「自动」：地下水按 水位埋深+倾角+段底深度 判定，
 *    洞轴夹角按 孔方位角+倾角+洞轴线方位角 计算（<阈值判是）；均可人工覆盖；
 *  - 分类实时重算（纯函数），保存才落库；支持勾选批量应用参数；
 *  - 缺项行高亮并给出可操作提示，绝不伪造结果。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { goImport } from '../components/ImportFlow';
import { Banner, Button, DevRenderCounter, EmptyState, Flag, askConfirmAsync } from '../components/ui';
import { SegmentEditRow } from '../components/SegmentEditRow';
import { DevVirtualReadout, useVirtualRows, VirtualSpacers } from '../components/VirtualTable';
import { selectAllFilteredIds } from '../engine/perfUtils';
import { type Edit } from '../lib/segmentEdit';
import { useApp } from '../store/app';
import { segmentF02, type SegmentFieldWrite, type SegmentRow, type SplitPreview } from '../db';
import { autoGroundwater, boreholeCaveAngle } from '../engine/boreholeGeometry';
import { classifySegments, missingFieldsHint, type SegmentF02 } from '../engine/classify';
import { GroundwaterCondition, IntegrityLevel, RockClass, rockClassNumeral } from '../engine/enums';
import { rockClassColor } from '../lib/colors';
import { BatchApplyDialog, SplitSegmentDialog } from './segments/dialogs.tsx';
import { finalIntegrityLevel } from '../engine/segmentFacts';

export function SegmentsView() {
  const segments = useApp((s) => s.segments);
  const config = useApp((s) => s.config);
  const boreholeId = useApp((s) => s.boreholeId);
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const project = useApp((s) => s.projects.find((p) => p.id === s.projectId) ?? null);
  const saveSegmentEdits = useApp((s) => s.saveSegmentEdits);
  const toast = useApp((s) => s.toast);
  const previewSegmentSplit = useApp((s) => s.previewSegmentSplit);
  const splitSegmentAt = useApp((s) => s.splitSegmentAt);
  const mergeSegmentsAt = useApp((s) => s.mergeSegmentsAt);

  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** 保存进行中：按钮变 pending，防止连点重复写库 */
  const [saving, setSaving] = useState(false);
  /** 拆段对话框：目标段、深度输入、只读预览、提交中 */
  const [splitId, setSplitId] = useState<number | null>(null);
  const [splitDepthText, setSplitDepthText] = useState('');
  const [splitPreview, setSplitPreview] = useState<SplitPreview | null>(null);
  const [splitBusy, setSplitBusy] = useState(false);

  // 切换钻孔时丢弃未保存编辑（编辑态按段 id 存，跨孔无意义）
  const [lastBorehole, setLastBorehole] = useState(boreholeId);
  if (lastBorehole !== boreholeId) {
    setLastBorehole(boreholeId);
    setEdits({});
    setSelected(new Set());
    setDirty(false);
  }

  /** 洞轴夹角自动值（孔级常量）：缺任一方位/倾角输入 → null（未定） */
  const caveThreshold = config.thresholds.caveAxisAngleThreshold;
  const autoCaveAngle = useMemo(
    () =>
      boreholeCaveAngle(
        borehole?.azimuth ?? null,
        borehole?.inclination_angle ?? null,
        project?.cave_axis_azimuth ?? null,
      ),
    [borehole, project],
  );

  /** 生效值 = 草稿覆盖库值；地下水/洞轴夹角选「自动」时按孔参回填 */
  const effective = useMemo(
    () =>
      segments.map((row) => {
        const e = edits[row.id] ?? {};
        const base = segmentF02(row);
        // 落库存原始覆盖值：地下水 0=自动、洞轴夹角 null=自动
        const gwRaw = e.groundwater ?? base.groundwater;
        const caveRaw = e.caveLt30 !== undefined ? e.caveLt30 : base.caveAxisAngleLessThan30;
        const autoGw = autoGroundwater(
          row.depth_end,
          borehole?.inclination_angle ?? null,
          borehole?.groundwater_depth ?? null,
        );
        const gwEffective =
          gwRaw !== GroundwaterCondition.NotSet
            ? gwRaw
            : autoGw == null
              ? GroundwaterCondition.NotSet
              : autoGw
                ? GroundwaterCondition.Wet
                : GroundwaterCondition.Dry;
        const caveEffective = caveRaw ?? (autoCaveAngle == null ? null : autoCaveAngle < caveThreshold);
        return {
          row,
          gwRaw,
          caveRaw,
          autoGw,
          // 完整程度的原值（草稿优先）：null＝没人工覆盖。回显看它，不看生效等级——
          // 与 gwRaw / caveRaw 同一套规矩，界面上才分得清「软件判的」与「人指定的」
          overrideRaw: (e.override !== undefined ? e.override : row.integrity_override) as IntegrityLevel | null,
          level: (e.override !== undefined ? e.override : finalIntegrityLevel(row)) as IntegrityLevel,
          f02: {
            rockType: e.rockType ?? base.rockType,
            structureType: e.structureType ?? base.structureType,
            hardnessLevel: e.hardness ?? base.hardnessLevel,
            homogeneity: e.homogeneity ?? base.homogeneity,
            groundwater: gwEffective,
            caveAxisAngleLessThan30: caveEffective,
          } satisfies SegmentF02,
        };
      }),
    [segments, edits, borehole, autoCaveAngle, caveThreshold],
  );

  /** 实时分类（纯函数，不落库） */
  const classification = useMemo(() => {
    const classifiable = effective.map((e) => ({
      depthStart: e.row.depth_start,
      depthEnd: e.row.depth_end,
      runs: [{ key: e.row.id }],
    }));
    const levels = new Map(effective.map((e) => [e.row.id, e.level]));
    const f02Map = new Map(effective.map((e) => [e.row.id, e.f02]));
    // 与 repos.ts 的批量重算同一份规则表（当前生效方案），否则"分段页看到的"与"重算写进库的"会分家
    return classifySegments(classifiable, levels, (seg) => f02Map.get(seg.runs[0].key)!, config.f02Rules);
  }, [effective, config.f02Rules]);

  const resultById = useMemo(
    () => new Map(classification.classifications.map((c) => [c.segmentKey, c])),
    [classification],
  );

  const classCounts = useMemo(() => {
    const counts = new Map<RockClass, number>();
    let unclassified = 0;
    for (const c of classification.classifications) {
      if (c.result.success) counts.set(c.result.rockClass, (counts.get(c.result.rockClass) ?? 0) + 1);
      else unclassified++;
    }
    return { counts, unclassified };
  }, [classification]);

  /** 草稿补丁：稳定引用是 memo 生效的前提，所以回调全部 useCallback */
  const patch = useCallback((id: number, patchEdit: Edit): void => {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patchEdit } }));
    setDirty(true);
  }, []);

  const discardRow = useCallback((id: number): void => {
    setEdits((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const toggleSelect = useCallback((id: number, checked: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // ───────────── 人工拆分 / 合并分段 ─────────────
  // 这两个操作会改变分段行的编号：草稿是按段 id 存的，所以必须先让用户处理未保存编辑，
  // 绝不能让手上一堆草稿静默指向已经不存在的段。
  // 回调必须长期稳定：行组件是 memo 过的，onSplit/onMergeWithNext 引用一变，
  // 整表每一行都会重渲染，虚拟化的收益就没了。所以状态一律从 ref 读，不写进依赖。
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const byDepthRef = useRef<SegmentRow[]>([]);

  const guardDraft = useCallback(async (): Promise<boolean> => {
    if (!dirtyRef.current) return true;
    return askConfirmAsync({
      title: '分段有未保存的修改',
      detail: '拆分与合并会改变分段行，当前未保存的参数编辑会丢失。\n想保留请先点「保存」（Ctrl+S）再操作。',
      confirmText: '丢弃草稿并继续',
      cancelText: '回去先保存',
      danger: true,
    });
  }, []);

  const openSplit = useCallback(
    async (id: number): Promise<void> => {
      if (!(await guardDraft())) return;
      const row = byDepthRef.current.find((s) => s.id === id) ?? null;
      setSplitId(id);
      // 默认给段中点，用户自己改；深度一律按 m
      setSplitDepthText(row == null ? '' : ((row.depth_start + row.depth_end) / 2).toFixed(2));
      setSplitPreview(null);
    },
    [guardDraft],
  );

  // 深度输入变化时只读预览两段结果（防抖 160ms，不必每敲一个字符查一次库）
  useEffect(() => {
    if (splitId == null) return;
    const depth = Number(splitDepthText);
    if (splitDepthText.trim() === '' || !Number.isFinite(depth)) {
      setSplitPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void previewSegmentSplit(splitId, depth).then((p) => {
        if (p != null) setSplitPreview(p);
      });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [splitId, splitDepthText, previewSegmentSplit]);

  const confirmSplit = useCallback(async (): Promise<void> => {
    if (splitId == null || splitBusy) return;
    if (splitPreview?.error != null) return; // 预览报错就不给提交
    setSplitBusy(true);
    try {
      if (await splitSegmentAt(splitId, Number(splitDepthText))) {
        setEdits({});
        setSelected(new Set());
        setDirty(false);
        setSplitId(null);
      }
    } finally {
      setSplitBusy(false);
    }
  }, [splitId, splitBusy, splitPreview, splitDepthText, splitSegmentAt]);

  const byDepth = useMemo(() => [...segments].sort((a, b) => a.depth_start - b.depth_start), [segments]);
  byDepthRef.current = byDepth;

  const mergeWithNext = useCallback(
    async (id: number): Promise<void> => {
      const list = byDepthRef.current;
      const i = list.findIndex((s) => s.id === id);
      if (i < 0) return;
      if (i + 1 >= list.length) {
        toast('info', '这已经是本孔最深的一段，没有下一段可合并。');
        return;
      }
      if (!(await guardDraft())) return;
      const a = list[i];
      const b = list[i + 1];
      const ok = await askConfirmAsync({
        title: `合并第 ${a.seq} 与第 ${b.seq} 段？`,
        detail:
          `${a.depth_start}–${a.depth_end} m 与 ${b.depth_start}–${b.depth_end} m 会并成一段。` +
          '\n只动分段边界，原始回次记录一个字都不改；两段的厚度与段数相加、RQD 按厚度加权。' +
          '\n若两段的人工覆盖等级不一致，会被拒绝（合并不能替你决定沿用哪个人工判定）。',
        confirmText: '合并',
        danger: false,
      });
      if (!ok) return;
      if (await mergeSegmentsAt([a.id, b.id])) {
        setEdits({});
        setSelected(new Set());
        setDirty(false);
      }
    },
    [guardDraft, mergeSegmentsAt, toast],
  );

  const mergeSelected = useCallback(async (): Promise<void> => {
    const list = byDepthRef.current;
    const ids = list.filter((s) => selectedRef.current.has(s.id)).map((s) => s.id);
    if (ids.length < 2) {
      toast('info', '先在左侧勾选两段或以上再合并。');
      return;
    }
    if (!(await guardDraft())) return;
    const first = list.find((s) => s.id === ids[0])!;
    const last = list.find((s) => s.id === ids[ids.length - 1])!;
    const ok = await askConfirmAsync({
      title: `合并勾选的 ${ids.length} 段？`,
      detail:
        `${first.depth_start}–${last.depth_end} m 范围内的 ${ids.length} 段会并成一段。` +
        '\n只动分段边界，原始回次记录不动；中间有深度空洞（没钻到/没记录）会被拒绝。',
      confirmText: '合并',
      danger: false,
    });
    if (!ok) return;
    if (await mergeSegmentsAt(ids)) {
      setEdits({});
      setSelected(new Set());
      setDirty(false);
    }
  }, [guardDraft, mergeSegmentsAt, toast]);

  // 右键「把本段参数应用到全部段」要读最新生效值：用 ref 拿当前 effective，
  // 回调本身才保持稳定（写成依赖 effective 的闭包会让每一行都因引用变化而重渲染）。
  const effectiveRef = useRef(effective);
  effectiveRef.current = effective;
  const applyRowToAll = useCallback((id: number): void => {
    const src = effectiveRef.current.find((e) => e.row.id === id);
    if (src == null) return;
    const all: Record<number, Edit> = {};
    for (const s of effectiveRef.current) {
      all[s.row.id] = {
        rockType: src.f02.rockType,
        structureType: src.f02.structureType,
        hardness: src.f02.hardnessLevel,
        homogeneity: src.f02.homogeneity,
        groundwater: src.gwRaw,
        caveLt30: src.caveRaw,
      };
    }
    setEdits(all);
    setDirty(true);
  }, []);

  async function save(): Promise<void> {
    // 只交输入字段：类别与依据由数据层的"保存并重算"现算落库（报告 D-02/D-03 的病根就在于
    // 谁都能替软件填一个类别）。界面上看到的分类结果是内存里同一套算法算的，保存后按库刷新，
    // 两边同口径。
    const writes: SegmentFieldWrite[] = effective.map(({ row, f02, gwRaw, caveRaw }) => {
      const e = edits[row.id];
      return {
        id: row.id,
        // 草稿明确改过覆盖 → 用草稿（null=恢复自动）；没改过 → 维持库存覆盖
        integrityOverride: e?.override !== undefined ? e.override : row.integrity_override,
        rockType: f02.rockType,
        structureType: f02.structureType,
        hardness: f02.hardnessLevel,
        homogeneity: f02.homogeneity,
        // 落库原始覆盖值（0/null=自动），生效值只进分类不落库
        groundwater: gwRaw,
        caveAngleLt30: caveRaw,
      };
    });
    setSaving(true);
    try {
      await saveSegmentEdits(writes);
      setDirty(false);
      toast('success', '分段参数与分类结果已保存');
    } catch (ex) {
      // 数据层的一致性断言（E_FIELD_CONSISTENCY）在这里落地成人话：不接住就是静默失败，
      // 用户会以为已经保存了。脏标记保持，改完可以直接再存一次。
      toast('error', `没有保存：${ex instanceof Error ? ex.message : String(ex)}（库未改动）`);
    } finally {
      setSaving(false);
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  // Ctrl+S 保存
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) void saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty]);

  const visible = onlyMissing ? effective.filter((e) => !resultById.get(e.row.id)?.result.success) : effective;

  // 长表虚拟化：700+ 段只渲染可视区 + 上下缓冲（行高从真实 DOM 量，缩放与字号档位自动跟随）
  const vscroll = useVirtualRows<HTMLDivElement>({ count: visible.length });
  const vwindow = vscroll.window;

  if (boreholeId == null) {
    return <EmptyState title="请先选择钻孔" hint="在左侧选择或新建一个钻孔后，这里可以录入围岩分类参数。" />;
  }
  if (segments.length === 0) {
    return (
      <EmptyState title="该钻孔还没有分段数据" hint="先导入 Excel 回次数据，软件会自动归并出完整性分段。">
        <Button variant="primary" onClick={() => goImport()}>
          去导入
        </Button>
      </EmptyState>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* 工具栏 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line bg-surface">
        <Button variant="primary" disabled={!dirty} pending={saving} title="Ctrl+S" onClick={() => void save()}>
          保存{saving ? '中…' : dirty ? ' •' : ''}
        </Button>
        <Button
          disabled={selected.size === 0}
          title="把一组参数批量应用到勾选的分段"
          onClick={() => setBatchOpen(true)}
        >
          批量应用{selected.size > 0 ? `（${selected.size}）` : ''}
        </Button>
        {/* 人工调整分段边界：合并走勾选，拆段走行右键菜单（拆分点必须指定在某一段里） */}
        <Button
          disabled={selected.size < 2}
          title="把勾选的相邻分段并成一段（只动分段边界，原始回次不改）"
          onClick={() => void mergeSelected()}
        >
          合并勾选{selected.size >= 2 ? `（${selected.size}）` : ''}
        </Button>
        <label className="flex items-center gap-1 text-[0.8125rem] text-slate-600 ml-1">
          <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
          只看未分类
        </label>
        <DevRenderCounter />
        <DevVirtualReadout rendered={vscroll.rendered} total={visible.length} />
        <div className="ml-auto flex items-center gap-1.5 text-xs">
          {[RockClass.I, RockClass.II, RockClass.III, RockClass.IV, RockClass.V].map((c) =>
            (classCounts.counts.get(c) ?? 0) > 0 ? (
              <span
                key={c}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-alt px-2 h-6"
              >
                <i className="size-2.5 rounded-full" style={{ backgroundColor: rockClassColor(c) }} />
                {rockClassNumeral(c)} {classCounts.counts.get(c)}
              </span>
            ) : null,
          )}
          {classCounts.unclassified > 0 && (
            <Flag tone="warn" title="这些段还缺表 F.0.2 需要的参数，暂时算不出围岩类别">
              未分类 {classCounts.unclassified}
            </Flag>
          )}
        </div>
      </div>

      {missingFieldsHint(classification) != null && (
        <Banner tone="warn" title={missingFieldsHint(classification) ?? ''}>
          补齐后分类实时重算，保存后写入。
        </Banner>
      )}

      {/* 分段表 */}
      <div className="flex-1 overflow-auto bg-surface" ref={vscroll.scrollRef}>
        <table className="rc-table rc-freeze3">
          <thead>
            <tr>
              <th className="w-8">
                <input
                  type="checkbox"
                  checked={visible.length > 0 && visible.every((e) => selected.has(e.row.id))}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? // 全选作用于过滤后的全部段，绝不能只取可视窗口里的那几条
                          new Set(
                            selectAllFilteredIds(
                              visible.map((v) => v.row.id),
                              vwindow,
                            ),
                          )
                        : new Set(),
                    )
                  }
                />
              </th>
              <th>段号</th>
              <th>深度 (m)</th>
              <th className="rc-num">厚(m)</th>
              <th className="rc-num">n</th>
              <th className="rc-num">S(cm)</th>
              <th className="rc-num">RQD(%)</th>
              <th>完整性</th>
              <th>岩质</th>
              <th>结构类型</th>
              <th>坚硬程度</th>
              <th>均一性</th>
              {/* 列头不再重复写「（自动）」：自动判级还是人工覆盖是**逐段**属性，不是整列属性，
                  真正的标记在单元格里；这里只用 title 说明默认口径，避免和单元格说两遍。 */}
              <th title="默认按水位埋深自动判有水/无水，可逐段覆盖">地下水</th>
              <th title="默认按洞轴夹角与阈值自动判定，可逐段覆盖">洞轴夹角&lt;30°</th>
              <th>围岩类别</th>
            </tr>
          </thead>
          <tbody>
            <VirtualSpacers padTop={vwindow.padTop} padBottom={0} />
            {visible.slice(vwindow.start, vwindow.end).map((v) => (
              <SegmentEditRow
                key={v.row.id}
                row={v.row}
                level={v.level}
                overrideRaw={v.overrideRaw}
                f02={v.f02}
                gwRaw={v.gwRaw}
                caveRaw={v.caveRaw}
                autoGw={v.autoGw}
                autoCaveAngle={autoCaveAngle}
                caveThreshold={caveThreshold}
                config={config}
                result={resultById.get(v.row.id)!}
                isDirty={edits[v.row.id] != null}
                isSelected={selected.has(v.row.id)}
                onPatch={patch}
                onApplyAll={applyRowToAll}
                onDiscard={discardRow}
                onToggleSelect={toggleSelect}
                // 直接传 useCallback 本体：内联箭头会让每一行的回调引用每次都变，
                // 虚拟化 + memo 的行级重渲染控制就白做了
                onSplit={openSplit}
                onMergeWithNext={mergeWithNext}
              />
            ))}
            <VirtualSpacers padTop={0} padBottom={vwindow.padBottom} />
          </tbody>
        </table>
      </div>

      <BatchApplyDialog
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        onApply={(edit) => {
          const next = { ...edits };
          for (const id of selected) next[id] = { ...next[id], ...edit };
          setEdits(next);
          setDirty(true);
          setBatchOpen(false);
          toast('info', `已应用到 ${selected.size} 段（未保存，Ctrl+S 保存）`);
        }}
      />

      <SplitSegmentDialog
        open={splitId != null}
        row={byDepth.find((s) => s.id === splitId) ?? null}
        depthText={splitDepthText}
        onDepthText={setSplitDepthText}
        preview={splitPreview}
        busy={splitBusy}
        onClose={() => setSplitId(null)}
        onConfirm={() => void confirmSplit()}
      />
    </div>
  );
}
