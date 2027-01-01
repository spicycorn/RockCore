// @vitest-environment jsdom
/**
 * 分段页的交互用例。
 *
 * 这一页的风险不在算错围岩类别（引擎用例守着），而在**编辑态的生命周期**：
 * 草稿改了没保存就切孔、批量应用完以为已落库、带着草稿去合并把编辑冲掉——
 * 这三种都只在"人点了几下之后"才暴露，所以必须真渲染真点击来卡。
 */

import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

import { SegmentsView } from '../SegmentsView';
import { ConfirmHost } from '../../components/ui';
import { useApp } from '../../store/app';
import { defaultConfig } from '../../engine/config';
import type { BoreholeRow, SegmentRow } from '../../db';
import { IntegrityLevel } from '../../engine/enums';

const hole = (id: number, number: string): BoreholeRow =>
  ({
    id,
    project_id: 7,
    number,
    orifice_x: 0,
    orifice_y: 0,
    orifice_elevation: 500,
    azimuth: null,
    inclination_angle: null,
    total_depth: 20,
    remark: '',
    created_at: '2026-12-18',
    updated_at: '2026-12-18',
  }) as unknown as BoreholeRow;

/** 分段行：字段口径照搬 db 测试里的构造器，参数齐全才能走完整的围岩分类 */
const seg = (id: number, seq: number, boreholeId: number, depthStart: number, depthEnd: number): SegmentRow =>
  ({
    id,
    borehole_id: boreholeId,
    batch_id: 1,
    seq,
    depth_start: depthStart,
    depth_end: depthEnd,
    thickness_m: Math.round((depthEnd - depthStart) * 10000) / 10000,
    run_count: 2,
    total_pieces: 10,
    spacing_cm: 20,
    rqd: 50,
    integrity_level: IntegrityLevel.Poor,
    integrity_override: null,
    rock_type: 1,
    structure_type: 1,
    hardness: 1,
    homogeneity: 1,
    groundwater: 1,
    cave_angle_lt30: 0,
    rock_class: 3,
    basis: '自动',
    adjust_note: null,
    updated_at: '2026-01-01T00:00:00.000Z',
  }) as unknown as SegmentRow;

/** 三孔里两孔有数据：用来验证"切孔不带走草稿" */
/** 落库写入的形状只取断言用得到的两列（保存时全量重算，草稿只影响覆盖列） */
type SegmentWrite = { id: number; integrityOverride: number | null };

function mount(args: { boreholeId?: number } = {}) {
  const boreholeId = args.boreholeId ?? 1;
  const spies = {
    saveSegmentEdits: vi.fn(async (_writes: SegmentWrite[]): Promise<void> => undefined),
    mergeSegmentsAt: vi.fn(async (): Promise<void> => undefined),
    splitSegmentAt: vi.fn(async (): Promise<void> => undefined),
    previewSegmentSplit: vi.fn(async () => null) as unknown as ReturnType<typeof vi.fn>,
    toast: vi.fn(),
  };
  useApp.setState({
    db: null,
    projectId: 7,
    projects: [{ id: 7, name: '测试工程', cave_axis_azimuth: null, created_at: '', updated_at: '' } as never],
    boreholes: [hole(1, 'ZK1'), hole(2, 'ZK2')],
    boreholeId,
    // 用真实的出厂配置，不在测试里自己编一套判定阈值
    config: defaultConfig(),
    segments: [seg(11, 1, boreholeId, 0, 2), seg(12, 2, boreholeId, 2, 4), seg(13, 3, boreholeId, 4, 6)],
    saveSegmentEdits: spies.saveSegmentEdits as never,
    mergeSegmentsAt: spies.mergeSegmentsAt as never,
    splitSegmentAt: spies.splitSegmentAt as never,
    previewSegmentSplit: spies.previewSegmentSplit as never,
    toast: spies.toast as never,
  });
  const view = render(
    <>
      <SegmentsView />
      <ConfirmHost />
    </>,
  );
  return { ...spies, ...view };
}

const rowBoxes = (container: HTMLElement): HTMLInputElement[] =>
  Array.from(container.querySelectorAll('tbody tr input[type="checkbox"]')) as HTMLInputElement[];

const rowSelects = (container: HTMLElement, rowIndex = 0): HTMLSelectElement[] =>
  Array.from(container.querySelectorAll('tbody tr')[rowIndex].querySelectorAll('select')) as HTMLSelectElement[];

const saveButton = (): HTMLButtonElement => screen.getByRole('button', { name: /^保存/ }) as HTMLButtonElement;

/** 下拉当前选中的那条文案：回显对不对，看的是这一条，不是 option 列表 */
const selectedText = (sel: HTMLSelectElement): string => sel.selectedOptions[0]?.textContent ?? '';

beforeEach(() => {
  useApp.setState({ boreholeId: null, segments: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('分段页的编辑态生命周期', () => {
  it('改一格完整性覆盖：保存键从灰变亮，落库带上这条覆盖，保存后又变灰', async () => {
    const { container, saveSegmentEdits, toast } = mount();
    // 打开页面时没有任何草稿，保存键必须是灰的（否则会误以为有待保存的东西）
    expect(saveButton().disabled).toBe(true);

    const levelSel = rowSelects(container)[0];
    fireEvent.change(levelSel, { target: { value: String(IntegrityLevel.RelativelyBroken) } });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });

    fireEvent.click(saveButton());
    await waitFor(() => {
      expect(saveSegmentEdits).toHaveBeenCalledTimes(1);
    });
    const writes = saveSegmentEdits.mock.calls[0][0];
    const patched = writes.find((w) => w.id === 11);
    expect(patched?.integrityOverride).toBe(IntegrityLevel.RelativelyBroken);
    // 没动过的段不能被顺手写上覆盖（人判一次算一次，不能因为保存别的段就把它们也变成人工指定）
    expect(writes.find((w) => w.id === 12)?.integrityOverride).toBeNull();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(true);
    });
    expect(toast).toHaveBeenCalledWith('success', expect.stringContaining('已保存'));
  });

  it('完整程度那一格回显的是「有没有人工覆盖」：没覆盖过的段不许显示成「覆盖：」', () => {
    const { container } = mount();
    const levelSel = rowSelects(container)[0];
    // 这段库里 integrity_override 为 null：自动判出的等级只能出现在「自动：」那条的文案里，
    // 不能拿生效等级当选中值——否则界面上把软件判的读成人指定的，与报表「人工」列自相矛盾
    expect(levelSel.value).toBe('auto');
    expect(selectedText(levelSel)).toMatch(/^自动：/);

    fireEvent.change(levelSel, { target: { value: String(IntegrityLevel.Broken) } });
    expect(levelSel.value).toBe(String(IntegrityLevel.Broken));
    expect(selectedText(levelSel)).toMatch(/^覆盖：/);
  });

  it('草稿还没保存就切孔：草稿必须作废，不能把 A 孔的编辑带进 B 孔', async () => {
    const { container, saveSegmentEdits } = mount();
    fireEvent.change(rowSelects(container)[0], { target: { value: String(IntegrityLevel.Broken) } });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });

    useApp.setState({
      boreholeId: 2,
      segments: [seg(21, 1, 2, 0, 3), seg(22, 2, 2, 3, 6)],
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(true);
    });
    expect(saveSegmentEdits).not.toHaveBeenCalled();
  });

  it('批量应用只改草稿、不落库，并明说"未保存"', async () => {
    const { container, saveSegmentEdits, toast } = mount();
    const boxes = rowBoxes(container);
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    const batchBtn = screen.getByRole('button', { name: /^批量应用/ }) as HTMLButtonElement;
    expect(batchBtn.disabled).toBe(false);
    expect(batchBtn.textContent).toContain('2');
    fireEvent.click(batchBtn);

    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith('info', expect.stringContaining('已应用到 2 段'));
    });
    expect(toast.mock.calls.some((c) => String(c[1]).includes('未保存'))).toBe(true);
    expect(saveSegmentEdits).not.toHaveBeenCalled();
    // 应用完必须把「保存」点亮，否则人以为已经落库
    expect(saveButton().disabled).toBe(false);
  });

  it('带着草稿点「合并勾选」：先弹软件内确认，没确认绝不动库', async () => {
    const { container, mergeSegmentsAt } = mount();
    fireEvent.change(rowSelects(container)[0], { target: { value: String(IntegrityLevel.Broken) } });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    const boxes = rowBoxes(container);
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);

    fireEvent.click(screen.getByRole('button', { name: /^合并勾选/ }));
    await waitFor(() => {
      expect(screen.getByText('分段有未保存的修改')).toBeTruthy();
    });
    expect(mergeSegmentsAt).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '回去先保存' }));
    await waitFor(() => {
      expect(screen.queryByText('分段有未保存的修改')).toBeNull();
    });
    expect(mergeSegmentsAt).not.toHaveBeenCalled();
  });
});
