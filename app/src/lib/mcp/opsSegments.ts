/**
 * 回次/分段数据、重算与导入（判定口径只读，这里只写数据）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import { type SegmentFieldWrite } from '../../db';
import { type BatchCommitItem } from '../../db/batchImport';
import { bundledTemplate, isTauri, writeFileBytes } from '../tauri';
import { buildIssueList, buildIssueWorkbook, type IssueExportRow } from '../../engine/excelImport';
import { summarizeImportPreview } from './input';
import { int, num, obj, str } from './support';
import type { ControlOp } from './types';

export const SEGMENT_OPS: ControlOp[] = [
  {
    name: 'segments_refresh',
    description: '重新读取当前钻孔的回次与分段（改过分段页或导完数据后要刷新）。说法：「把这个孔的数据重载」',
    inputSchema: obj({}),
    run: async () => {
      await useApp.getState().refreshBoreholeData();
      const s = useApp.getState();
      return { segments: s.segments.length, batches: s.batches.length, runStatsCount: s.runStatsCount };
    },
  },

  {
    name: 'run_stats_ensure',
    description: '按需加载当前孔的回次明细（大孔只在真要用时才拉）。说法：「把回次明细取出来」',
    inputSchema: obj({}),
    run: async () => ({ runStats: (await useApp.getState().ensureRunStats(), useApp.getState().runStats.length) }),
  },

  {
    name: 'segment_split',
    description: '在指定深度把一段拆成两段（拆分点必须落在该段内）。说法：「在 12.5 米把这段切开」',
    inputSchema: obj({ segmentId: int('分段 id'), depth: num('拆分深度 m') }, ['segmentId', 'depth']),
    requiresBackup: true,
    run: async ({ segmentId, depth }: { segmentId: number; depth: number }) => ({
      ok: await useApp.getState().splitSegmentAt(segmentId, depth),
    }),
  },

  {
    name: 'segment_merge',
    description: '把相邻的多个分段并成一段（只动分段边界，原始回次不改）。说法：「这几段合成一段」',
    inputSchema: obj({ segmentIds: { type: 'array', items: { type: 'integer' }, description: '≥2 且必须相邻' } }, [
      'segmentIds',
    ]),
    requiresBackup: true,
    run: async ({ segmentIds }: { segmentIds: readonly number[] }) => ({
      ok: await useApp.getState().mergeSegmentsAt(segmentIds),
    }),
  },

  {
    name: 'segment_save_edits',
    description:
      '提交分段编辑（与界面「保存」同一入口）。只收输入字段（岩质/结构/坚硬程度/均一性/地下水/洞轴夹角/' +
      '完整性覆盖）；围岩类别与判定依据由软件按当前口径算，不要也不能替它填。' +
      '取值来自岩心照片时先调 photo_assess_guide 取准则（岩质与坚硬程度必须互相咬合、完整程度只是建议值、' +
      '每段要带箱号与图内位置）。说法：「把刚才改的分段保存」',
    inputSchema: obj({ writes: { type: 'array', items: { type: 'object' }, description: '分段编辑写入项' } }, [
      'writes',
    ]),
    requiresBackup: true,
    run: async ({ writes }: { writes: SegmentFieldWrite[] }) => {
      // 派生字段一律拒收（报告 D-03）：类别/依据/方案名是算出来的，AI 填了就会与库里其它列对不上
      const derived = ['rockClass', 'basis', 'f02Profile', 'rock_class'];
      const offenders = writes.flatMap((w, i) =>
        derived.filter((k) => Object.prototype.hasOwnProperty.call(w, k)).map((k) => `第 ${i + 1} 条：${k}`),
      );
      if (offenders.length > 0) {
        throw new Error(`E_DERIVED_FIELD｜围岩类别与判定依据由软件计算，不接受写入（${offenders.join('；')}）`);
      }
      await useApp.getState().saveSegmentEdits(writes);
      await useApp.getState().refreshBoreholeData();
      return { saved: writes.length };
    },
  },

  {
    name: 'recompute',
    description:
      '按当前判定口径重算分段等级（不修改口径本身）。scope：hole＝本孔，project＝整个项目。说法：「整项目重算一遍等级」',
    inputSchema: obj({ scope: { type: 'string', enum: ['hole', 'project'] } }, ['scope']),
    requiresBackup: true,
    run: async ({ scope }: { scope: 'hole' | 'project' }) => ({
      result: await useApp.getState().regradeSegments(scope),
    }),
  },

  {
    name: 'recompute_impact',
    description: '预览重算影响面（多少段会自动变化、多少已被人工覆盖），不写库。说法：「重算会动多少段」',
    inputSchema: obj({}),
    run: async () => ({ impact: await useApp.getState().regradeImpact() }),
  },

  {
    name: 'import_preview',
    description:
      '解析一个 Excel 成导入预览（孔号匹配、问题行、阻断项），不写库。支持 v13/v14 与 v9 宽表（自动内存转换）。' +
      '默认返回摘要（分段总表+阻断全文+警告抽样+完整性厚度分布，枚举为中文）；detail:"full" 返回逐行全量。说法：「先解析这个表看看有没有问题」',
    inputSchema: obj(
      {
        filePath: str('xlsx 绝对路径'),
        startDepth: num('起始深度 m，默认 0'),
        detail: { type: 'string', enum: ['summary', 'full'], description: '返回粒度，默认 summary' },
      },
      ['filePath'],
    ),
    run: async ({
      filePath,
      startDepth,
      detail,
    }: {
      filePath: string;
      startDepth?: number;
      detail?: 'summary' | 'full';
    }) => ({
      preview: summarizeImportPreview(
        (await useApp.getState().previewFile(filePath, Number(startDepth) || 0)) as never,
        detail,
      ),
    }),
  },

  {
    name: 'import_commit',
    description:
      '把解析好的预览写库（先 preview 再 commit，与界面同一条路径；**导入是整体替换该孔原有回次与分段**）。说法：「确认导入这个表」',
    inputSchema: obj(
      {
        filePath: str('xlsx 绝对路径'),
        startDepth: num('起始深度 m，默认 0'),
        boreholeId: int('目标孔；省略＝按孔号匹配'),
      },
      ['filePath'],
    ),
    requiresBackup: true,
    run: async ({
      filePath,
      startDepth,
      boreholeId,
    }: {
      filePath: string;
      startDepth?: number;
      boreholeId?: number;
    }) => {
      const s = useApp.getState();
      const depth = Number(startDepth) || 0;
      const preview = await s.previewFile(filePath, depth);
      const name = String(filePath).split(/[\\/]/).pop() || '';
      await s.commitImport(preview, name, depth, boreholeId);
      await s.refreshBoreholeData();
      return { fileName: name };
    },
  },

  {
    name: 'import_batch_commit',
    description:
      '批量提交多个已体检通过的导入项（与界面批量面板同一条路径；有冲突时界面拒绝，这里同样拒绝）。说法：「这批表一次全导进去」',
    inputSchema: obj({ items: { type: 'array', items: { type: 'object' }, description: '与界面批量待提交项同结构' } }, [
      'items',
    ]),
    requiresBackup: true,
    run: async ({ items }: { items: BatchCommitItem[] }) => {
      await useApp.getState().commitBatch(items);
      await useApp.getState().refreshBoreholeData();
      return { committed: items.length };
    },
  },

  {
    name: 'template_download',
    description:
      '把软件内置的导入模板（Excel）写到指定路径，供现场按模板填数或发给协作方。与导入页「下载模板…」取的是同一份内置资源。说法：「给我一个空白导入模板」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .xlsx 后缀') }, ['destPath']),
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
      if (!isTauri()) throw new Error('取内置模板要桌面版：浏览器开发模式读不到打包资源');
      const buf = await bundledTemplate();
      await writeFileBytes(p, new Uint8Array(buf));
      return { path: p, bytes: buf.byteLength };
    },
  },

  {
    name: 'import_issues_export',
    description:
      '把一个 Excel 的**解析结果**（孔号匹配、问题行、阻断项）导出成 JSON 文件，便于把"哪里不对"交给人或另一个工具去看；不写库。说法：「这个表哪里有问题，导个清单给我」',
    inputSchema: obj(
      {
        filePath: str('要解析的 xlsx 绝对路径'),
        destPath: str('输出 JSON 的绝对路径，必须带 .json 后缀'),
        startDepth: num('起始深度 m，默认 0'),
      },
      ['filePath', 'destPath'],
    ),
    run: async ({ filePath, destPath, startDepth }: { filePath: string; destPath: string; startDepth?: number }) => {
      const out = String(destPath);
      if (!out.toLowerCase().endsWith('.json')) throw new Error('destPath 必须以 .json 结尾');
      const s = useApp.getState();
      const depth = Number(startDepth) || 0;
      const preview = await s.previewFile(String(filePath), depth);
      const text = JSON.stringify({ filePath: String(filePath), startDepth: depth, preview }, null, 2);
      const bytes = new TextEncoder().encode(text);
      await writeFileBytes(out, bytes);
      return { path: out, bytes: bytes.byteLength };
    },
  },

  {
    name: 'batch_import_issues_export',
    description:
      '一次体检多个 Excel，把它们的问题行汇总导出成 xlsx（与界面「导出问题清单」用**同一个引擎函数**、同一套列与样式），不写库。' +
      '说法：「这一批表都有哪些问题，出个 xlsx 给现场核对」',
    inputSchema: obj(
      {
        files: { type: 'array', items: { type: 'string' }, description: 'xlsx 绝对路径列表（最多 200 个）' },
        destPath: str('输出 xlsx 绝对路径，必须带 .xlsx 后缀'),
      },
      ['files', 'destPath'],
    ),
    run: async ({ files, destPath }: { files: string[]; destPath: string }) => {
      const out = String(destPath);
      if (!out.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
      const list = Array.isArray(files) ? files.map(String) : [];
      if (list.length === 0) throw new Error('files 不能为空');
      if (list.length > 200) throw new Error('一次最多 200 个文件，请分批导出（别把内存与耗时一口气吃掉）');
      const s = useApp.getState();
      const rows: IssueExportRow[] = [];
      const perFile: Array<{ fileName: string; issues: number }> = [];
      const failed: Array<{ fileName: string; reason: string }> = [];
      for (const p of list) {
        const fileName = p.split(/[\\/]/).pop() ?? p;
        try {
          const preview = await s.previewFile(p, 0);
          const issues = buildIssueList(preview);
          perFile.push({ fileName, issues: issues.length });
          const holeNo = preview.boreholeNo ?? '';
          for (const issue of issues) rows.push({ fileName, holeNo, issue });
        } catch (ex) {
          failed.push({ fileName, reason: ex instanceof Error ? ex.message : String(ex) });
        }
      }
      // 与界面同口径：没有问题行就不产出空清单文件，改成明确报错
      if (rows.length === 0) {
        throw new Error(
          `这批文件没有可导出的问题行（检查了 ${perFile.length} 个文件${failed.length > 0 ? `，另有 ${failed.length} 个打不开` : ''}）`,
        );
      }
      const bytes = await buildIssueWorkbook(rows);
      await writeFileBytes(out, bytes);
      return {
        path: out,
        bytes: bytes.byteLength,
        rows: rows.length,
        filesChecked: perFile.length,
        filesWithIssues: perFile.filter((f) => f.issues > 0).length,
        failedCount: failed.length,
        failedSample: failed.slice(0, 20),
      };
    },
  },
];
