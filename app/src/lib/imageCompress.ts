/**
 * 图片入库前压缩（计划 8·S4）。
 *
 * 这里只做一件机械事：解码 → 等比缩到最长边 → 重存 JPEG。
 * **压不压、为什么不压**的判断在 lib/backup.ts 的 compressDecision()，那边有 20 多条用例盯着；
 * 这一层需要浏览器图像 API，跑在 node 里没意义，所以只做 IO。
 *
 * 两条硬规矩：
 * ① 任何一步失败都返回 null，由调用方保留原图并明确告知用户——绝不静默降级，更绝不丢图；
 * ② PNG/WebP 转 JPEG 会丢透明，先铺白底再画，否则透明区在软件里看会变成黑块。
 */

export interface CompressResult {
  data: Uint8Array;
  mime: string;
  width: number;
  height: number;
}

/**
 * 返回 null 表示"用原图"（本来就不大、或解码/编码失败）。
 * 调用方要把原因说给用户看（compressDecision 给的那句），不能只说"已处理"。
 */
export async function compressImageToJpeg(
  bytes: Uint8Array,
  maxEdge: number,
  quality: number,
): Promise<CompressResult | null> {
  if (maxEdge <= 0) return null;
  let bmp: ImageBitmap | null = null;
  try {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/*' });
    bmp = await createImageBitmap(blob);
    const longEdge = Math.max(bmp.width, bmp.height);
    if (longEdge <= maxEdge) return null; // 不比这更大，重存只是掉画质
    const scale = maxEdge / longEdge;
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx == null) return null;
    ctx.fillStyle = '#ffffff'; // 透明底转 JPEG 前先铺白，免得变黑块
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);

    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (out == null) return null;
    const data = new Uint8Array(await out.arrayBuffer());
    // 极端情况：重存后反而更大（本来就已高度压缩的小图），那就别压
    if (data.byteLength >= bytes.byteLength) return null;
    return { data, mime: 'image/jpeg', width: w, height: h };
  } catch {
    return null;
  } finally {
    bmp?.close?.();
  }
}
