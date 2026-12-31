/**
 * 成果表口径：段行 → 表格/导出用的行文本与表头。
 * 界面表格、界面导出、MCP 导出都从这里取，绝不写第二份（两份迟早分家）。
 * 之所以从 StatsView 里拿出来：组件文件只导出组件，React 的热更新才不降级。
 */
import { effectiveF02, type BoreholeRow, type ProjectRow, type SegmentRow } from '../db';
import { finalIntegrityLevel } from '../engine/segmentFacts';
import {
  groundwaterLabel,
  integrityLevelLabel,
  rockClassText,
  rockHardnessLabel,
  rockHomogeneityLabel,
  rockStructureLabel,
  rockTypeLabel,
  RockClass,
} from '../engine/enums';

function caveText(v: boolean | null): string {
  return v == null ? '未定' : v ? '是' : '否';
}

/** 成果表行（导出与表格共用一套口径；地下水/洞轴夹角按孔参自动判定后落表） */
export function exportRows(
  segments: readonly SegmentRow[],
  boreholeOf: (id: number) => BoreholeRow | null,
  project: ProjectRow | null,
  caveAngleThreshold: number,
  withHoleNumber: boolean,
): string[][] {
  return segments.map((s) => {
    const b = boreholeOf(s.borehole_id);
    const f02 = effectiveF02(s, b, project, caveAngleThreshold);
    const row = [
      String(s.seq),
      s.depth_start.toFixed(2),
      s.depth_end.toFixed(2),
      s.thickness_m.toFixed(2),
      String(s.total_pieces),
      s.spacing_cm.toFixed(2),
      s.rqd.toFixed(2),
      integrityLevelLabel[finalIntegrityLevel(s)],
      rockTypeLabel[f02.rockType],
      rockStructureLabel[f02.structureType],
      rockHardnessLabel[f02.hardnessLevel],
      rockHomogeneityLabel[f02.homogeneity],
      groundwaterLabel[f02.groundwater],
      caveText(f02.caveAxisAngleLessThan30),
      s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass),
      s.basis ?? '',
    ];
    // 项目范围必须能看出每一行属于哪个孔，否则导出去就是几百行无主数据
    return withHoleNumber ? [b?.number ?? `#${s.borehole_id}`, ...row] : row;
  });
}

export const EXPORT_HEADERS = [
  '段号',
  '顶深(m)',
  '底深(m)',
  '厚度(m)',
  '回次段数n',
  '平均间距S(cm)',
  'RQD(%)',
  '完整性',
  '岩质',
  '结构类型',
  '坚硬程度',
  '均一性',
  '地下水',
  '洞轴夹角<30°',
  '围岩类别',
  '分类依据',
];
