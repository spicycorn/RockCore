// 数值口径的唯一出处：导入解析、判级、聚合、出图都从这里取，不再各写一份
// （判据：node app/scripts/dup-scan.mjs 会把跨文件同名同体的函数点名）。

/** 四舍五入到指定位：先按位放大再取整，与既有聚合、出图口径一致。 */
export function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** 两位小数：报表与剖面模型的统一出图精度。 */
export function round2(value: number): number {
  return round(value, 2);
}

/**
 * 严格解析浮点数，与 C# `double.TryParse(NumberStyles.Float, InvariantCulture)` 对齐：
 * 接受可选符号、小数、指数；不接受千分位、内嵌空白与区域写法（"1,5" 一律算无效）。
 * 不是数字就返回 null，绝不静默变成 NaN 或 0。
 */
export function tryParseDouble(text: string): number | null {
  const s = text.trim();
  if (s.length === 0) return null;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}
