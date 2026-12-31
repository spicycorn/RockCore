// 柱状图画布的颜色与字体常量，外加罗马数字→围岩类别的小换算（都不含 JSX）。

import { RockClass, rockClassNumeral } from '../../engine/enums';

/** 毫米 → CSS 像素（96dpi 基准）。缩放只在像素上动，mm 坐标一律不变。 */
export const PX_PER_MM = 96 / 25.4;

export const FONT = "'Microsoft YaHei','Noto Sans SC',system-ui,sans-serif";

export const INK = '#1f2937';

export const INK_SOFT = '#64748b';

export const LINE = '#94a3b8';

export const GAP_FILL = '#eef2f6';

export const GAP_LINE = '#9aa7b4';

/** 罗马数字回推类别（图例按类别上色，避免在模型里塞颜色） */
export function romanToClass(numeral: string): RockClass {
  const found = ([RockClass.I, RockClass.II, RockClass.III, RockClass.IV, RockClass.V] as RockClass[]).find(
    (c) => rockClassNumeral(c) === numeral,
  );
  return found ?? RockClass.III;
}
