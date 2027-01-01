/**
 * 导入「打开文件」这一层的用例（报告 I-01）。
 *
 * 拿**出厂模板的真实字节**当样本：它是用户会去下载的那一份，也恰好带批注
 * （「选项」表里有填写说明），所以能真的走到批注剥离那一步。
 * 三种坏形状不是编的：exceljs 4.4 读批注按字面量 `../commentsN.xml` 查部件
 * （worksheet-xform.js:453），实测少 `../`、部件被丢只留关系、大小写不同这三种
 * 第三方写入器重存出来的样子都会炸出报告里那句
 * `Cannot read properties of undefined (reading 'comments')`。
 *
 * 读文件走运行时动态 import：本项目 tsconfig 的 types 只开了 vite/client，
 * 直接写 `import 'node:fs'` 会把 `tsc -b` 弄红（同 repoTextGuards.test.ts 的口径）。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { previewWorkbook } from '../excelImport';
import { defaultConfig } from '../config';

type NodeFsLike = { readFileSync(path: string): Uint8Array };
type NodeUrlLike = { fileURLToPath(url: string | URL): string };

const config = defaultConfig();
const REL = 'xl/worksheets/_rels/sheet2.xml.rels';
const COMMENT_PART = 'xl/comments2.xml';

/** 出厂模板的原始字节与它的工作表关系原文（用例都从这两样改出来） */
let template: ArrayBuffer;
let relText: string;
/** 原始模板的预览结果：三种坏形状必须与它一字不差，才叫"兼容处理没改变任何解析口径" */
let baseline: Awaited<ReturnType<typeof previewWorkbook>>;

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as NodeFsLike;
  const url = (await import(/* @vite-ignore */ 'node:' + 'url')) as NodeUrlLike;
  const bytes = fs.readFileSync(
    url.fileURLToPath(new URL('../../../src-tauri/resources/岩心回次统计导入模板.xlsx', import.meta.url)),
  );
  template = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const zip = await JSZip.loadAsync(template);
  const rel = zip.file(REL);
  if (rel == null) throw new Error(`样本模板里没有 ${REL}：这条用例已经对不上真实模板，去改样本或改路径`);
  relText = await rel.async('string');
  if (!relText.includes('comments'))
    throw new Error(`模板的 ${REL} 里已经没有批注关系：批注兼容用例失去意义，请核对模板`);
});

beforeAll(async () => {
  baseline = await previewWorkbook(template, config, '岩心回次统计导入模板.xlsx');
});

/** 按说明改一份模板出来（每条都只动批注相关的字节，业务格子一个字都不碰） */
async function variant(mutate: (zip: JSZip) => void | Promise<void>): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(template);
  await mutate(zip);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('打开文件：openpyxl / WPS 重存过的台账也要能预览（报告 I-01）', () => {
  it('出厂模板本身能开（基线：兼容处理不许把好的弄坏）', () => {
    // 出厂模板不带示例行，所以"开开了"的证据是引擎自己进到解析后给的这句，
    // 而不是 exceljs 的英文异常——下面三种形状都拿这一份当对照。
    expect(baseline.error).toContain('岩心记录');
    expect(baseline.error ?? '').not.toMatch(/打不开|Cannot read|central directory/);
  });

  const shapes: Array<[string, (zip: JSZip) => void]> = [
    [
      '批注关系的 Target 少了 ../（部分写入器的写法）',
      (zip) => {
        zip.file(REL, relText.split('../comments2.xml').join('comments2.xml'));
      },
    ],
    [
      '批注部件被丢掉、只留下指向它的关系（openpyxl 重存的典型结果）',
      (zip) => {
        zip.remove(COMMENT_PART);
      },
    ],
    [
      '批注部件名大小写与关系里的写法不一致',
      (zip) => {
        zip.file('xl/Comments2.xml', 'xml');
        zip.remove(COMMENT_PART);
        zip.file(REL, relText.split('../comments2.xml').join('../Comments2.xml'));
      },
    ],
  ];

  for (const [name, mutate] of shapes) {
    it(`${name} → 与原始模板得到完全相同的预览结果`, async () => {
      const p = await previewWorkbook(await variant(mutate), config, '现场重存过的台账.xlsx');
      expect(JSON.stringify(p)).toBe(JSON.stringify(baseline));
      expect(JSON.stringify(p)).not.toMatch(/Cannot read properties|central directory/);
    });
  }
});

describe('打开文件：不是 xlsx 的东西一律中文点名（报告 I-01）', () => {
  /** 一段 jpg 的头（FF D8 FF）：以前会一路进到 exceljs，吐回一句 JSZip 的英文 */
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x00, 0x01]);
  const asBuffer = (u8: Uint8Array): ArrayBuffer =>
    u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

  it('选了 jpg：说清只认 xlsx，并把文件名回显出来', async () => {
    const p = await previewWorkbook(asBuffer(jpeg), config, 'C:/现场/岩心照片.jpg');
    expect(p.error).toContain('「岩心照片.jpg」不是 .xlsx 台账');
    expect(p.error).toContain('另存为');
    expect(p.error).not.toContain('central directory');
  });

  it('扩展名写成 .xlsx 但内容不是 zip：照样是人话', async () => {
    const p = await previewWorkbook(asBuffer(new Uint8Array([1, 2, 3, 4, 5])), config, '假台账.xlsx');
    expect(p.error).toContain('「假台账.xlsx」不是一份 xlsx 工作簿');
    expect(p.error).not.toContain('central directory');
  });

  it('拿不到文件名（调用方只给了字节）也不能崩，提示仍要说清', async () => {
    const p = await previewWorkbook(asBuffer(jpeg), config);
    expect(p.error).toContain('这个文件');
    expect(p.error).not.toContain('undefined');
  });
});
