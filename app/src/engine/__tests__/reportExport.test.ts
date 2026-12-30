/**
 * Excel 成果表的用例（计划 6·S5 的验收依据）。
 *
 * 关键做法：**把生成出来的字节再用 exceljs 读回来**断言，而不是只断言"跑完没抛错"。
 * 打印设置（纸张、方向、跨页重复表头、冻结）与填色这类东西，写错属性名不会报错，
 * 只会在打印那天变成"表头没重复、纸是 Letter、类别没颜色"——所以必须解析验证。
 */

import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { REPORT_TABLE_COLUMNS, buildReportWorkbook, reportFileName } from '../reportExport';
import { DEFAULT_REPORT_HEADER_PREFS, buildReportModel, type ReportModel, type ReportSource } from '../reportModel';
import { IntegrityLevel, RockClass } from '../enums';

function source(over: Partial<ReportSource> = {}): ReportSource {
  return {
    scope: 'project',
    project: { project_number: 'P-01', name: '某电站/枢纽', phase: '可行性研究', compiler: '张三', reviewer: '李四' },
    globals: { ...DEFAULT_REPORT_HEADER_PREFS },
    boreholes: [
      {
        id: 1,
        number: 'ZK1',
        total_depth: 12,
        orifice_x: 100,
        orifice_y: 200,
        orifice_elevation: 500,
        groundwater_depth: 5,
        azimuth: 90,
        inclination_angle: -80,
      },
    ],
    segments: [
      {
        borehole_id: 1,
        seq: 1,
        depth_start: 0,
        depth_end: 8,
        thickness_m: 8,
        rock_class: RockClass.III,
        integrity_level: IntegrityLevel.RelativelyIntact,
        integrity_override: null,
        rqd: 62,
        spacing_cm: 22.5,
        total_pieces: 4,
        run_count: 3,
        adjust_note: null,
      },
      {
        borehole_id: 1,
        seq: 2,
        depth_start: 8,
        depth_end: 9,
        thickness_m: 1,
        rock_class: null,
        integrity_level: IntegrityLevel.Broken,
        integrity_override: IntegrityLevel.Poor,
        rqd: 10,
        spacing_cm: 5,
        total_pieces: 9,
        run_count: 2,
        adjust_note: '人工合并自 2、3 段',
      },
    ],
    generatedAt: '2026-12-17',
    signMode: 'printed',
    ...over,
  };
}

async function reload(model: ReportModel): Promise<ExcelJS.Workbook> {
  const bytes = await buildReportWorkbook(model);
  expect(bytes.length).toBeGreaterThan(1000); // 空壳字节说明 writeBuffer 没真写东西
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer as ArrayBuffer);
  return wb;
}

/** 找某一列以该前缀开头的行 */
function rowStartingWith(ws: ExcelJS.Worksheet, prefix: string): ExcelJS.Row | null {
  let hit: ExcelJS.Row | null = null;
  ws.eachRow((row) => {
    const v = row.getCell(1).value;
    if (typeof v === 'string' && v.startsWith(prefix)) hit = row;
  });
  return hit;
}

function headerIndexOf(ws: ExcelJS.Worksheet): number {
  let idx = 0;
  ws.eachRow((row, n) => {
    if (row.getCell(1).value === REPORT_TABLE_COLUMNS[0]) idx = n;
  });
  return idx;
}

describe('成果表工作簿结构', () => {
  it('三个工作表按 成果表 / 占比统计 / 口径说明 的顺序存在', async () => {
    const wb = await reload(buildReportModel(source()));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['成果表', '占比统计', '口径说明']);
  });

  it('成果表：表头列齐全，冻结与跨页重复表头都指向表头那一行', async () => {
    const wb = await reload(buildReportModel(source()));
    const ws = wb.getWorksheet('成果表');
    expect(ws).toBeDefined();
    const head = headerIndexOf(ws!);
    expect(head).toBeGreaterThan(1); // 表头上面还有标题与工程信息
    const header = ws!.getRow(head);
    expect(header.getCell(1).value).toBe('孔号');
    expect(header.getCell(REPORT_TABLE_COLUMNS.length).value).toBe('备注');
    const view = ws!.views?.[0];
    expect(view?.state).toBe('frozen');
    expect((view as { ySplit?: number } | undefined)?.ySplit).toBe(head);
    expect(ws!.pageSetup.printTitlesRow).toBe(`${head}:${head}`);
  });

  it('打印设置：A4 横向、明确不开"缩放为一页宽"、打印区覆盖整表', async () => {
    const ws = (await reload(buildReportModel(source()))).getWorksheet('成果表')!;
    expect(ws.pageSetup.paperSize).toBe(9); // 9 = A4
    expect(ws.pageSetup.orientation).toBe('landscape');
    expect(ws.pageSetup.fitToPage).toBe(false); // 列宽固定：压一页宽会把字糊掉
    expect(String(ws.pageSetup.printArea)).toContain('A1:');
    expect(String(ws.pageSetup.printArea)).toContain('L');
    expect(ws.headerFooter?.oddHeader).toContain('第 &P');
  });

  it('每一段一行：孔号、段号、深度、厚度、类别、完整程度、人工标注、备注都落进单元格', async () => {
    const ws = (await reload(buildReportModel(source()))).getWorksheet('成果表')!;
    const head = headerIndexOf(ws);
    const first = ws.getRow(head + 1);
    expect(first.getCell(1).value).toBe('ZK1');
    expect(first.getCell(2).value).toBe(1);
    expect(first.getCell(3).value).toBe(0);
    expect(first.getCell(4).value).toBe(8);
    expect(first.getCell(5).value).toBe(8);
    expect(first.getCell(9).value).toBe(62);
    expect(first.getCell(10).value).toBe(22.5);
    expect(first.getCell(10).numFmt).toBe('0.0');
    const second = ws.getRow(head + 2);
    expect(second.getCell(6).value).toBe('未分类'); // 不是空白格
    expect(second.getCell(8).value).toBe('人工'); // 覆盖过完整性必须标出来
    expect(second.getCell(12).value).toBe('人工合并自 2、3 段');
  });

  it('围岩类别与完整程度的填色真的写进了 xlsx（不是界面上才有色）', async () => {
    const ws = (await reload(buildReportModel(source()))).getWorksheet('成果表')!;
    const head = headerIndexOf(ws);
    const clsFill = ws.getRow(head + 1).getCell(6).fill as { fgColor?: { argb?: string } } | undefined;
    const integFill = ws.getRow(head + 1).getCell(7).fill as { fgColor?: { argb?: string } } | undefined;
    expect(clsFill?.fgColor?.argb).toMatch(/^FF[0-9A-F]{6}$/);
    expect(integFill?.fgColor?.argb).toMatch(/^FF[0-9A-F]{6}$/);
    expect(clsFill?.fgColor?.argb).not.toBe(integFill?.fgColor?.argb);
  });

  it('表尾签字栏：打印姓名模式带人名；留空手签模式该格为空', async () => {
    const printed = (await reload(buildReportModel(source({ signMode: 'printed' })))).getWorksheet('成果表')!;
    const compilerRow = rowStartingWith(printed, '编制：');
    expect(compilerRow?.getCell(2).value).toBe('张三');

    const blank = (await reload(buildReportModel(source({ signMode: 'blank' })))).getWorksheet('成果表')!;
    const blankRow = rowStartingWith(blank, '编制：');
    expect(blankRow).not.toBeNull();
    expect(blankRow?.getCell(2).value ?? '').toBe(''); // 空得能签字，而不是没有这一栏
  });

  it('占比统计表：两张占比区块、未分类单独一行、缺项清单跟着进表', async () => {
    const ws = (await reload(buildReportModel(source()))).getWorksheet('占比统计')!;
    const texts: string[] = [];
    ws.eachRow((row) => {
      const v = row.getCell(1).value;
      if (typeof v === 'string') texts.push(v);
    });
    expect(texts.some((t) => t.includes('围岩类别占比') && t.includes('按段厚度加权'))).toBe(true);
    expect(texts.some((t) => t.includes('完整程度占比') && t.includes('按段厚度加权'))).toBe(true);
    expect(texts.some((t) => t.includes('未分类段'))).toBe(true);
    expect(texts.some((t) => t.includes('未分类 1 段'))).toBe(true); // 缺项点名到"该去看一眼"
  });

  it('口径说明表：抬头来源与"岩性未录入 / 不插值"两句都随表交付', async () => {
    const ws = (await reload(buildReportModel(source()))).getWorksheet('口径说明')!;
    const texts: string[] = [];
    ws.eachRow((row) => {
      const v = row.getCell(1).value;
      if (typeof v === 'string') texts.push(v);
    });
    expect(texts.some((t) => t.startsWith('编制来源：'))).toBe(true);
    expect(texts.some((t) => t.includes('不录入岩性'))).toBe(true);
    expect(texts.some((t) => t.includes('不插值'))).toBe(true);
    expect(texts.some((t) => t.includes('段厚度加权'))).toBe(true);
  });

  it('空项目也出得来工作簿：表头、签字栏、口径说明都在，只是没有数据行', async () => {
    const ws = (await reload(buildReportModel(source({ segments: [] })))).getWorksheet('成果表')!;
    const head = headerIndexOf(ws);
    expect(head).toBeGreaterThan(1);
    expect(rowStartingWith(ws, '编制：')).not.toBeNull();
    expect(ws.getRow(head + 1).getCell(1).value ?? '').toContain('合计 0 段');
  });
});

describe('成果表文件名', () => {
  it('含工程名、表名、范围与日期，非法文件名字符被替换', () => {
    const name = reportFileName(buildReportModel(source()), new Date(2026, 11, 17));
    expect(name).toBe('某电站_枢纽_钻孔围岩分类分段成果表_全项目1孔_2026-12-17.xlsx');
    const single = reportFileName(buildReportModel(source({ scope: 'borehole' })), new Date(2026, 11, 17));
    expect(single).toContain('单孔');
    const stem = (s: string): string => s.replace(/\.xlsx$/, '');
    for (const bad of ['\\', '/', ':', '*', '?', '"', '<', '>', '|']) {
      // 工程名里有「/」也必须被换掉：否则 Windows 上保存直接失败
      expect(stem(name).includes(bad)).toBe(false);
      expect(stem(single).includes(bad)).toBe(false);
    }
  });
});

describe('buildReportWorkbook 字节形态（重测 R-01 回归锁）', () => {
  // Tauri IPC 只认纯 Uint8Array：Node Buffer 子类（带对象池）原样递过去会被序列化成 map；
  // {type:'Buffer',data} 形态若被 new Uint8Array(obj) 直接喂会得到全零字节。三种都得归一成纯视图。
  const xlsxProto = Object.getPrototypeOf(new ExcelJS.Workbook().xlsx) as { writeBuffer: () => Promise<unknown> };
  // 前端 tsconfig 没有 node types：运行环境是 vitest(node)，从 globalThis 取真 Buffer 类型不变
  const nodeBuf = (globalThis as Record<string, unknown>)['Buffer'] as {
    from: (u: Uint8Array) => Uint8Array;
    isBuffer: (v: unknown) => boolean;
  };

  it('三形态输入都返回内容无损的纯 Uint8Array（不是 Buffer 子类）', async () => {
    const model = buildReportModel(source());
    const raw = new Uint8Array([0, 1, 127, 250, 255]);
    for (const shape of [raw, nodeBuf.from(raw), { type: 'Buffer', data: [...raw] }]) {
      const spy = vi.spyOn(xlsxProto, 'writeBuffer').mockResolvedValue(shape as never);
      const bytes = await buildReportWorkbook(model);
      spy.mockRestore();
      expect([...bytes]).toEqual([...raw]);
      expect(nodeBuf.isBuffer(bytes)).toBe(false);
      expect(Object.getPrototypeOf(bytes)).toBe(Uint8Array.prototype);
    }
  });
});
