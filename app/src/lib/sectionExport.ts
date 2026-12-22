/**
 * 剖面图的「装配 → 成图 → 写盘」共用出口。
 *
 * 为什么存在：DXF 的孔/分层装配、SVG 序列化、PNG 栅格化原先都长在 `SectionView.tsx` 里，
 * 界面能用而外部（MCP）用不了，只能另写一份——那会出现"屏幕上一张剖面、导出去另一张"。
 * 现在两边都调这里，**只有这里一份**。
 *
 * 铁律不变：SVG/PNG 取的是**屏幕上真实渲染出来的那个节点**（所见即所导出）；
 * DXF 才是重新装配的矢量实体（它本来就是给 CAD 用的独立产物）。
 */
import { buildSectionDxf, sectionBandLayer, type DxfSectionHole } from '../engine/dxfExport';
import { buildSectionModel } from '../engine/sectionModel';
import { writeFileBytes } from './tauri';

/** 剖面模型（口径全在 engine/sectionModel，这里只借用它的产物类型，不重新算任何东西） */
export type SectionModel = ReturnType<typeof buildSectionModel>;

/** 把剖面模型装配成 DXF 的孔与分层（层名、GAP 判定、标签拼接口径与原视图完全一致） */
export function sectionDxfHoles(model: SectionModel): DxfSectionHole[] {
  return model.holes.map((h) => ({
    number: h.number,
    stationM: h.stationM,
    orificeElevation: h.elevationM,
    totalDepthM: h.totalDepthM,
    truncated: h.truncated,
    offsetM: h.offsetM,
    bands: h.bands.map((b) => ({
      depthTopM: b.depthTopM,
      depthBottomM: b.depthBottomM,
      layer: b.kind === 'unrecorded' ? 'GAP' : sectionBandLayer(b.classKey),
      label: `${b.classLabel}${b.kind === 'segment' ? ` / ${b.integrityLabel}${b.overridden ? '（人工）' : ''}` : ''}`,
      gap: b.kind === 'unrecorded',
    })),
  }));
}

/**
 * 生成剖面 DXF 文本。
 * `withDatum=false` 对应界面上"基准高程输入框留空"的那种情形：不写基准高程，
 * 由 CAD 自己按图面原点处理。
 */
export function buildSectionDxfText(
  model: SectionModel,
  opts: { withDatum: boolean; projectName?: string | null },
): string {
  const holes = sectionDxfHoles(model);
  return buildSectionDxf(holes, {
    datumElevationM: opts.withDatum ? model.datum.elevationM : undefined,
    title: `${opts.projectName ?? ''} ${model.line.name} 剖面图（里程×高程）`.trim(),
    boundaries: model.boundaries
      .filter((b) => b.points.length >= 2)
      .map((b) => ({ kind: b.kind, points: b.points.map((p) => ({ x: p.x, y: p.y })), note: b.note })),
    notes: model.notes,
  });
}

/** 取屏幕上真实渲染的那个 SVG 节点并序列化成独立文件；没渲染出来返回 null（调用方必须报错，别写空文件） */
export function serializeSectionSvg(root: SVGSVGElement | null): string | null {
  if (root == null) return null;
  const clone = root.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('style', 'font-family:"Microsoft YaHei",sans-serif');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

/** SVG 文本按 dpi 栅格化成 PNG 字节（CSS 像素尺寸 × dpi/96） */
export async function rasterizeSvg(svgText: string, cssW: number, cssH: number, dpi: number): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = (): void => resolve(el);
      el.onerror = (): void => reject(new Error('SVG 转位图失败'));
      el.src = url;
    });
    const k = Math.max(1, dpi) / 96;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(cssW * k));
    canvas.height = Math.max(1, Math.round(cssH * k));
    const ctx = canvas.getContext('2d');
    if (ctx == null) throw new Error('画布上下文不可用');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve): void => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (blob == null) throw new Error('PNG 编码失败');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 写成剖面 SVG（取屏幕上那个节点） */
export async function writeSectionSvg(path: string, root: SVGSVGElement | null): Promise<{ bytes: number }> {
  const xml = serializeSectionSvg(root);
  if (xml == null) throw new Error('画布还没渲染出来，导出不了');
  const bytes = new TextEncoder().encode(xml);
  await writeFileBytes(path, bytes);
  return { bytes: bytes.byteLength };
}

/** 写成剖面 PNG（同样取屏幕上那个节点） */
export async function writeSectionPng(
  path: string,
  root: SVGSVGElement | null,
  size: { w: number; h: number },
  dpi: number,
): Promise<{ bytes: number; dpi: number }> {
  const xml = serializeSectionSvg(root);
  if (xml == null) throw new Error('画布还没渲染出来，导出不了');
  const bytes = await rasterizeSvg(xml, size.w, size.h, dpi);
  await writeFileBytes(path, bytes);
  return { bytes: bytes.byteLength, dpi };
}

/** 写成剖面 DXF */
export async function writeSectionDxf(
  path: string,
  model: SectionModel,
  opts: { withDatum: boolean; projectName?: string | null },
): Promise<{ bytes: number; holes: number; boundaries: number }> {
  const text = buildSectionDxfText(model, opts);
  const bytes = new TextEncoder().encode(text);
  await writeFileBytes(path, bytes);
  return { bytes: bytes.byteLength, holes: model.holes.length, boundaries: model.boundaries.length };
}

/**
 * **剖面场景登记槽**：DXF 可以凭模型重新装配，但 SVG/PNG 必须是屏幕上正在显示的那张图，
 * 所以视图挂载时把「当前节点 + 当前模型 + 当前图面尺寸」登记进来，卸载时注销。
 * 没登记（人不在剖面界面）时外部拿到 null，必须报明确错误。
 */
export type SectionScene = {
  svg: () => SVGSVGElement | null;
  model: () => SectionModel;
  /** 图面 CSS 像素尺寸，决定 PNG 的实际像素 */
  size: () => { w: number; h: number };
};

let scene: SectionScene | null = null;

export function registerSectionScene(s: SectionScene): () => void {
  scene = s;
  return () => {
    // 只注销自己：新视图接管后不能被旧视图的卸载回调清掉
    if (scene === s) scene = null;
  };
}

export function sectionScene(): SectionScene | null {
  return scene;
}
