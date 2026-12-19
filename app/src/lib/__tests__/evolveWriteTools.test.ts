import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useApp } from '../../store/app';
import { buildWriteTools, clearPreviewCache, type WriteToolDeps } from '../evolveWriteTools';
import type { RockCoreEvolveDeps } from '../evolveAdapter';
import type { ImportPreview } from '../../engine/excelImport';
import type { SegmentRow, Sql } from '../../db/repos';
import { defaultConfig } from '../../engine/config';
import { REPORT_HEADER_PREFS_KEY, REPORT_ROWS_PER_PAGE_KEY } from '../../engine/reportModel';
import {
  GroundwaterCondition,
  IntegrityLevel,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
} from '../../engine/enums';

/** S1 这三个工具不读 deps 里的数据；给个空壳即可 */
const deps = {} as unknown as RockCoreEvolveDeps;
const tools = buildWriteTools(deps);

function tool(name: string) {
  const t = tools.find((x) => x.name === name);
  if (t == null) throw new Error(`缺少工具 ${name}`);
  return t;
}

const saveProject = vi.fn(async (): Promise<number | null> => 42);
const saveBorehole = vi.fn(async (): Promise<number | null> => 5);
const setTab = vi.fn();
const previewFile = vi.fn(async (): Promise<ImportPreview> => previewOf());
const commitImport = vi.fn(async (): Promise<boolean> => true);
const applyTemplateParams = vi.fn(async (): Promise<number> => 1);
const createBoreholeFromTemplate = vi.fn(async (): Promise<number | null> => 99);
const saveSegmentEdits = vi.fn(async (): Promise<void> => undefined);
const regradeSegments = vi.fn(
  async (): Promise<{
    scanned: number;
    updated: number;
    keptOverride: number;
    levelChanged: number;
    classChanged: number;
  } | null> => ({
    scanned: 3,
    updated: 2,
    keptOverride: 1,
    levelChanged: 1,
    classChanged: 1,
  }),
);

const segRow = (over: Partial<SegmentRow> = {}): SegmentRow =>
  ({
    id: 11,
    borehole_id: 1,
    batch_id: 1,
    seq: 1,
    depth_start: 0,
    depth_end: 1.2,
    thickness_m: 1.2,
    run_count: 1,
    total_pieces: 1,
    spacing_cm: 120,
    rqd: 100,
    integrity_level: IntegrityLevel.Intact,
    integrity_override: null,
    rock_type: RockType.HardRock,
    structure_type: RockStructureType.Massive,
    hardness: RockHardnessLevel.StrongRock,
    homogeneity: RockHomogeneity.NotSet,
    groundwater: GroundwaterCondition.NotSet,
    cave_angle_lt30: null,
    rock_class: null,
    basis: null,
    adjust_note: null,
    ...over,
  }) as SegmentRow;

function previewOf(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    error: null,
    rows: [
      { rowNumber: 4, runNo: 1, status: 'ok', messages: [] },
      { rowNumber: 5, runNo: 2, status: 'ok', messages: [] },
    ],
    segments: [{}],
    segmentNote: '归并 1 段',
    boreholeNo: 'ZK01',
    holeParams: { collarX: 10 },
    holeParamIssues: [],
    ...over,
  } as unknown as ImportPreview;
}

beforeEach(() => {
  saveProject.mockClear();
  saveBorehole.mockClear();
  setTab.mockClear();
  previewFile.mockClear();
  commitImport.mockClear();
  applyTemplateParams.mockClear();
  createBoreholeFromTemplate.mockClear();
  saveSegmentEdits.mockClear();
  regradeSegments.mockClear();
  clearPreviewCache();
  useApp.setState({
    db: {} as Sql,
    projectId: 7,
    projects: [{ id: 7, name: '演示工程' } as never],
    boreholes: [],
    boreholeId: null,
    saveProject: saveProject as never,
    saveBorehole: saveBorehole as never,
    setTab: setTab as never,
    previewFile: previewFile as never,
    commitImport: commitImport as never,
    applyTemplateParams: applyTemplateParams as never,
    createBoreholeFromTemplate: createBoreholeFromTemplate as never,
    saveSegmentEdits: saveSegmentEdits as never,
    regradeSegments: regradeSegments as never,
    config: defaultConfig(),
  });
});

describe('S1 写工具：清单与风险', () => {
  it('工具清单齐全；风险等级正确（commit_import / backup_now 是 highRisk）', () => {
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'backup_now',
        'batch_apply',
        'commit_import',
        'create_borehole',
        'create_project',
        'export_report_excel',
        'preview_import',
        'recompute_project',
        'read_source',
        'rollback_evolution',
        'run_guard',
        'switch_view',
        'update_segment',
        'write_plugin',
        'write_source',
        'apply_evolution',
      ].sort(),
    );
    expect(tool('create_project').risk).toBe('write');
    expect(tool('create_borehole').risk).toBe('write');
    expect(tool('switch_view').risk).toBe('read');
    expect(tool('preview_import').risk).toBe('write');
    expect(tool('commit_import').risk).toBe('write');
    expect(tool('commit_import').highRisk).toBe(true);
    expect(tool('update_segment').risk).toBe('write');
    expect(tool('batch_apply').risk).toBe('write');
    expect(tool('recompute_project').risk).toBe('write');
    expect(tool('export_report_excel').risk).toBe('write');
    expect(tool('backup_now').risk).toBe('write');
    expect(tool('backup_now').highRisk).toBe(true);
    expect(tool('write_plugin').risk).toBe('write');
    expect(tool('read_source').risk).toBe('read');
    expect(tool('write_source').risk).toBe('write');
    expect(tool('run_guard').risk).toBe('write');
    expect(tool('apply_evolution').risk).toBe('write');
    expect(tool('apply_evolution').highRisk).toBe(true);
    expect(tool('rollback_evolution').highRisk).toBe(true);
  });
});

describe('create_project', () => {
  it('正常建项目：把名称/编号/阶段/洞轴方位交给 store.saveProject（id 传 null = 新建）', async () => {
    const res = await tool('create_project').handler({
      name: ' 演示工程 ',
      number: 'P-001',
      phase: '详细勘察',
      caveAxisAzimuth: 45,
    });
    expect(res).toMatchObject({ ok: true, id: 42, name: '演示工程' });
    expect(saveProject).toHaveBeenCalledTimes(1);
    const call = saveProject.mock.calls[0] as unknown[];
    expect(call[0]).toBeNull();
    expect(call[1]).toMatchObject({
      name: '演示工程',
      project_number: 'P-001',
      phase: '详细勘察',
      cave_axis_azimuth: 45,
    });
  });

  it('名称为空 → 可读错误，不调 store', async () => {
    const res = (await tool('create_project').handler({ name: '  ' })) as { error?: string };
    expect(res.error).toContain('名称不能为空');
    expect(saveProject).not.toHaveBeenCalled();
  });

  it('洞轴方位越界/不是数字 → 可读错误', async () => {
    const a = (await tool('create_project').handler({ name: 'X', caveAxisAzimuth: 999 })) as { error?: string };
    expect(a.error).toContain('0–360');
    const b = (await tool('create_project').handler({ name: 'X', caveAxisAzimuth: 'abc' })) as { error?: string };
    expect(b.error).toContain('必须是数字');
    expect(saveProject).not.toHaveBeenCalled();
  });

  it('saveProject 返回 null（没有数据库）→ 错误', async () => {
    saveProject.mockResolvedValueOnce(null);
    const res = (await tool('create_project').handler({ name: 'X' })) as { error?: string };
    expect(res.error).toContain('保存项目失败');
  });
});

describe('create_borehole', () => {
  it('没选项目 → 可读错误', async () => {
    useApp.setState({ projectId: null });
    const res = (await tool('create_borehole').handler({ number: 'ZK01' })) as { error?: string };
    expect(res.error).toContain('没有选中项目');
    expect(saveBorehole).not.toHaveBeenCalled();
  });

  it('正常建孔：孔号 + 参数交给 store.saveBorehole；孔深不手填（total_depth 为 null）', async () => {
    const res = await tool('create_borehole').handler({
      number: 'ZK01',
      orificeX: 10,
      orificeY: 20,
      orificeElevation: 100,
      groundwaterDepth: 5,
      azimuth: 45,
      inclinationAngle: 90,
      measuredDepth: 8,
    });
    expect(res).toMatchObject({ ok: true, id: 5, number: 'ZK01', projectId: 7 });
    const call = saveBorehole.mock.calls[0] as unknown[];
    expect(call[0]).toBeNull();
    expect(call[1]).toMatchObject({
      number: 'ZK01',
      orifice_x: 10,
      orifice_y: 20,
      orifice_elevation: 100,
      groundwater_depth: 5,
      azimuth: 45,
      inclination_angle: 90,
      measured_depth: 8,
      total_depth: null,
    });
  });

  it('孔号重复（归一化后相同）→ 拒绝', async () => {
    useApp.setState({ boreholes: [{ number: 'ZK01' } as never] });
    const res = (await tool('create_borehole').handler({ number: 'zk01' })) as { error?: string };
    expect(res.error).toContain('已有孔号');
    expect(saveBorehole).not.toHaveBeenCalled();
  });

  it('孔号为空/参数不是数字 → 可读错误', async () => {
    const a = (await tool('create_borehole').handler({ number: ' ' })) as { error?: string };
    expect(a.error).toContain('孔号不能为空');
    const b = (await tool('create_borehole').handler({ number: 'ZK09', azimuth: 'nan' })) as { error?: string };
    expect(b.error).toContain('必须是数字');
    expect(saveBorehole).not.toHaveBeenCalled();
  });
});

describe('switch_view', () => {
  it('合法视图：调用 store.setTab 并回显中文名', async () => {
    const res = await tool('switch_view').handler({ view: 'segments' });
    expect(res).toMatchObject({ ok: true, view: 'segments', label: '分段与围岩分类' });
    expect(setTab).toHaveBeenCalledWith('segments');
  });

  it('非法视图 → 可读错误并列出可选值；不调 setTab', async () => {
    const res = (await tool('switch_view').handler({ view: 'nope' })) as { error?: string };
    expect(res.error).toContain('view 必须是这些之一');
    expect(res.error).toContain('segments');
    expect(setTab).not.toHaveBeenCalled();
  });
});

describe('preview_import', () => {
  it('成功解析：返回 previewId / 摘要 / 匹配的孔；调 store.previewFile（带起始深度）', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'zk01' } as never] });
    const res = (await tool('preview_import').handler({
      path: 'C:\\台账\\ZK01.xlsx',
      startDepth: 1.5,
    })) as Record<string, unknown>;
    expect(res).toMatchObject({
      fileName: 'ZK01.xlsx',
      startDepth: 1.5,
      boreholeNo: 'ZK01',
      rowCount: 2,
      blockedCount: 0,
      warningCount: 0,
      segmentCount: 1,
      matchedBorehole: { id: 1, number: 'zk01' },
      unknownHoleNo: false,
      noHoleNoAndNoSelection: false,
    });
    expect(typeof res.previewId).toBe('string');
    expect(previewFile).toHaveBeenCalledWith('C:\\台账\\ZK01.xlsx', 1.5);
  });

  it('解析出错（preview.error）→ 返回可读错误，不发 previewId', async () => {
    previewFile.mockResolvedValueOnce(previewOf({ error: '表头对不上' }));
    const res = (await tool('preview_import').handler({ path: 'C:\\台账\\坏表.xlsx' })) as { error?: string };
    expect(res.error).toBe('表头对不上');
  });

  it('阻断/警告数、问题样例、未匹配/未选孔标记都算对', async () => {
    previewFile.mockResolvedValueOnce(
      previewOf({
        boreholeNo: 'ZK09',
        rows: [
          { rowNumber: 4, runNo: 1, status: 'ok', messages: [] },
          { rowNumber: 5, runNo: 2, status: 'warning', messages: ['平均间距偏大'] },
          { rowNumber: 6, runNo: 3, status: 'blocked', messages: ['段长合计超过进尺'] },
        ] as never,
      }),
    );
    const res = (await tool('preview_import').handler({ path: 'C:\\台账\\ZK09.xlsx' })) as {
      blockedCount: number;
      warningCount: number;
      unknownHoleNo: boolean;
      matchedBorehole: unknown;
      issues: Array<{ rowNumber: number; status: string }>;
    };
    expect(res.blockedCount).toBe(1);
    expect(res.warningCount).toBe(1);
    expect(res.unknownHoleNo).toBe(true);
    expect(res.matchedBorehole).toBeNull();
    expect(res.issues.map((i) => i.status)).toEqual(['warning', 'blocked']);
  });

  it('表内没填孔号且没选中钻孔 → noHoleNoAndNoSelection=true', async () => {
    previewFile.mockResolvedValueOnce(previewOf({ boreholeNo: null }));
    const res = (await tool('preview_import').handler({ path: 'C:\\台账\\无孔号.xlsx' })) as {
      noHoleNoAndNoSelection: boolean;
    };
    expect(res.noHoleNoAndNoSelection).toBe(true);
  });

  it('路径为空 → 错误；previewFile 抛错 → 可读错误', async () => {
    const a = (await tool('preview_import').handler({ path: '  ' })) as { error?: string };
    expect(a.error).toContain('path 不能为空');
    previewFile.mockRejectedValueOnce(new Error('文件不存在'));
    const b = (await tool('preview_import').handler({ path: 'C:\\台账\\X.xlsx' })) as { error?: string };
    expect(b.error).toContain('文件不存在');
  });
});

describe('commit_import', () => {
  async function pid(): Promise<string> {
    const res = (await tool('preview_import').handler({ path: 'C:\\台账\\ZK01.xlsx' })) as { previewId: string };
    return res.previewId;
  }

  it('previewId 不存在/已被消费 → 可读错误', async () => {
    const a = (await tool('commit_import').handler({ previewId: 'nope' })) as { error?: string };
    expect(a.error).toContain('预览不存在或已过期');
  });

  it('有阻断行的预览不能提交（不调 commitImport）', async () => {
    previewFile.mockResolvedValueOnce(
      previewOf({
        rows: [{ rowNumber: 4, runNo: 1, status: 'blocked', messages: ['x'] }] as never,
      }),
    );
    const id = await pid();
    const res = (await tool('commit_import').handler({ previewId: id })) as { error?: string };
    expect(res.error).toContain('阻断');
    expect(commitImport).not.toHaveBeenCalled();
  });

  it('孔号匹配到项目内钻孔：走 commitImport 目标=该孔；默认把孔参数写入；提交后 previewId 失效', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never] });
    const id = await pid();
    const res = await tool('commit_import').handler({ previewId: id });
    expect(res).toMatchObject({ ok: true, boreholeId: 1, createdHole: false, wroteParams: 1, fileName: 'ZK01.xlsx' });
    expect(applyTemplateParams).toHaveBeenCalledWith(1, { collarX: 10 });
    expect(commitImport).toHaveBeenCalledTimes(1);
    const call = commitImport.mock.calls[0] as unknown[];
    expect(call[3]).toBe(1);
    const again = (await tool('commit_import').handler({ previewId: id })) as { error?: string };
    expect(again.error).toContain('不存在或已过期');
  });

  it('孔号不在项目内：必须 allowCreateHole=true；允许后按孔号新建并提交到新孔', async () => {
    const id1 = await pid();
    const deny = (await tool('commit_import').handler({ previewId: id1 })) as { error?: string };
    expect(deny.error).toContain('allowCreateHole');
    expect(createBoreholeFromTemplate).not.toHaveBeenCalled();

    const id2 = await pid();
    const ok = (await tool('commit_import').handler({ previewId: id2, allowCreateHole: true })) as Record<
      string,
      unknown
    >;
    expect(ok).toMatchObject({ ok: true, boreholeId: 99, createdHole: true, wroteParams: 0 });
    expect(createBoreholeFromTemplate).toHaveBeenCalledWith('ZK01', { collarX: 10 });
    expect(applyTemplateParams).not.toHaveBeenCalled();
    expect((commitImport.mock.calls[0] as unknown[])[3]).toBe(99);
  });

  it('表内没填孔号：用 boreholeId / 当前选中孔；两者都没有 → 错误', async () => {
    previewFile.mockResolvedValueOnce(previewOf({ boreholeNo: null }));
    const id0 = await pid();
    const none = (await tool('commit_import').handler({ previewId: id0 })) as { error?: string };
    expect(none.error).toContain('没有指定/选中目标钻孔');
    expect(commitImport).not.toHaveBeenCalled();

    previewFile.mockResolvedValueOnce(previewOf({ boreholeNo: null }));
    useApp.setState({ boreholes: [{ id: 3, number: 'ZK03' } as never] });
    const id1 = await pid();
    const res = await tool('commit_import').handler({ previewId: id1, boreholeId: 3 });
    expect(res).toMatchObject({ ok: true, boreholeId: 3 });

    previewFile.mockResolvedValueOnce(previewOf({ boreholeNo: null }));
    useApp.setState({ boreholes: [{ id: 4, number: 'ZK04' } as never], boreholeId: 4 });
    const id2 = await pid();
    const res2 = await tool('commit_import').handler({ previewId: id2 });
    expect(res2).toMatchObject({ ok: true, boreholeId: 4 });
  });

  it('commitImport 返回 false → 可读错误', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never] });
    commitImport.mockResolvedValueOnce(false);
    const id = await pid();
    const res = (await tool('commit_import').handler({ previewId: id })) as { error?: string };
    expect(res.error).toContain('提交导入失败');
  });
});

describe('update_segment', () => {
  it('改均一性：写回该段（其余参数保持原状），走 saveSegmentEdits，带当前方案名', async () => {
    useApp.setState({
      boreholes: [{ id: 1, number: 'ZK01' } as never],
      boreholeId: 1,
      segments: [segRow()],
    });
    const res = await tool('update_segment').handler({
      segmentId: 11,
      patch: { homogeneity: '均一无软弱夹层' },
    });
    expect(res).toMatchObject({ ok: true, segmentId: 11, boreholeId: 1 });
    expect(saveSegmentEdits).toHaveBeenCalledTimes(1);
    const writes = (saveSegmentEdits.mock.calls[0] as unknown[])[0] as Array<Record<string, unknown>>;
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      id: 11,
      homogeneity: RockHomogeneity.HomogeneousNoWeakLayer,
      rockType: RockType.HardRock,
      hardness: RockHardnessLevel.StrongRock,
      integrityOverride: null,
      f02Profile: defaultConfig().f02Rules.name,
    });
    expect(typeof writes[0].basis).toBe('string');
  });

  it('人工覆盖完整性等级：integrityOverride=较破碎 写回，回显等级', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never], boreholeId: 1, segments: [segRow()] });
    const res = (await tool('update_segment').handler({
      segmentId: 11,
      patch: { integrityOverride: '较破碎' },
    })) as Record<string, unknown>;
    expect(res.integrityLevel).toBe('较破碎');
    const writes = (saveSegmentEdits.mock.calls[0] as unknown[])[0] as Array<Record<string, unknown>>;
    expect(writes[0].integrityOverride).toBe(IntegrityLevel.RelativelyBroken);
  });

  it('patch 为空 / 标签不认识 / integrityOverride 非法 → 可读错误，不写库', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never], boreholeId: 1, segments: [segRow()] });
    const a = (await tool('update_segment').handler({ segmentId: 11, patch: {} })) as { error?: string };
    expect(a.error).toContain('没有任何可改字段');
    const b = (await tool('update_segment').handler({ segmentId: 11, patch: { rockType: '花岗岩' } })) as {
      error?: string;
    };
    expect(b.error).toContain('不认识');
    const c = (await tool('update_segment').handler({
      segmentId: 11,
      patch: { integrityOverride: '乱写' },
    })) as { error?: string };
    expect(c.error).toContain('integrityOverride');
    expect(saveSegmentEdits).not.toHaveBeenCalled();
  });

  it('分段不存在 / 没有数据库 → 可读错误', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never], boreholeId: 1, segments: [segRow()] });
    const miss = (await tool('update_segment').handler({
      segmentId: 999,
      patch: { hardness: '中硬岩' },
    })) as { error?: string };
    expect(miss.error).toContain('没有分段');

    useApp.setState({ db: null });
    const nodb = (await tool('update_segment').handler({
      segmentId: 11,
      patch: { hardness: '中硬岩' },
    })) as { error?: string };
    expect(nodb.error).toContain('数据库未就绪');
  });

  it('别的钻孔的分段：走 deps.listSegments 取数', async () => {
    const listSegments = vi.fn(async () => [segRow({ id: 21, borehole_id: 2 })]);
    const local = buildWriteTools({ listSegments } as unknown as RockCoreEvolveDeps);
    const t = local.find((x) => x.name === 'update_segment');
    if (t == null) throw new Error('缺 update_segment');
    useApp.setState({
      boreholeId: 1,
      boreholes: [{ id: 2, number: 'ZK02' } as never],
      segments: [segRow()],
    });
    const res = await t.handler({ segmentId: 21, boreholeId: 2, patch: { hardness: '中硬岩' } });
    expect(listSegments).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ ok: true, segmentId: 21, boreholeId: 2 });
    expect(saveSegmentEdits).toHaveBeenCalledTimes(1);
  });
});

describe('batch_apply', () => {
  it('按 segmentIds 只改选中的段（一次保存多条写回）', async () => {
    useApp.setState({
      boreholes: [{ id: 1, number: 'ZK01' } as never],
      boreholeId: 1,
      segments: [segRow({ id: 11 }), segRow({ id: 12 }), segRow({ id: 13 })],
    });
    const res = await tool('batch_apply').handler({
      segmentIds: [11, 13],
      patch: { hardness: '中硬岩' },
    });
    expect(res).toMatchObject({ ok: true, updated: 2 });
    const writes = (saveSegmentEdits.mock.calls[0] as unknown[])[0] as Array<{
      id: number;
      hardness: RockHardnessLevel;
    }>;
    expect(writes.map((w) => w.id)).toEqual([11, 13]);
    expect(writes.every((w) => w.hardness === RockHardnessLevel.MediumHardRock)).toBe(true);
  });

  it('all=true 改该孔全部分段', async () => {
    useApp.setState({
      boreholes: [{ id: 1, number: 'ZK01' } as never],
      boreholeId: 1,
      segments: [segRow({ id: 11 }), segRow({ id: 12 }), segRow({ id: 13 })],
    });
    const res = await tool('batch_apply').handler({ all: true, patch: { homogeneity: '有软弱夹层' } });
    expect(res).toMatchObject({ ok: true, updated: 3 });
  });

  it('没给 segmentIds 也没 all / 含 integrityOverride / 候选为空 → 可读错误', async () => {
    useApp.setState({ boreholes: [{ id: 1, number: 'ZK01' } as never], boreholeId: 1, segments: [segRow()] });
    const a = (await tool('batch_apply').handler({ patch: { hardness: '中硬岩' } })) as { error?: string };
    expect(a.error).toContain('segmentIds');
    const b = (await tool('batch_apply').handler({
      all: true,
      patch: { integrityOverride: '完整' },
    })) as { error?: string };
    expect(b.error).toContain('integrityOverride');
    const c = (await tool('batch_apply').handler({ segmentIds: [77], patch: { hardness: '中硬岩' } })) as {
      error?: string;
    };
    expect(c.error).toContain('没有匹配到分段');
    expect(saveSegmentEdits).not.toHaveBeenCalled();
  });
});

describe('recompute_project', () => {
  it('默认 scope=hole → regradeSegments("hole")，返回统计', async () => {
    const res = await tool('recompute_project').handler({});
    expect(res).toMatchObject({ ok: true, scope: 'hole', updated: 2, keptOverride: 1 });
    expect(regradeSegments).toHaveBeenCalledWith('hole');
  });

  it('scope=project → regradeSegments("project")', async () => {
    const res = await tool('recompute_project').handler({ scope: 'project' });
    expect(res).toMatchObject({ ok: true, scope: 'project' });
    expect(regradeSegments).toHaveBeenCalledWith('project');
  });

  it('非法 scope / 重算返回 null / 没有数据库 → 可读错误', async () => {
    const a = (await tool('recompute_project').handler({ scope: 'all' })) as { error?: string };
    expect(a.error).toContain("scope 只能是 'hole' 或 'project'");
    regradeSegments.mockResolvedValueOnce(null);
    const b = (await tool('recompute_project').handler({})) as { error?: string };
    expect(b.error).toContain('重算没有执行');
    useApp.setState({ db: null });
    const c = (await tool('recompute_project').handler({})) as { error?: string };
    expect(c.error).toContain('数据库未就绪');
  });
});

function reportState(): void {
  useApp.setState({
    projectId: 7,
    projects: [
      {
        id: 7,
        project_number: 'P-1',
        name: '演示工程',
        phase: '详细勘察',
        cave_axis_azimuth: 45,
        survey_unit: '',
        compiler: '',
        reviewer: '',
      } as never,
    ],
    boreholes: [
      {
        id: 1,
        project_id: 7,
        number: 'ZK01',
        orifice_elevation: 100,
        total_depth: 1.2,
        measured_depth: 1.2,
        groundwater_depth: 5,
        azimuth: 45,
        inclination_angle: 90,
        orifice_x: 0,
        orifice_y: 0,
        orifice_z: 100,
      } as never,
    ],
    boreholeId: 1,
  });
}

describe('export_report_excel', () => {
  it('本孔：读抬头偏好与每页行数 → buildReportModel → 写盘；返回行数与字节数', async () => {
    reportState();
    const writeFile = vi.fn(async () => undefined);
    const reportWorkbook = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const getSetting = vi.fn(async (_db: unknown, key: string) =>
      key === REPORT_HEADER_PREFS_KEY ? JSON.stringify({ surveyUnit: '某单位', compiler: '甲', reviewer: '乙' }) : '18',
    );
    const listSegments = vi.fn(async () => [segRow()]);
    const local = buildWriteTools({ getSetting, listSegments, writeFile, reportWorkbook } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'export_report_excel');
    if (t == null) throw new Error('缺 export_report_excel');
    const res = (await t.handler({ scope: 'borehole', dest: 'C:\\out\\report.xlsx' })) as Record<string, unknown>;
    expect(res).toMatchObject({ ok: true, dest: 'C:\\out\\report.xlsx', scope: 'borehole', rowsPerPage: 18, bytes: 3 });
    expect(reportWorkbook).toHaveBeenCalledTimes(1);
    expect(writeFile).toHaveBeenCalledWith('C:\\out\\report.xlsx', expect.any(Uint8Array));
    expect(listSegments).toHaveBeenCalledTimes(1);
    expect(getSetting).toHaveBeenCalledWith(expect.anything(), REPORT_ROWS_PER_PAGE_KEY);
    const model = (reportWorkbook.mock.calls[0] as unknown[])[0] as { scope: string; rows: unknown[] };
    expect(model.scope).toBe('borehole');
    expect(Array.isArray(model.rows)).toBe(true);
  });

  it('全项目：走 listProjectSegments（一次查回），钻孔取项目全部', async () => {
    reportState();
    const writeFile = vi.fn(async () => undefined);
    const reportWorkbook = vi.fn(async () => new Uint8Array([9]));
    const listProjectSegments = vi.fn(async () => [segRow()]);
    const local = buildWriteTools({
      getSetting: vi.fn(async () => null),
      listProjectSegments,
      writeFile,
      reportWorkbook,
    } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'export_report_excel');
    if (t == null) throw new Error('缺 export_report_excel');
    const res = await t.handler({ scope: 'project', dest: 'D:\\p.xlsx' });
    expect(res).toMatchObject({ ok: true, scope: 'project' });
    expect(listProjectSegments).toHaveBeenCalledWith(expect.anything(), 7);
  });

  it('dest 为空 / scope 非法 / 没选孔 / 没项目 → 可读错误', async () => {
    reportState();
    const a = (await tool('export_report_excel').handler({ dest: '  ' })) as { error?: string };
    expect(a.error).toContain('dest 不能为空');
    const b = (await tool('export_report_excel').handler({ scope: 'all', dest: 'x.xlsx' })) as { error?: string };
    expect(b.error).toContain("scope 只能是 'borehole' 或 'project'");
    useApp.setState({ boreholeId: null });
    const c = (await tool('export_report_excel').handler({ dest: 'x.xlsx' })) as { error?: string };
    expect(c.error).toContain('当前没有选中钻孔');
    useApp.setState({ projectId: null });
    const d = (await tool('export_report_excel').handler({ dest: 'x.xlsx' })) as { error?: string };
    expect(d.error).toContain('当前没有选中项目');
  });

  it('写盘失败 → 可读错误', async () => {
    reportState();
    const local = buildWriteTools({
      getSetting: vi.fn(async () => null),
      listSegments: vi.fn(async () => [segRow()]),
      reportWorkbook: vi.fn(async () => new Uint8Array([1])),
      writeFile: vi.fn(async () => {
        throw new Error('磁盘只读');
      }),
    } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'export_report_excel');
    if (t == null) throw new Error('缺 export_report_excel');
    const res = (await t.handler({ dest: 'C:\\out\\x.xlsx' })) as { error?: string };
    expect(res.error).toContain('导出失败');
    expect(res.error).toContain('磁盘只读');
  });
});

describe('backup_now', () => {
  const info = {
    path: 'x',
    size_bytes: 2048,
    sqlite_version: '3',
    schema_version: 9,
    table_count: 7,
    integrity: 'ok',
  };

  it('传了 dest：backupDatabase(dest) → recordBackup → refreshDbStatus；返回体积摘要', async () => {
    const backupDatabase = vi.fn(async () => info);
    const recordBackupSpy = vi.fn(async () => undefined);
    const refreshDbStatus = vi.fn(async () => undefined);
    useApp.setState({ refreshDbStatus: refreshDbStatus as never });
    const local = buildWriteTools({
      backupDatabase,
      recordBackup: recordBackupSpy,
    } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'backup_now');
    if (t == null) throw new Error('缺 backup_now');
    const res = await t.handler({ dest: 'C:\\bak\\a.db' });
    expect(res).toMatchObject({
      ok: true,
      dest: 'C:\\bak\\a.db',
      sizeBytes: 2048,
      tableCount: 7,
      integrity: 'ok',
    });
    expect(backupDatabase).toHaveBeenCalledWith('C:\\bak\\a.db');
    expect(recordBackupSpy).toHaveBeenCalledTimes(1);
    expect(refreshDbStatus).toHaveBeenCalledTimes(1);
  });

  it('没传 dest：写到数据库同目录 + rockcore-备份-<时间戳>.db', async () => {
    const backupDatabase = vi.fn(async () => info);
    const local = buildWriteTools({
      backupDatabase,
      recordBackup: vi.fn(async () => undefined),
    } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'backup_now');
    if (t == null) throw new Error('缺 backup_now');
    useApp.setState({
      dbStatus: { dbPath: 'C:\\data\\rockcore.db' } as never,
      refreshDbStatus: vi.fn(async () => undefined) as never,
    });
    const res = (await t.handler({})) as { dest: string; ok: boolean };
    expect(res.ok).toBe(true);
    expect(res.dest).toContain('C:\\data\\');
    expect(res.dest).toContain('rockcore-备份-');
    expect(backupDatabase).toHaveBeenCalledWith(res.dest);
  });

  it('没 dest 且拿不到 dbPath → 可读错误；备份抛错 → 可读错误', async () => {
    const local = buildWriteTools({
      backupDatabase: vi.fn(async () => {
        throw new Error('磁盘满');
      }),
      recordBackup: vi.fn(async () => undefined),
    } as unknown as WriteToolDeps);
    const t = local.find((x) => x.name === 'backup_now');
    if (t == null) throw new Error('缺 backup_now');
    useApp.setState({ dbStatus: null });
    const a = (await t.handler({})) as { error?: string };
    expect(a.error).toContain('dest');
    const b = (await t.handler({ dest: 'C:\\bak\\b.db' })) as { error?: string };
    expect(b.error).toContain('备份失败');
  });
});

function settingsDb(): { db: Sql; store: Map<string, string> } {
  const store = new Map<string, string>();
  const db: Sql = {
    execute: async (sql: string, bind?: unknown[]) => {
      if (sql.includes('INSERT INTO settings') && bind != null) store.set(String(bind[0]), String(bind[1]));
      return null;
    },
    select: async <T>(sql: string, bind?: unknown[]): Promise<T[]> =>
      (sql.includes('FROM settings') && bind != null && store.has(String(bind[0]))
        ? [{ value: store.get(String(bind[0])) }]
        : []) as unknown as T[],
    transaction: async () => 0,
  };
  return { db, store };
}

describe('write_plugin', () => {
  it('保存插件（manifest + main.js + 索引）但不自动启用；重名/覆盖/缺 activate/非法 id/空 code 都有可读结果', async () => {
    const { db, store } = settingsDb();
    useApp.setState({ db });
    const code =
      'export function activate(ctx){ ctx.registerCommand({ id: "hi", title: "打个招呼", run: () => {} }); }';
    const res = await tool('write_plugin').handler({ id: 'hello', name: '问好插件', version: '1.0.0', code });
    expect(res).toMatchObject({ ok: true, id: 'hello', name: '问好插件', needEnable: true });
    expect(JSON.parse(store.get('evolve.plugin.hello.plugin.json') ?? '{}')).toMatchObject({
      id: 'hello',
      name: '问好插件',
      version: '1.0.0',
      main: 'main.js',
    });
    expect(store.get('evolve.plugin.hello.main.js')).toContain('activate');
    expect(JSON.parse(store.get('evolve.plugins.index') ?? '[]')).toEqual(['hello']);

    const again = (await tool('write_plugin').handler({
      id: 'hello',
      name: '问好插件',
      version: '1.0.0',
      code,
    })) as { error?: string };
    expect(again.error).toContain('overwrite');

    const over = (await tool('write_plugin').handler({
      id: 'hello',
      name: '问好插件2',
      version: '1.0.1',
      code,
      overwrite: true,
    })) as Record<string, unknown>;
    expect(over).toMatchObject({ ok: true, needEnable: true });
    expect(JSON.parse(store.get('evolve.plugin.hello.plugin.json') ?? '{}')).toMatchObject({
      name: '问好插件2',
      version: '1.0.1',
    });

    const noAct = (await tool('write_plugin').handler({
      id: 'noact',
      name: 'x',
      version: '1.0.0',
      code: 'export const a = 1;',
    })) as { error?: string };
    expect(noAct.error).toContain('activate');
    const badId = (await tool('write_plugin').handler({
      id: 'Bad ID',
      name: 'x',
      version: '1.0.0',
      code: 'activate',
    })) as { error?: string };
    expect(badId.error).toContain('id');
    const empty = (await tool('write_plugin').handler({
      id: 'z',
      name: 'x',
      version: '1.0.0',
      code: '   ',
    })) as { error?: string };
    expect(empty.error).toContain('code 不能为空');
    expect(JSON.parse(store.get('evolve.plugins.index') ?? '[]')).toEqual(['hello']);
  });
});
