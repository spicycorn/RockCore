import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  VISION_USER_PROMPT,
  parseVisionJson,
  recognizeVisionRecord,
  recordToWorkbookBytes,
  stripVisionFence,
  summarizeVisionPreview,
  type VisionRecord,
} from '../aiVisionImport';
import { previewWorkbook, type ImportPreview } from '../../engine/excelImport';
import { defaultConfig } from '../../engine/config';
import { IntegrityLevel } from '../../engine/enums';

let templateBytes: Uint8Array;

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    readFileSync(path: string): Uint8Array;
  };
  const url = (await import(/* @vite-ignore */ 'node:' + 'url')) as {
    fileURLToPath(u: URL): string;
  };
  const templatePath = url.fileURLToPath(
    new URL('../../../src-tauri/resources/岩心回次统计导入模板.xlsx', import.meta.url),
  );
  templateBytes = fs.readFileSync(templatePath);
});

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const sampleRecord = (): VisionRecord => ({
  boreholeNo: 'ZK09',
  params: { collarX: 12, waterDepth: 5 },
  runs: [
    { runNo: 1, runLength: 1.2, rock: '硬质岩', structure: '整体状或巨厚层状结构', hardness: '坚硬岩', pieces: [1.2] },
    { runNo: 2, runLength: 1.0, rock: '硬质岩', structure: '块状结构', hardness: '坚硬岩', pieces: [0.5, 0.5] },
    { runNo: 3, runLength: 1.0, pieces: ['0.5，破碎', '0.5，破碎'] },
  ],
});

describe('stripVisionFence / parseVisionJson', () => {
  it('去代码围栏与前后废话，拿得到 JSON 主体', () => {
    const body = JSON.stringify(sampleRecord());
    expect(stripVisionFence('```json\n' + body + '\n```')).toBe(body);
    expect(stripVisionFence('识别结果如下：\n' + body + '\n请核对。')).toBe(body);
  });

  it('合法 JSON（含围栏）→ 记录；数值/字符串按类型收好', () => {
    const body = JSON.stringify(sampleRecord());
    for (const text of [body, '```json\n' + body + '\n```', '这是识别结果：' + body]) {
      const r = parseVisionJson(text);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.record).toEqual(sampleRecord());
    }
  });

  it('非 JSON / 缺 runs / runLength 非正数 / 参数非数字 / pieces 坏值 → 可读错误', () => {
    const cases: Array<[string, RegExp]> = [
      ['不是 JSON', /不是合法 JSON/],
      [JSON.stringify({ runs: [] }), /没有识别出任何回次/],
      [JSON.stringify({ runs: [{ runLength: 0, pieces: [1] }] }), /runLength 必须是正数/],
      [
        JSON.stringify({ params: { collarX: '12' }, runs: [{ runLength: 1, pieces: [1] }] }),
        /params\.collarX 必须是数字/,
      ],
      [JSON.stringify({ runs: [{ runLength: 1, pieces: [0] }] }), /pieces/],
      [JSON.stringify({ runs: [{ runLength: 1, pieces: [] }] }), /runLength/], // 合法（pieces 空是允许的，由预览校验兜底）→ 见下
    ];
    for (const [text, re] of cases.slice(0, 5)) {
      const r = parseVisionJson(text);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(re);
    }
    // pieces 为空不算解析错误——交给 previewWorkbook 的阻断行（"没有任何岩心记录"）
    const empty = parseVisionJson(JSON.stringify({ runs: [{ runLength: 1, pieces: [] }] }));
    expect(empty.ok).toBe(true);
  });

  it('未知参数键被忽略；boreholeNo 空白 → null', () => {
    const r = parseVisionJson(
      JSON.stringify({
        boreholeNo: '  ',
        params: { collarX: 1, unknownKey: 9 },
        runs: [{ runLength: 1, pieces: [1] }],
      }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.record.boreholeNo).toBeNull();
      expect(r.record.params).toEqual({ collarX: 1 });
    }
  });
});

// 下面这两条走完整 ExcelJS 整表往返：把识别记录写回 337 kB 的 v14 模板，再用 previewWorkbook 读回来
// 校验。单独跑 0.7~1.2s、全量并行 0.8~1.2s，但 coverage 的 v8 插桩会把 exceljs 的大循环放大到
// 2.4~3.5s、机器满载实测 5.8s，会顶到 vitest 默认的 5s 线；而其余 558 条最慢只有 0.27s，
// 所以只给这几条单独放宽，不放开全局——真挂死仍要在 5s 快失败（策略见 app/vite.config.ts 的注释）。
const roundTrip = { timeout: 30000 };

describe('recordToWorkbookBytes → previewWorkbook（不绕过导入校验）', () => {
  it('识别记录填回 v14 模板：孔号/参数/回次/判级与手填导入一致', roundTrip, async () => {
    const bytes = await recordToWorkbookBytes(sampleRecord(), toArrayBuffer(templateBytes));
    const preview = await previewWorkbook(toArrayBuffer(bytes), defaultConfig());
    expect(preview.error).toBeNull();
    expect(preview.boreholeNo).toBe('ZK09');
    expect(preview.holeParams).toMatchObject({ collarX: 12, waterDepth: 5 });
    // 第 3 个回次的「破碎段」每个 x，破碎 各占一行（与手填导入一致）
    expect(preview.rows).toHaveLength(4);
    expect(preview.rows.every((r) => r.status === 'ok')).toBe(true);
    expect(preview.rows[0].level).toBe(IntegrityLevel.Intact);
    expect(preview.rows[1].level).toBe(IntegrityLevel.RelativelyIntact);
    expect(preview.rows[2].level).toBe(IntegrityLevel.Broken);
    expect(preview.rows[3].level).toBe(IntegrityLevel.Broken);
  });

  it('识别出残缺回次（没写段长）→ 预览里是阻断行，不会被放行', roundTrip, async () => {
    const bad: VisionRecord = {
      boreholeNo: 'ZK10',
      params: {},
      runs: [{ runNo: 1, runLength: 1.0, pieces: [] }],
    };
    const bytes = await recordToWorkbookBytes(bad, toArrayBuffer(templateBytes));
    const preview = await previewWorkbook(toArrayBuffer(bytes), defaultConfig());
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0].status).toBe('blocked');
    expect(preview.rows[0].messages.join(' ')).toContain('没有任何岩心记录');
  });
});

describe('summarizeVisionPreview', () => {
  it('统计阻断/警告与问题样例（只列非 ok 行）', () => {
    const preview = {
      error: null,
      rows: [
        { rowNumber: 4, runNo: 1, status: 'ok', messages: [] },
        { rowNumber: 5, runNo: 2, status: 'warning', messages: ['平均间距偏大'] },
        { rowNumber: 6, runNo: 3, status: 'blocked', messages: ['段长合计超过进尺'] },
      ],
      segments: [{}, {}],
      segmentNote: '归并 2 段',
      boreholeNo: 'ZK09',
      holeParams: {},
      holeParamIssues: [],
    } as unknown as ImportPreview;
    const s = summarizeVisionPreview(preview);
    expect(s).toMatchObject({
      boreholeNo: 'ZK09',
      rowCount: 3,
      blockedCount: 1,
      warningCount: 1,
      segmentCount: 2,
      segmentNote: '归并 2 段',
    });
    expect(s.issues.map((i) => i.rowNumber)).toEqual([5, 6]);
    expect(s.issues[0].messages[0]).toBe('平均间距偏大');
  });
});

describe('recognizeVisionRecord', () => {
  it('成功：先 reset 再带图发送，解析返回 JSON；默认用 VISION_USER_PROMPT', async () => {
    const reset = vi.fn(async () => undefined);
    const send = vi.fn(async () => ({ text: '```json\n' + JSON.stringify(sampleRecord()) + '\n```', complete: true }));
    const res = await recognizeVisionRecord({ reset, send } as never, ['data:image/png;base64,AAAA']);
    expect(res.ok).toBe(true);
    expect(reset).toHaveBeenCalledTimes(1);
    const args = (send.mock.calls[0] as unknown[])[0] as string;
    expect(args).toBe(VISION_USER_PROMPT);
    const opts = (send.mock.calls[0] as unknown[])[1] as { images: string[] };
    expect(opts.images).toEqual(['data:image/png;base64,AAAA']);
  });

  it('模型输出不是 JSON → ok=false 可读错误', async () => {
    const evolve = {
      reset: vi.fn(async () => undefined),
      send: vi.fn(async () => ({ text: '我看不清', complete: true })),
    };
    const res = await recognizeVisionRecord(evolve as never, ['data:image/png;base64,AAAA']);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('不是合法 JSON');
  });

  it('发送抛错（如不支持图片）→ ok=false 带原因；取消 → 提示已取消', async () => {
    const failing = {
      reset: vi.fn(async () => undefined),
      send: vi.fn(async () => {
        throw new Error('AI 接口返回 400：image input not supported');
      }),
    };
    const a = await recognizeVisionRecord(failing as never, ['data:image/png;base64,AAAA']);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toContain('image input not supported');

    const aborted = {
      reset: vi.fn(async () => undefined),
      send: vi.fn(async () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }),
    };
    const b = await recognizeVisionRecord(aborted as never, ['data:image/png;base64,AAAA']);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.error).toContain('已取消');
  });
});
