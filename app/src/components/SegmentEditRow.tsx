/**
 * 分段与围岩分类的单行编辑组件。
 *
 * 为什么要抽：分段页一次编辑只该让**那一行**重画。整表按标尺有 700+ 行、每行 6 个下拉，
 * 只要行 JSX 在父组件里内联，任意一次编辑都会把整表重建一遍，滚动就掉帧。
 * 基线显示 732 段全量重判级 + 重分类只有 1.6ms，**判定计算不是成本**，
 * 成本在渲染，所以这里只收敛渲染，不改任何判定口径与数值。
 */

import { memo, useEffect, useRef } from 'react';
import clsx from 'clsx';
import { Select, showContextMenu, bumpRenderCounter } from './ui';
import type { SegmentRow } from '../db';
import { hardnessOptions, KEEP, opts, type Edit } from '../lib/segmentEdit';
import { availableStructures, type RockSpecificationConfig } from '../engine/config';
import { classificationDisplayText, type SegmentClassification, type SegmentF02 } from '../engine/classify';
import { segmentRowChanged, type SegmentRenderKey } from '../engine/perfUtils';
import {
  GroundwaterCondition,
  IntegrityLevel,
  integrityLevelLabel,
  RockClass,
  rockClassNumeral,
  RockHardnessLevel,
  RockHomogeneity,
  rockHomogeneityLabel,
  RockStructureType,
  rockStructureLabel,
  RockType,
  rockTypeLabel,
} from '../engine/enums';
import { rockClassColor, textOn } from '../lib/colors';

export interface SegmentEditRowProps {
  /** 库里的段行：同一次加载内引用稳定，可直接比引用 */
  row: SegmentRow;
  level: IntegrityLevel;
  /** 完整程度的原值（null＝没人工覆盖）：下拉回显只看它，不看生效等级 */
  overrideRaw: IntegrityLevel | null;
  /** 生效的 F.0.2 参数（每次重算都新建对象 → 只能按字段比） */
  f02: SegmentF02;
  /** 地下水/洞轴夹角的「落库原值」（0 / null = 自动），与生效值分开显示与保存 */
  gwRaw: GroundwaterCondition;
  caveRaw: boolean | null;
  autoGw: boolean | null;
  autoCaveAngle: number | null;
  caveThreshold: number;
  config: RockSpecificationConfig;
  result: SegmentClassification;
  isDirty: boolean;
  isSelected: boolean;
  onPatch: (id: number, edit: Edit) => void;
  onApplyAll: (id: number) => void;
  onDiscard: (id: number) => void;
  onToggleSelect: (id: number, checked: boolean) => void;
  /** 右键「拆段…」：只动分段边界，原始回次不改 */
  // 拆合本身是异步的（要写库再刷新）。类型里明确允许返回 Promise，
  // 是为了让 SegmentsView 能把 useCallback 本体直接传进来——包一层内联箭头会让
  // 每一行的回调引用每次都变，虚拟化 + memo 的行级重渲染控制就白做了。
  onSplit: (id: number) => void | Promise<void>;
  /** 右键「与下一段合并」 */
  onMergeWithNext: (id: number) => void | Promise<void>;
}

/**
 * props → 渲染关键字段。比较逻辑本身放在 engine/perfUtils.ts 的纯函数里，
 * 因为 vitest 只收 .ts 用例：这样「改一格只重渲染那一行」能被用例锁死，
 * 而不是只能靠人眼在界面上看。
 */
function renderKey(p: SegmentEditRowProps): SegmentRenderKey {
  return {
    rowRef: p.row,
    level: p.level,
    overrideRaw: p.overrideRaw,
    gwRaw: p.gwRaw,
    caveRaw: p.caveRaw,
    autoGw: p.autoGw,
    autoCaveAngle: p.autoCaveAngle,
    caveThreshold: p.caveThreshold,
    configRef: p.config,
    isDirty: p.isDirty,
    isSelected: p.isSelected,
    // 回调引用必须真比：父组件一旦丢掉 useCallback，行组件若跳过重渲染就会留着旧闭包，
    // 点了就用错数据。这里带主写入口，其余三个在下面单独比。
    handlersRef: p.onPatch,
    rockType: p.f02.rockType,
    structureType: p.f02.structureType,
    hardness: p.f02.hardnessLevel,
    homogeneity: p.f02.homogeneity,
    groundwater: p.f02.groundwater,
    caveAxis: p.f02.caveAxisAngleLessThan30,
    success: p.result.result.success,
    // 未分类时结论里的类别没有意义（引擎会给个占位值），不参与比较
    rockClass: p.result.result.success ? p.result.result.rockClass : null,
    basis: p.result.result.basis,
  };
}

function sameRowProps(a: SegmentEditRowProps, b: SegmentEditRowProps): boolean {
  return (
    a.onPatch === b.onPatch &&
    a.onApplyAll === b.onApplyAll &&
    a.onDiscard === b.onDiscard &&
    a.onToggleSelect === b.onToggleSelect &&
    // 两个新回调也比引用：丢了 useCallback 就会留着旧闭包，点了拆错段
    a.onSplit === b.onSplit &&
    a.onMergeWithNext === b.onMergeWithNext &&
    !segmentRowChanged(renderKey(a), renderKey(b))
  );
}

function SegmentEditRowBase({
  row,
  level,
  overrideRaw,
  f02,
  gwRaw,
  caveRaw,
  autoGw,
  autoCaveAngle,
  caveThreshold,
  config,
  result: c,
  isDirty,
  isSelected,
  onPatch,
  onApplyAll,
  onDiscard,
  onToggleSelect,
  onSplit,
  onMergeWithNext,
}: SegmentEditRowProps) {
  // 开发模式的渲染计数：证明「改一格只重渲染那一行」。首帧不计，只数重渲染；
  // bumpRenderCounter 在生产构建里是空函数（见 ui.tsx 的 DEV 判定），不产生订阅与状态更新。
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    bumpRenderCounter();
  });

  const structOptions = availableStructures(config, f02.rockType, level).map((s) => ({
    value: String(s),
    label: rockStructureLabel[s],
  }));
  if (
    f02.structureType !== RockStructureType.NotSet &&
    !structOptions.some((o) => o.value === String(f02.structureType))
  ) {
    structOptions.push({ value: String(f02.structureType), label: rockStructureLabel[f02.structureType] });
  }

  return (
    <tr
      data-vrow="1"
      className={clsx(!c.result.success && 'rc-row-warning', isDirty && 'rc-row-selected')}
      onContextMenu={(e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          {
            label: '把本段参数应用到全部段',
            disabled: f02.rockType === RockType.NotSet,
            action: () => onApplyAll(row.id),
          },
          {
            label: '放弃本段未保存修改',
            disabled: !isDirty,
            action: () => onDiscard(row.id),
          },
          // 人工调整分段边界：这是"解释层"的操作，原始记录一律不动
          { sep: true },
          // 菜单项的 action 是同步语义，这里显式不等待；失败在 SegmentsView 内部已有 toast 与进度收尾
          {
            label: '拆段…（只动分段边界）',
            action: (): void => {
              void onSplit(row.id);
            },
          },
          {
            label: '与下一段合并',
            action: (): void => {
              void onMergeWithNext(row.id);
            },
          },
        ]);
      }}
    >
      <td>
        <input type="checkbox" checked={isSelected} onChange={(e) => onToggleSelect(row.id, e.target.checked)} />
      </td>
      <td>{row.seq}</td>
      <td className="rc-num">
        {row.depth_start.toFixed(2)} – {row.depth_end.toFixed(2)}
      </td>
      <td className="rc-num">{row.thickness_m.toFixed(2)}</td>
      <td className="rc-num">{row.total_pieces}</td>
      <td className="rc-num">{row.spacing_cm.toFixed(2)}</td>
      <td className="rc-num">{row.rqd.toFixed(2)}</td>
      <td>
        <Select
          className="h-6 text-xs"
          value={overrideRaw == null ? 'auto' : String(overrideRaw)}
          onChange={(e) =>
            onPatch(row.id, {
              override: e.target.value === 'auto' ? null : (Number(e.target.value) as IntegrityLevel),
            })
          }
          options={[
            { value: 'auto', label: `自动：${integrityLevelLabel[row.integrity_level as IntegrityLevel]}` },
            ...(
              [
                IntegrityLevel.Intact,
                IntegrityLevel.RelativelyIntact,
                IntegrityLevel.Poor,
                IntegrityLevel.RelativelyBroken,
                IntegrityLevel.Broken,
              ] as IntegrityLevel[]
            ).map((l) => ({ value: String(l), label: `覆盖：${integrityLevelLabel[l]}` })),
          ]}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.rockType === RockType.NotSet && 'border-amber-400')}
          value={String(f02.rockType)}
          onChange={(e) => onPatch(row.id, { rockType: Number(e.target.value) as RockType })}
          options={opts(rockTypeLabel, '未选')}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.structureType === RockStructureType.NotSet && 'border-amber-400')}
          value={String(f02.structureType)}
          onChange={(e) => onPatch(row.id, { structureType: Number(e.target.value) as RockStructureType })}
          options={[{ value: KEEP, label: '未选' }, ...structOptions]}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.hardnessLevel === RockHardnessLevel.NotSet && 'border-amber-400')}
          value={String(f02.hardnessLevel)}
          onChange={(e) => onPatch(row.id, { hardness: Number(e.target.value) as RockHardnessLevel })}
          options={hardnessOptions(f02.rockType, f02.hardnessLevel)}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.homogeneity === RockHomogeneity.NotSet && 'border-amber-400')}
          value={String(f02.homogeneity)}
          onChange={(e) => onPatch(row.id, { homogeneity: Number(e.target.value) as RockHomogeneity })}
          options={opts(rockHomogeneityLabel, '未选')}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.groundwater === GroundwaterCondition.NotSet && 'border-amber-400')}
          value={String(gwRaw)}
          onChange={(e) => onPatch(row.id, { groundwater: Number(e.target.value) as GroundwaterCondition })}
          options={[
            {
              value: '0',
              label: autoGw == null ? '自动（未填水位埋深）' : `自动：${autoGw ? '有水' : '无水'}`,
            },
            { value: '1', label: '覆盖：无水' },
            { value: '3', label: '覆盖：有水' },
          ]}
        />
      </td>
      <td>
        <Select
          className={clsx('h-6 text-xs', f02.caveAxisAngleLessThan30 == null && 'border-amber-400')}
          value={caveRaw == null ? 'auto' : caveRaw ? 'yes' : 'no'}
          onChange={(e) => onPatch(row.id, { caveLt30: e.target.value === 'auto' ? null : e.target.value === 'yes' })}
          options={[
            {
              value: 'auto',
              label:
                autoCaveAngle == null
                  ? '自动（缺孔向/洞轴方位）'
                  : `自动：${autoCaveAngle.toFixed(0)}° ${autoCaveAngle < caveThreshold ? '<' + caveThreshold : '≥' + caveThreshold}`,
            },
            { value: 'yes', label: `覆盖：<${caveThreshold}°` },
            { value: 'no', label: `覆盖：≥${caveThreshold}°` },
          ]}
        />
      </td>
      <td
        title={
          (c.result.success ? c.result.basis : `未分类：${c.result.basis}`) +
          (row.f02_profile != null ? `\n判定方案：${row.f02_profile}` : '\n判定方案：未记录（本条判于方案功能之前）')
        }
      >
        {c.result.success ? (
          <span
            className="inline-flex items-center rounded px-2 h-[20px] text-[0.75rem] font-semibold"
            style={{
              backgroundColor: rockClassColor(c.result.rockClass),
              color: textOn(rockClassColor(c.result.rockClass)),
            }}
          >
            {rockClassNumeral(c.result.rockClass as RockClass)} 类
          </span>
        ) : (
          <span className="text-xs text-amber-700">{classificationDisplayText(c)}</span>
        )}
        {row.f02_profile != null && row.f02_profile !== config.f02Rules.name && (
          // 库里存的类别是旧方案判出来的：只做提示，绝不在这里偷偷改数据（要改就明说：一键重算）
          <div
            className="text-[0.75rem] leading-4 text-amber-700"
            title="库里这条的类别是这套方案判的，与当前生效方案不同"
          >
            旧方案：{row.f02_profile}
          </div>
        )}
      </td>
    </tr>
  );
}

/** memo + 字段级比较：一次编辑只有那一行会真正重画 */
export const SegmentEditRow = memo(SegmentEditRowBase, sameRowProps);
