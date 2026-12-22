/**
 * 三维视图导出的共用写出层。
 *
 * 为什么存在：DXF 写盘与"取当前帧写 PNG"原先长在 `Borehole3DView.tsx` 里，
 * 界面能用而外部（MCP）用不了，只能另写一份——那会出现"屏幕上是这个模型、导出去是另一个"。
 *
 * 分工是有意的：
 * - **孔 → DXF 层的装配留在视图里**，因为仓库守卫（`engine/__tests__/repoTextGuards.test.ts`）
 *   要求三维页必须自己 import 并调用引擎的 `sectionBandLayer`，保证层名只有一个真源；
 *   装配结果通过下面的场景槽交出来，界面与 MCP 用的就是同一次装配，不存在第二份映射。
 * - **PNG 取的是当前画面**（三维＝当前帧、平面＝平面图实例），这些对象只有视图手里有。
 */
import { buildDxf, type DxfBorehole } from '../engine/dxfExport';
import { writeFileBytes } from './tauri';

/** 写成三维钻孔 DXF（R2007，含 3D 模型 + 2D 剖面）。`holes` 由视图装配，本函数不重复映射 */
export async function writeBorehole3dDxf(
  path: string,
  holes: readonly DxfBorehole[],
  caveAxisAzimuth: number | null,
): Promise<{ bytes: number; holes: number }> {
  if (holes.length === 0) throw new Error('当前没有可导出的钻孔模型（先在三维界面里加载孔）');
  const text = buildDxf([...holes], { caveAxisAzimuth });
  const bytes = new TextEncoder().encode(text);
  await writeFileBytes(path, bytes);
  return { bytes: bytes.byteLength, holes: holes.length };
}

/** 写成 PNG 文件（字节由调用方从当前画面取，见 `borehole3dScene`） */
export async function writeBorehole3dPng(path: string, bytes: Uint8Array | null): Promise<{ bytes: number }> {
  if (bytes == null || bytes.byteLength === 0) throw new Error('当前画面还没渲染出来，取不到图');
  await writeFileBytes(path, bytes);
  return { bytes: bytes.byteLength };
}

/**
 * **三维场景登记槽**：视图挂载时把「当前 DXF 装配结果 + 当前帧 + 默认文件名」登记进来，
 * 卸载时注销且只注销自己。没登记（人不在三维界面）时外部必须拿到明确错误，不能生成空文件。
 */
export type Borehole3dScene = {
  /** 当前加载孔的 DXF 装配结果（装配口径在视图里，与界面上「导出 DXF」按钮同一次实现） */
  dxfHoles: () => DxfBorehole[];
  /** 当前画面的 PNG 字节：三维＝当前帧，平面＝平面图实例导出 */
  pngBytes: () => Uint8Array | null;
  /** 当前模式与孔集合下的默认文件名（与界面上的另存为同一口径） */
  fileName: (kind: 'png' | 'dxf') => string;
};

let scene: Borehole3dScene | null = null;

export function registerBorehole3dScene(s: Borehole3dScene): () => void {
  scene = s;
  return () => {
    if (scene === s) scene = null;
  };
}

export function borehole3dScene(): Borehole3dScene | null {
  return scene;
}
