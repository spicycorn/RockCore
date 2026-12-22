/**
 * 柱状图的「取页 → 成图 → 写盘」共用出口。
 *
 * 为什么存在：`assembleSvg` / `rasterizePage` 原先长在 `ColumnChartView.tsx` 里，
 * 界面能用、外部（MCP）用不了，只能另写一份——那会出现"屏幕上一套图、导出去另一套图"。
 * 现在两边都调这里，**只有这里一份**绘制后处理代码。
 *
 * 铁律不变：页面节点必须来自**屏幕上真实渲染出来的那几页**（所见即所导出），
 * 这里绝不重新画一份"应该长这样"的图。
 */
import { columnChartPageFileName, paperPixelSize } from '../engine/columnModel';
import { writeFileBytes } from './tauri';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 复制一页并改成"独立成图"：去掉屏幕专用的类与像素尺寸，只留 mm 坐标与内联样式 */
function clonePage(el: SVGSVGElement, widthAttr: string, heightAttr: string): SVGSVGElement {
  const c = el.cloneNode(true) as SVGSVGElement;
  for (const attr of ['class', 'style', 'role', 'aria-label']) c.removeAttribute(attr);
  if (widthAttr !== '') c.setAttribute('width', widthAttr);
  if (heightAttr !== '') c.setAttribute('height', heightAttr);
  return c;
}

/** 多页竖排成一张矢量图：每页仍是完整纸张，页与页之间不留空隙 */
export function assembleSvg(pages: readonly SVGSVGElement[], wMm: number, hMm: number): string {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', `${wMm}mm`);
  root.setAttribute('height', `${hMm * pages.length}mm`);
  root.setAttribute('viewBox', `0 0 ${wMm} ${hMm * pages.length}`);
  pages.forEach((el, i) => {
    const one = clonePage(el, '', '');
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('transform', `translate(0 ${i * hMm})`);
    while (one.firstChild != null) g.appendChild(one.firstChild);
    root.appendChild(g);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = (): void => resolve(img);
    img.onerror = (): void => reject(new Error('图面转位图失败'));
    img.src = src;
  });
}

/** 单页转位图：先把 SVG 当图片解码，再按目标像素尺寸铺满画布（画布底色先刷白） */
export async function rasterizePage(el: SVGSVGElement, wMm: number, hMm: number, dpi: number): Promise<Uint8Array> {
  const px = paperPixelSize(wMm, hMm, dpi);
  const one = clonePage(el, String(px.w), String(px.h));
  const xml = new XMLSerializer().serializeToString(one);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = px.w;
    canvas.height = px.h;
    const ctx = canvas.getContext('2d');
    if (ctx == null) throw new Error('浏览器没有提供 2D 画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px.w, px.h);
    ctx.drawImage(img, 0, 0, px.w, px.h);
    const blob = await new Promise<Blob | null>((resolve): void => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (blob == null) throw new Error('PNG 编码失败');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 写成一张多页 SVG，返回页数与字节数（界面与 MCP 都用它） */
export async function writeColumnChartSvg(
  path: string,
  pages: readonly SVGSVGElement[],
  paper: { wMm: number; hMm: number },
): Promise<{ pages: number; bytes: number }> {
  const text = assembleSvg(pages, paper.wMm, paper.hMm);
  const bytes = new TextEncoder().encode(text);
  await writeFileBytes(path, bytes);
  return { pages: pages.length, bytes: bytes.byteLength };
}

/**
 * 逐页写成 PNG。多页时文件名自动带页码（沿用 `columnChartPageFileName` 的既有口径），
 * 所以返回真正落盘的路径列表，调用方别自己猜文件名。
 */
export async function writeColumnChartPng(
  chosen: string,
  pages: readonly SVGSVGElement[],
  paper: { wMm: number; hMm: number },
  dpi: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ files: string[]; dpi: number }> {
  const files: string[] = [];
  for (const [i, el] of pages.entries()) {
    const bytes = await rasterizePage(el, paper.wMm, paper.hMm, dpi);
    const p = columnChartPageFileName(chosen, i, pages.length);
    await writeFileBytes(p, bytes);
    files.push(p);
    onProgress?.(i + 1, pages.length);
  }
  return { files, dpi };
}

/**
 * **取页器注册槽**：柱状图的页面节点只存在于渲染它的视图里（`pageEls`），
 * 外部（MCP）要导出就必须拿同一批节点——所见即所导出，不允许另画一份。
 *
 * 用法：柱状图视图挂载时 `registerColumnChartPageSource(...)`，卸载时自动注销；
 * 没注册（人没在柱状图界面、或页面还没画出来）时取页器为 null，调用方要报明确错误，
 * 绝不能返回一个空文件冒充成功。
 */
export type ColumnChartPageSource = {
  /** 屏幕上已渲染出来的页面节点（顺序即页序） */
  pages: () => SVGSVGElement[];
  /** 当前纸张尺寸（mm），与屏幕上看到的一致 */
  paper: () => { wMm: number; hMm: number };
  /** 当前孔与比例下的默认文件名 */
  fileName: (ext: 'svg' | 'png') => string;
};

let pageSource: ColumnChartPageSource | null = null;

export function registerColumnChartPageSource(src: ColumnChartPageSource): () => void {
  pageSource = src;
  return () => {
    // 只注销自己：防止新视图已接管槽位时，旧视图的卸载回调把新的清掉
    if (pageSource === src) pageSource = null;
  };
}

export function columnChartPageSource(): ColumnChartPageSource | null {
  return pageSource;
}
