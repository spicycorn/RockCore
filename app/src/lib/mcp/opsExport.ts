/**
 * 导出：统计 / 报表 / 柱状图 / 剖面 / 三维（都走界面同一套写出层）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import { getSetting, listProjectSegments, listSegments, type BoreholeRow, type SegmentRow } from '../../db/repos';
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
import { columnChartPageSource, writeColumnChartPng, writeColumnChartSvg } from '../columnChartExport';
import { sectionScene, writeSectionDxf, writeSectionPng, writeSectionSvg } from '../sectionExport';
import { borehole3dScene, writeBorehole3dDxf, writeBorehole3dPng } from '../borehole3dExport';
import { num, obj, str } from './support';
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

/**
 * 取屏幕上正在显示的柱状图页面。
 * 这里刻意不提供"没渲染就替你切页面并等一会"的自动行为：柱状图必须真的画出来才算数，
 * 拿不到页面就报明确原因，让调用方去 ui_navigate + 选择钻孔后重试，避免导出半成品。
 */
export function requireColumnChartPages() {
  const src = columnChartPageSource();
  if (src == null) {
    throw new Error(
      '柱状图当前没有在界面上显示：先 ui_navigate 到 chart（柱状图页签）并选好钻孔，等图真正画出来再重试（导出的就是人眼前这几页，不在别处重画）',
    );
  }
  const pages = src.pages();
  if (pages.length === 0) throw new Error('有几页还没画出来：先让它显示在窗口里再重试');
  return { pages, paper: src.paper(), fileName: src.fileName };
}

/** 取界面上正在显示的剖面（DXF 凭模型重新装配，SVG/PNG 取屏幕节点） */
export function requireSectionScene() {
  const s = sectionScene();
  if (s == null) {
    throw new Error(
      '剖面图当前没有在界面上显示：先 ui_navigate 到 section、选好项目与剖面线，等图画出来再重试（SVG/PNG 导的就是人眼前这张图，不在别处重画）',
    );
  }
  return s;
}

/** 取界面上正在显示的三维场景（DXF 凭当前模型装配，PNG 取当前帧） */
export function require3dScene() {
  const s = borehole3dScene();
  if (s == null) {
    throw new Error(
      '三维视图当前没有在界面上显示：先 ui_navigate 到 column（该页签是三维模型/平面），等模型加载出来再重试（导出的就是人眼前这个模型与这一帧）',
    );
  }
  return s;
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
    requiredMode: 'read',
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
    requiredMode: 'read',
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
    requiredMode: 'read',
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

  {
    name: 'column_chart_export_svg',
    description:
      '导出柱状图 SVG（矢量、多页竖排成一张，取的是屏幕上正在显示的那几页，所见即所导出）。需要先切到柱状图界面并选好钻孔。说法：「把这个孔的柱状图存成矢量图」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .svg 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.svg')) throw new Error('destPath 必须以 .svg 结尾');
      const { pages, paper } = requireColumnChartPages();
      return writeColumnChartSvg(p, pages, paper);
    },
  },

  {
    name: 'column_chart_export_png',
    description:
      '导出柱状图 PNG（逐页栅格化，多页时文件名自动带页码）。需要先切到柱状图界面并选好钻孔。说法：「柱状图出几张 png 图，300dpi」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .png 后缀；多页时会自动加页码'),
        dpi: num('像素密度，默认 300，最低 30'),
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, dpi }: { destPath: string; dpi?: number }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      const { pages, paper } = requireColumnChartPages();
      const d = Math.max(30, Math.round(Number(dpi) || 300));
      return writeColumnChartPng(p, pages, paper, d);
    },
  },

  {
    name: 'section_export_dxf',
    description:
      '导出剖面 DXF（给 CAD 的矢量实体：按围岩类别分层，GAP 与人工地质界线各自单独成层）。需要先在界面上打开剖面图。说法：「把这个剖面导成 dxf 给 CAD」',
    inputSchema: obj(
      {
        destPath: str('目标文件绝对路径，必须带 .dxf 后缀'),
        withDatum: { type: 'boolean', description: '是否写入基准高程（对应界面上基准高程输入框有值），省略＝写' },
      },
      ['destPath'],
    ),
    requiredMode: 'read',
    run: async ({ destPath, withDatum }: { destPath: string; withDatum?: boolean }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.dxf')) throw new Error('destPath 必须以 .dxf 结尾');
      const s = requireSectionScene();
      const st = useApp.getState();
      const project = st.projects.find((x) => x.id === st.projectId) ?? null;
      return writeSectionDxf(p, s.model(), { withDatum: withDatum !== false, projectName: project?.name });
    },
  },

  {
    name: 'section_export_svg',
    description:
      '导出剖面 SVG（矢量，可在 CAD 或浏览器里继续量；取屏幕上正在显示的那张剖面）。说法：「剖面存成矢量图」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .svg 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.svg')) throw new Error('destPath 必须以 .svg 结尾');
      return writeSectionSvg(p, requireSectionScene().svg());
    },
  },

  {
    name: 'section_export_png',
    description: '导出剖面 PNG（按 dpi 栅格化，取屏幕上正在显示的那张剖面）。说法：「剖面出张 png，300dpi」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .png 后缀'), dpi: num('像素密度，默认 300，最低 1') }, [
      'destPath',
    ]),
    requiredMode: 'read',
    run: async ({ destPath, dpi }: { destPath: string; dpi?: number }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      const s = requireSectionScene();
      return writeSectionPng(p, s.svg(), s.size(), Math.max(1, Math.round(Number(dpi) || 300)));
    },
  },

  {
    name: 'borehole3d_export_dxf',
    description:
      '导出三维钻孔 DXF（R2007，含 3D 模型与 2D 剖面；按围岩类别分层，GAP 与未分类各自成层）。要先 ui_navigate 到 column（三维页签）并等模型加载。说法：「三维模型导成 dxf 给 CAD」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .dxf 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.dxf')) throw new Error('destPath 必须以 .dxf 结尾');
      const s = require3dScene();
      const st = useApp.getState();
      const project = st.projects.find((x) => x.id === st.projectId) ?? null;
      return writeBorehole3dDxf(p, s.dxfHoles(), project?.cave_axis_azimuth ?? null);
    },
  },

  {
    name: 'borehole3d_export_png',
    description:
      '导出三维画面 PNG（三维模式取当前帧，平面模式取 echarts 平面图——所见即所导出）。要先 ui_navigate 到 column（三维页签）。说法：「三维这个角度截一张 png」',
    inputSchema: obj({ destPath: str('目标文件绝对路径，必须带 .png 后缀') }, ['destPath']),
    requiredMode: 'read',
    run: async ({ destPath }: { destPath: string }) => {
      const p = String(destPath);
      if (!p.toLowerCase().endsWith('.png')) throw new Error('destPath 必须以 .png 结尾');
      return writeBorehole3dPng(p, require3dScene().pngBytes());
    },
  },
];
