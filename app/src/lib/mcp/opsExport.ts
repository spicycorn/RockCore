/**
 * 导出：统计 CSV/Excel 与成果报表 xlsx（都走界面同一套写出层）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import {
  assertClassesUpToDate,
  getSetting,
  listProjectSegments,
  listSegments,
  type BoreholeRow,
  type SegmentRow,
} from '../../db';
import { EXPORT_HEADERS, exportRows } from '../../views/statsRows';
import { writeSegmentExport } from '../exports';
import {
  REPORT_HEADER_PREFS_KEY,
  buildReportModel,
  parseReportHeaderPrefs,
  type ReportSignMode,
} from '../../engine/reportModel';
import { buildReportWorkbook } from '../../engine/reportExport';
import { writeFileBytes } from '../tauri';
import { obj, str } from './support';
import type { ControlOp } from './types';

/**
 * 导出分段成果表：与统计页**完全同一条路径**（取段 → exportRows → writeSegmentExport）。
 * 界面走「另存为」拿路径，MCP 由调用方直接给 destPath，两条路共用同一套行口径与样式。
 */
export async function writeSegmentFile(kind: 'xlsx' | 'csv', destPath: string, scope: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (s.projectId == null) throw new Error('请先选择项目');
  const ext = kind === 'xlsx' ? '.xlsx' : '.csv';
  if (!destPath.toLowerCase().endsWith(ext)) throw new Error(`destPath 必须以 ${ext} 结尾`);
  const withHole = scope === 'project';
  const segs = withHole ? await listProjectSegments(s.db, s.projectId) : s.segments;
  if (segs.length === 0) throw new Error('没有可导出的分段（先选孔或先导入数据）');
  const boreholeOf = (id: number) => s.boreholes.find((b) => b.id === id) ?? null;
  const project = s.projects.find((p) => p.id === s.projectId) ?? null;
  const headers = withHole ? ['孔号', ...EXPORT_HEADERS] : EXPORT_HEADERS;
  const rows = exportRows(segs, boreholeOf, project, s.config.thresholds.caveAxisAngleThreshold, withHole);
  const bytes = await writeSegmentExport(kind, destPath, headers, rows);
  return { path: destPath, rows: rows.length, bytes };
}

/**
 * 导出成果报表：与报表页**完全同一条路径**。
 * 抬头偏好、每页段数、签字栏模式都按报表页的既有规则从设置里读；
 * 口径计算全在 `engine/reportExport`（`buildReportModel` → `buildReportWorkbook`），这里只装配取数。
 */
export async function writeReportFile(destPath: string, scope: unknown, signMode: unknown) {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (!destPath.toLowerCase().endsWith('.xlsx')) throw new Error('destPath 必须以 .xlsx 结尾');
  const project = s.projects.find((p) => p.id === s.projectId) ?? null;
  if (project == null) throw new Error('请先选择项目（成果报表按项目或单孔出）');
  const byHole = scope === 'borehole' || scope === 'hole';
  let boreholes: BoreholeRow[];
  let segments: SegmentRow[];
  if (byHole) {
    const borehole = s.boreholes.find((b) => b.id === s.boreholeId) ?? null;
    if (borehole == null) throw new Error('请先选择钻孔（单孔报表要知道是哪个孔）');
    boreholes = [borehole];
    segments = await listSegments(s.db, borehole.id);
  } else {
    boreholes = s.boreholes;
    segments = await listProjectSegments(s.db, project.id);
  }
  if (segments.length === 0) throw new Error('没有可出报表的分段（先导入数据）');
  // 库里类别与当前口径不一致就先别出成果（报告 D-02：界面有类别、报表全未分类）
  await assertClassesUpToDate(
    s.db,
    boreholes.map((b) => b.id),
    s.config,
  );
  const globals = parseReportHeaderPrefs(await getSetting(s.db, REPORT_HEADER_PREFS_KEY));
  const model = buildReportModel({
    scope: byHole ? 'borehole' : 'project',
    project: {
      project_number: project.project_number,
      name: project.name,
      phase: project.phase,
      survey_unit: project.survey_unit,
      compiler: project.compiler,
      reviewer: project.reviewer,
    },
    globals,
    boreholes,
    segments,
    generatedAt: new Date().toLocaleDateString('zh-CN'),
    signMode: (signMode === 'blank' ? 'blank' : 'printed') as ReportSignMode,
  });
  const bytes = await buildReportWorkbook(model);
  await writeFileBytes(destPath, bytes);
  return { path: destPath, segments: segments.length, boreholes: boreholes.length, bytes: bytes.byteLength };
}

export const EXPORT_OPS: ControlOp[] = [
  {
    name: 'stats_export_excel',
    description:
      '导出分段成果表 Excel（与统计页「导出 Excel 成果表」同一行口径、同一写出样式：深蓝加粗表头、首行冻结）。说法：「导出成果表」「把成果表打成 Excel 交付」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .xlsx 后缀'),
        scope: {
          type: 'string',
          enum: ['hole', 'project'],
          description: 'hole＝当前孔；project＝当前项目（多一列孔号）',
        },
      },
      ['destPath'],
    ),
    run: async ({ destPath, scope }: { destPath: string; scope?: 'hole' | 'project' }) =>
      writeSegmentFile('xlsx', String(destPath), scope),
  },

  {
    name: 'stats_export_csv',
    description: '导出分段成果 CSV（带 BOM，Excel 双击不乱码）。说法：「统计结果导个 csv」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .csv 后缀'),
        scope: { type: 'string', enum: ['hole', 'project'] },
      },
      ['destPath'],
    ),
    run: async ({ destPath, scope }: { destPath: string; scope?: 'hole' | 'project' }) =>
      writeSegmentFile('csv', String(destPath), scope),
  },

  {
    name: 'report_export_excel',
    description:
      '导出成果报表 Excel（三工作表：成果表 / 占比统计 / 口径说明，含表头偏好与签字栏，与报表页「导出 Excel…」同一口径 engine/reportExport）。说法：「出成果报表」「把这个项目的报表导成 Excel 交付」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .xlsx 后缀'),
        scope: { type: 'string', enum: ['borehole', 'project'], description: '省略＝project（整项目）' },
        signMode: {
          type: 'string',
          enum: ['printed', 'blank'],
          description: 'printed＝带签字栏姓名；blank＝留空手签。省略＝printed',
        },
      },
      ['destPath'],
    ),
    run: async ({
      destPath,
      scope,
      signMode,
    }: {
      destPath: string;
      scope?: 'borehole' | 'project';
      signMode?: 'printed' | 'blank';
    }) => writeReportFile(String(destPath), scope, signMode),
  },
];
