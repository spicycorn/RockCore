// 分段行上的事实：数据层与引擎侧（报表、剖面）共用的读法，唯一出处。
// 判级本身在 engine/integrity.ts 与 engine/classify.ts 里算，这里只读已经落在行上的结果。

import { IntegrityLevel } from './enums';

/** 带判级结果的分段行最小形状：数据层的 SegmentRow 与报表/剖面模型的输入都满足它 */
export interface IntegrityBearingRow {
  integrity_level: number;
  integrity_override: number | null;
}

/** 最终完整性等级：人工覆盖优先于自动判级。 */
export function finalIntegrityLevel(row: IntegrityBearingRow): IntegrityLevel {
  return (row.integrity_override ?? row.integrity_level) as IntegrityLevel;
}
