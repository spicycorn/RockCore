// 分段页的两个对话框（拆分预览与批量套用）与拆分前后对照表：只负责问清参数，改库由分段页的动作做。

import { useEffect, useState } from 'react';
import { AppDialog, Button, Select } from '../../components/ui';
import { KEEP, opts, type Edit } from '../../lib/segmentEdit';
import { type SegmentRow, type SplitPreview } from '../../db';
import {
  GroundwaterCondition,
  RockHardnessLevel,
  RockHomogeneity,
  rockHomogeneityLabel,
  rockHardnessLabel,
  RockStructureType,
  rockStructureLabel,
  RockType,
  rockTypeLabel,
} from '../../engine/enums';

// ---------------------------------------------------------------------------
// 拆段对话框：先让人看到拆完这两段各自长什么样，再落库
// ---------------------------------------------------------------------------

export function SideTable({ label, side }: { label: string; side: SplitPreview['first'] }) {
  if (side == null) {
    return (
      <div className="flex-1 rounded border border-line bg-surface-sunken p-2 text-xs text-slate-400">
        {label}：深度不合法，暂时算不出来
      </div>
    );
  }
  const cell = (k: string, v: string): string => `${k} ${v}`;
  return (
    <div className="flex-1 rounded border border-line bg-surface-alt p-2">
      <div className="text-xs font-medium text-slate-600">{label}</div>
      <div className="mt-1 text-[0.8125rem] text-slate-700 tabular-nums">
        {side.depthStart}–{side.depthEnd} m
      </div>
      <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
        {cell('厚', `${side.thicknessM}m`)} · {cell('n', String(side.totalPieces))} · {cell('S', `${side.spacingCm}cm`)}{' '}
        · {cell('RQD', `${side.rqd}%`)} · {cell('回次', String(side.runCount))}
      </div>
    </div>
  );
}

export function SplitSegmentDialog({
  open,
  row,
  depthText,
  onDepthText,
  preview,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  row: SegmentRow | null;
  depthText: string;
  onDepthText: (v: string) => void;
  preview: SplitPreview | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const blocked = preview?.error != null || preview == null;
  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !busy) onClose();
      }}
      title={row == null ? '拆分段' : `拆分第 ${row.seq} 段（${row.depth_start}–${row.depth_end} m）`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" pending={busy} disabled={blocked} onClick={onConfirm}>
            {busy ? '正在拆分…' : '拆分并重算本孔'}
          </Button>
        </>
      }
    >
      <p className="text-xs text-slate-500 mb-2">
        拆分只改变「岩体段怎么划」，原始回次记录一个字都不改。两段的厚 / n / S / RQD 由原始回次现算，
        拆完会按当前判定表重算本孔的完整性与围岩类别（有人工覆盖的段：等级不动，类别与依据按它重算）。
      </p>
      <label className="flex items-center gap-2 text-[0.8125rem] text-slate-600">
        拆分深度（m）
        <input
          type="number"
          step="0.05"
          value={depthText}
          disabled={busy}
          onChange={(e) => onDepthText(e.target.value)}
          className="h-7 w-28 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
        />
        {row != null && (
          <span className="text-xs text-slate-400">
            可填 {row.depth_start}–{row.depth_end} 之间
          </span>
        )}
      </label>

      <div className="mt-3 flex gap-2">
        <SideTable label="前半段" side={preview?.first ?? null} />
        <SideTable label="后半段" side={preview?.second ?? null} />
      </div>

      {preview?.error != null && <div className="rc-notice rc-notice-block mt-3">{preview.error}</div>}
      {preview?.prorated.length ? (
        <div className="rc-notice rc-notice-warn mt-3">
          回次 {preview.prorated.join('、')} 跨过拆分点：它的段数与 RQD 只能按重叠长度比例摊到两段，
          这件事已写进这两段的溯源说明（设置页与段行的依据栏都能看到来源）。
        </div>
      ) : null}
      {row?.adjust_note != null && row.adjust_note !== '' && (
        <p className="mt-2 text-xs text-slate-400">该段既往人工调整记录：{row.adjust_note}</p>
      )}
    </AppDialog>
  );
}

// ---------------------------------------------------------------------------
// 批量应用
// ---------------------------------------------------------------------------

export function BatchApplyDialog({
  open,
  onClose,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  onApply: (edit: Edit) => void;
}) {
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) setForm({});
  }, [open]);

  const keep = { value: KEEP, label: '（不变）' };
  const set = (k: string) => (e: React.ChangeEvent<HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  const apply = (): void => {
    const edit: Edit = {};
    if (form.rockType != null && form.rockType !== KEEP) edit.rockType = Number(form.rockType) as RockType;
    if (form.structure != null && form.structure !== KEEP)
      edit.structureType = Number(form.structure) as RockStructureType;
    if (form.hardness != null && form.hardness !== KEEP) edit.hardness = Number(form.hardness) as RockHardnessLevel;
    if (form.homogeneity != null && form.homogeneity !== KEEP)
      edit.homogeneity = Number(form.homogeneity) as RockHomogeneity;
    if (form.groundwater != null && form.groundwater !== KEEP)
      edit.groundwater = Number(form.groundwater) as GroundwaterCondition;
    if (form.cave === 'yes') edit.caveLt30 = true;
    else if (form.cave === 'no') edit.caveLt30 = false;
    else if (form.cave === 'auto') edit.caveLt30 = null;
    onApply(edit);
  };

  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="批量应用参数到勾选分段"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={apply}>
            应用
          </Button>
        </>
      }
    >
      <p className="text-xs text-slate-500 mb-3">只修改选择了具体值的字段，「（不变）」的字段保持各段现状。</p>
      <div className="grid grid-cols-2 gap-3">
        <Select value={form.rockType ?? KEEP} onChange={set('rockType')} options={[keep, ...opts(rockTypeLabel)]} />
        <Select
          value={form.structure ?? KEEP}
          onChange={set('structure')}
          options={[keep, ...opts(rockStructureLabel)]}
        />
        <Select value={form.hardness ?? KEEP} onChange={set('hardness')} options={[keep, ...opts(rockHardnessLabel)]} />
        <Select
          value={form.homogeneity ?? KEEP}
          onChange={set('homogeneity')}
          options={[keep, ...opts(rockHomogeneityLabel)]}
        />
        <Select
          value={form.groundwater ?? KEEP}
          onChange={set('groundwater')}
          options={[
            keep,
            { value: '0', label: '地下水：自动（按水位）' },
            { value: '1', label: '地下水：覆盖无水' },
            { value: '3', label: '地下水：覆盖有水' },
          ]}
        />
        <Select
          value={form.cave ?? KEEP}
          onChange={set('cave')}
          options={[
            { value: KEEP, label: '洞轴夹角（不变）' },
            { value: 'auto', label: '洞轴夹角<30°：自动' },
            { value: 'yes', label: '洞轴夹角<30°：覆盖是' },
            { value: 'no', label: '洞轴夹角<30°：覆盖否' },
          ]}
        />
      </div>
    </AppDialog>
  );
}
