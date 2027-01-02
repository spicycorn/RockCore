/**
 * 钻孔轴线几何计算。
 *  - 天顶角（钻探口径）：0°=竖直向下、90°=水平、>90°=仰孔；
 *    数据库内部仍存倾角（水平=0、竖直向下=90、负值=仰孔），仅 UI 以天顶角呈现。
 *  - 洞轴线夹角：孔轴线与洞轴线（水平线）的空间两线夹角，取锐角（0–90°）；
 *    竖直孔对任意水平洞轴线恒为 90°。
 *  - 地下水自动判定：段底铅垂深度（沿孔深 × sin倾角）≥ 水位埋深 ⇒ 有水。
 */

const DEG = Math.PI / 180;

/** 倾角（内部存储口径）→ 天顶角（钻探口径） */
export function inclinationToZenith(inclination: number): number {
  return 90 - inclination;
}

/** 天顶角（钻探口径）→ 倾角（内部存储口径） */
export function zenithToInclination(zenith: number): number {
  return 90 - zenith;
}

/**
 * 孔轴线与洞轴线夹角（度，锐角 0–90）。
 * 推导：孔轴线单位向量（东,北,天）= (sinA₁·cosα, cosA₁·cosα, −sinα)，
 * 洞轴线水平 = (sinA₂, cosA₂, 0)，两向量点积 = cosα·cos(A₁−A₂)，
 * 取 |·| 得锐角：θ = arccos|cosα·cos(A₁−A₂)|。
 * 任一输入缺失返回 null（未定，回退人工）。
 */
export function boreholeCaveAngle(
  azimuth: number | null,
  inclination: number | null,
  caveAxisAzimuth: number | null,
): number | null {
  if (azimuth == null || inclination == null || caveAxisAzimuth == null) return null;
  const cos = Math.abs(Math.cos(inclination * DEG) * Math.cos((azimuth - caveAxisAzimuth) * DEG));
  return Math.acos(Math.min(1, cos)) / DEG;
}

/**
 * 地下水自动判定：段底铅垂深度 ≥ 水位埋深 ⇒ 有水。
 * 倾角未填按竖直向下处理（与出图口径一致）；仰孔/水平孔（倾角 ≤ 0）恒无水；
 * 水位埋深缺失返回 null（未定，回退人工）。
 */
export function autoGroundwater(
  depthEndM: number,
  inclination: number | null,
  groundwaterDepthM: number | null,
): boolean | null {
  if (groundwaterDepthM == null) return null;
  const inc = inclination ?? 90;
  if (inc <= 0) return false;
  return depthEndM * Math.sin(inc * DEG) >= groundwaterDepthM;
}
