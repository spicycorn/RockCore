/**
 * 导入预览的逐行明细行（单孔预览与批量孔级明细共用同一份渲染）。
 * 单独成文件是为了让单孔对话框与批量对话框不互相 import（避免循环依赖）。
 * 这里只做展示格式化，不产生任何计算口径：数字全部来自引擎算好的 ImportRow。
 */

import { Badge } from './ui';
import { depthText, fragText, runNoText, spacingText, statusText, type ImportRow } from '../engine/excelImport';
import {
  RockHardnessLevel,
  RockStructureType,
  RockType,
  IntegrityLevel,
  integrityLevelLabel,
  rockHardnessLabel,
  rockStructureLabel,
  rockTypeLabel,
} from '../engine/enums';

const statusColor: Record<string, string> = { ok: '#4b9e5f', warning: '#d97706', blocked: '#dc2626' };

/** 选填三列的完整悬停文本 */
function paramTitle(row: ImportRow): string {
  const parts = [
    row.rockType !== RockType.NotSet ? `岩质：${rockTypeLabel[row.rockType]}` : null,
    row.structureType !== RockStructureType.NotSet ? `结构：${rockStructureLabel[row.structureType]}` : null,
    row.hardness !== RockHardnessLevel.NotSet ? `坚硬程度：${rockHardnessLabel[row.hardness]}` : null,
  ].filter((s): s is string => s != null);
  return parts.length > 0 ? parts.join('　') : '岩质/结构/坚硬程度未填（导入后可在分段编辑补录）';
}

export function PreviewRow({ row }: { row: ImportRow }) {
  return (
    <tr
      data-vrow="1"
      className={row.status === 'warning' ? 'rc-row-warning' : row.status === 'blocked' ? 'rc-row-blocked' : undefined}
    >
      <td>
        <span className="inline-flex items-center gap-1" style={{ color: statusColor[row.status] }}>
          {row.status === 'ok' ? '✓' : row.status === 'warning' ? '⚠' : '✕'} {statusText(row.status)}
        </span>
      </td>
      <td>{runNoText(row)}</td>
      <td className="rc-num">{depthText(row)}</td>
      <td className="rc-num">{row.runLengthM?.toFixed(3) ?? '—'}</td>
      <td className="rc-num">{row.runTotalLengthM?.toFixed(2) ?? '—'}</td>
      <td className="rc-num">{row.totalPieces}</td>
      <td className="rc-num">{spacingText(row.avgSpacingCm)}</td>
      <td className="rc-num">{row.rqd?.toFixed(2) ?? '—'}</td>
      <td className="rc-num">{row.recoveryPct?.toFixed(1) ?? '—'}</td>
      {/* 0 就是"未判级"，写成枚举名而不是裸 0：读代码的人不用先回忆 0 是什么档 */}
      <td>
        {row.level !== IntegrityLevel.Unknown ? <Badge color="#5b7fae">{integrityLevelLabel[row.level]}</Badge> : '—'}
      </td>
      <td className="whitespace-nowrap text-xs" title={paramTitle(row)}>
        {row.rockType !== RockType.NotSet ? rockTypeLabel[row.rockType] : ''}
        {row.structureType !== RockStructureType.NotSet &&
          `${row.rockType !== RockType.NotSet ? '·' : ''}${rockStructureLabel[row.structureType]}`}
        {row.hardness !== RockHardnessLevel.NotSet && `·${rockHardnessLabel[row.hardness]}`}
        {row.rockType === RockType.NotSet &&
          row.structureType === RockStructureType.NotSet &&
          row.hardness === RockHardnessLevel.NotSet &&
          '—'}
      </td>
      <td className="rc-num">{fragText(row)}</td>
      <td className="rc-num">{row.segmentNo > 0 ? row.segmentNo : '—'}</td>
      <td className="whitespace-normal text-xs text-slate-500">{row.messages.join('；')}</td>
    </tr>
  );
}
