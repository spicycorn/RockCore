// @vitest-environment jsdom
/**
 * 导入链路的交互用例（计划 9·S4）。
 *
 * 这一页最要命的不是算错，而是**放行错了**：阻断行还在就能写库、孔号对不上就静默写进别的孔、
 * 写库失败却什么都不说。这些都属于"按钮该不该亮、亮了之后是否只调一次、失败有没有话说"，
 * 纯函数用例覆盖不到，所以在这里用真实渲染来卡。
 *
 * 桌面壳的 Tauri 调用一律打桩：本仓库约定"引擎只产出字节、写盘走 UI 层"，
 * 桩掉文件对话框与 invoke 不影响被断言的业务分支。
 */

import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 必须在 import 组件之前挂好桩：这些模块在 import 阶段就会创建 Tauri 客户端
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

import { ImportFlowHost, startImport } from '../ImportFlow';
import { useApp } from '../../store/app';
import type { BoreholeRow } from '../../db/repos';
import type { ImportPreview, ImportRow } from '../../engine/excelImport';

const hole = (over: Partial<BoreholeRow> = {}): BoreholeRow =>
  ({
    id: 1,
    project_id: 7,
    number: 'ZK1',
    orifice_x: 0,
    orifice_y: 0,
    orifice_elevation: 500,
    azimuth: null,
    inclination_angle: null,
    total_depth: 10,
    remark: '',
    created_at: '2026-12-18',
    updated_at: '2026-12-18',
    ...over,
  }) as unknown as BoreholeRow;

/**
 * 预览行要按界面真正读到的字段造：ImportPreviewRow 会直接对 avgSpacingCm / totalPieces 一类的值
 * 做数值处理，字段留 undefined 会在渲染里炸掉——那种红是"用例造数据偷懒"，不是被测代码的问题。
 */
const row = (status: ImportRow['status'], over: Partial<ImportRow> = {}): ImportRow =>
  ({
    rowNumber: 4,
    runNo: 1,
    runLengthM: 1.5,
    runTotalLengthM: 3,
    depthStart: 0,
    depthEnd: 1.5,
    fragCount: 0,
    fragLengthCm: 0,
    broken: false,
    pieces: [150],
    runRowCount: 1,
    runPartIndex: 1,
    pieceCount: 1,
    totalLengthCm: 150,
    rqd: 80,
    recoveryPct: 100,
    avgSpacingCm: 20,
    totalPieces: 1,
    segmentNo: 1,
    level: 2,
    hardness: 0,
    rockType: 0,
    structureType: 0,
    messages: [],
    status,
    ...over,
  }) as unknown as ImportRow;

function preview(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    error: null,
    rows: [row('ok'), row('ok')],
    segments: [],
    segmentNote: '归并 2 段',
    dataQualityNotes: [],
    boreholeNo: null,
    holeParams: {},
    holeParamIssues: [],
    ...over,
  };
}

/** 把界面需要的 store 状态灌进去，并把三个动作换成 spies（不碰数据库、不碰磁盘） */
function mountWith(args: {
  previewValue: ImportPreview;
  boreholes?: BoreholeRow[];
  commit?: () => Promise<void>;
  /** false = 模拟"左侧没选中任何钻孔"（表内有孔号仍可导入；没填孔号时不可确认，绝不猜写进哪个孔） */
  selected?: boolean;
}) {
  const spies = {
    previewFile: vi.fn(async (): Promise<ImportPreview> => args.previewValue),
    commitImport: vi.fn(async (..._a: unknown[]): Promise<void> => {
      if (args.commit) await args.commit();
    }),
    createBoreholeFromTemplate: vi.fn(async (..._a: unknown[]): Promise<number | null> => 99),
    applyTemplateParams: vi.fn(async (..._a: unknown[]): Promise<number> => 0),
    toast: vi.fn(),
  };
  const selected = args.selected ?? true;
  useApp.setState({
    db: null,
    projectId: 7,
    projects: [{ id: 7, name: '测试工程', cave_axis_azimuth: null, created_at: '', updated_at: '' } as never],
    boreholes: args.boreholes ?? (selected ? [hole()] : []),
    boreholeId: selected ? 1 : null,
    previewFile: spies.previewFile as never,
    commitImport: spies.commitImport as never,
    createBoreholeFromTemplate: spies.createBoreholeFromTemplate as never,
    applyTemplateParams: spies.applyTemplateParams as never,
    toast: spies.toast as never,
  });
  render(<ImportFlowHost />);
  return spies;
}

const confirmButton = (): HTMLButtonElement => screen.getByRole('button', { name: '确认导入' }) as HTMLButtonElement;

async function openDialog(): Promise<void> {
  startImport('C:\\台账\\ZK1.xlsx');
  await waitFor(() => {
    expect(screen.getByRole('button', { name: '确认导入' })).toBeTruthy();
  });
}

beforeEach(() => {
  useApp.setState({ boreholeId: null, boreholes: [], projectId: null, projects: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('导入预览的放行闸门', () => {
  it('没选中钻孔且表内没填孔号：预览照开，但「确认导入」是灰的并说清原因（不猜写进哪个孔）', async () => {
    const spies = mountWith({ previewValue: preview(), selected: false });
    startImport('C:\\台账\\ZK1.xlsx');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '确认导入' })).toBeTruthy();
    });
    expect(spies.previewFile).toHaveBeenCalledTimes(1);
    const btn = confirmButton();
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain('表内没填孔号');
    expect(screen.getByText(/左侧也没有选中钻孔/)).toBeTruthy();
  });

  it('没选中钻孔也能导入：表内孔号对得上就直接写进那个孔（不需要先建孔/先选孔）', async () => {
    const spies = mountWith({
      previewValue: preview({ boreholeNo: 'ZK2' }),
      selected: false,
      boreholes: [hole({ id: 2, number: 'ZK2' })],
    });
    await openDialog();
    expect(screen.queryByText(/项目内无此孔号/)).toBeNull();
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    await waitFor(() => {
      expect(spies.commitImport).toHaveBeenCalledTimes(1);
    });
    expect(spies.commitImport.mock.calls[0][3]).toBe(2);
  });

  it('没选中钻孔 + 陌生孔号：勾选「按该孔号新建钻孔」才放行，提交时先建孔再把新孔 id 传给 commitImport', async () => {
    const spies = mountWith({ previewValue: preview({ boreholeNo: 'ZK9' }), selected: false, boreholes: [] });
    await openDialog();
    expect(confirmButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /按该孔号新建钻孔/ }));
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    await waitFor(() => {
      expect(spies.createBoreholeFromTemplate).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(spies.commitImport).toHaveBeenCalledTimes(1);
    });
    expect(spies.commitImport.mock.calls[0][3]).toBe(99);
  });

  it('左侧选了别的孔也按表内孔号写入对应孔（参数也写到对应孔，不写选中孔）', async () => {
    const spies = mountWith({
      previewValue: preview({ boreholeNo: 'ZK2', holeParams: { collarX: 12 } }),
      boreholes: [hole({ id: 1, number: 'ZK1' }), hole({ id: 2, number: 'ZK2' })],
    });
    await openDialog();
    expect(screen.getByText(/与左侧选中的「ZK1」不同/)).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() => {
      expect(spies.applyTemplateParams).toHaveBeenCalledTimes(1);
    });
    expect(spies.applyTemplateParams.mock.calls[0][0]).toBe(2);
    await waitFor(() => {
      expect(spies.commitImport).toHaveBeenCalledTimes(1);
    });
    expect(spies.commitImport.mock.calls[0][3]).toBe(2);
  });

  it('有阻断行时「确认导入」必须是灰的，并且鼠标悬停说清为什么', async () => {
    mountWith({ previewValue: preview({ rows: [row('ok'), row('blocked'), row('blocked')] }) });
    await openDialog();
    const btn = confirmButton();
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain('存在阻断问题行');
    expect(screen.getByText(/阻断 2 · 警告 0/)).toBeTruthy();
  });

  it('只有警告行不拦提交：按钮可点（红黄分级不是"有黄就不许走"）', async () => {
    mountWith({ previewValue: preview({ rows: [row('ok'), row('warning')] }) });
    await openDialog();
    expect(confirmButton().disabled).toBe(false);
    expect(screen.getByText(/阻断 0 · 警告 1/)).toBeTruthy();
  });

  it('表内孔号在项目里不存在时默认不可导入；勾上「按该孔号新建钻孔」才放行', async () => {
    mountWith({ previewValue: preview({ boreholeNo: 'ZK9' }), boreholes: [hole({ number: 'ZK1' })] });
    await openDialog();
    const btn = confirmButton();
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain('勾选「按该孔号新建钻孔」');

    const box = screen.getByRole('checkbox', { name: /按该孔号新建钻孔/ }) as HTMLInputElement;
    fireEvent.click(box);
    expect(confirmButton().disabled).toBe(false);
  });

  it('点确认只写一次库；写库抛错必须落在提示上，而不是静悄悄', async () => {
    const spies = mountWith({
      previewValue: preview(),
      commit: async (): Promise<void> => {
        throw new Error('磁盘只读');
      },
    });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => {
      expect(spies.commitImport).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledWith('error', expect.stringContaining('磁盘只读'));
    });
  });

  it('解析本身失败时不开对话框，只报一次错', async () => {
    const spies = { toast: vi.fn() };
    useApp.setState({
      db: null,
      projectId: 7,
      boreholes: [hole()],
      boreholeId: 1,
      previewFile: vi.fn(async (): Promise<ImportPreview> => {
        throw new Error('表头对不上');
      }) as never,
      commitImport: vi.fn() as never,
      toast: spies.toast as never,
    });
    render(<ImportFlowHost />);
    startImport('C:\\台账\\坏表.xlsx');
    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledWith('error', expect.stringContaining('表头对不上'));
    });
    expect(screen.queryByRole('button', { name: '确认导入' })).toBeNull();
  });
});
