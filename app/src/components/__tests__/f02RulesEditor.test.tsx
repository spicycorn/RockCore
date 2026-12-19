// @vitest-environment jsdom
/**
 * 判定方案编辑区的交互用例（计划 10·S6）。
 *
 * 本机没有 Rust 工具链，桌面壳跑不起来（台账 B 组），所以界面只能验到"该不该亮、
 * 点了是不是只调一次、有没有二次确认"这一层；真正的判定正确性由引擎用例守着。
 * 这里守的是三条最容易出事的行为：内置方案改不动、冲突方案摆在眼前、删东西必须先确认。
 */

import { fireEvent, render, screen, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null), save: vi.fn(async () => null) }));

import { F02ProfilesSection } from '../F02RulesEditor';
import { useApp } from '../../store/app';
import { builtinF02RuleSet, cloneF02RuleSet, type F02RuleSet } from '../../engine/f02Rules';
import { builtinProfileName, ensureProfiles } from '../../engine/config';
import { IntegrityLevel, RockClass, RockStructureType, RockType } from '../../engine/enums';

const custom = (): F02RuleSet => ({ ...cloneF02RuleSet(builtinF02RuleSet()), name: '甲工程习惯', builtin: false });

function mount(props?: Partial<Parameters<typeof F02ProfilesSection>[0]>) {
  const toast = vi.fn();
  useApp.setState({ toast: toast as never });
  // spy 必须带上真实签名：写成裸 vi.fn() 会把 mock.calls 的返回值染成 any，
  // 后面每个断言都被 lint 判成"不安全调用"，等于把类型保护整条丢掉
  const onRules = vi.fn<(set: F02RuleSet) => void>();
  const onProfiles = vi.fn<(list: F02RuleSet[]) => void>();
  const base: Parameters<typeof F02ProfilesSection>[0] = {
    rules: builtinF02RuleSet(),
    profiles: ensureProfiles(null).profiles,
    onRules,
    onProfiles,
  };
  const view = render(<F02ProfilesSection {...base} {...props} />);
  return { toast, onRules, onProfiles, ...view };
}

const ruleRows = (container: HTMLElement): HTMLTableRowElement[] =>
  Array.from(container.querySelectorAll('tbody tr')) as HTMLTableRowElement[];

const buttonsIn = (row: HTMLTableRowElement): HTMLButtonElement[] =>
  Array.from(row.querySelectorAll('button')) as HTMLButtonElement[];

const btn = (name: RegExp): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => {
  useApp.setState({ toast: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('内置方案只读', () => {
  it('生效方案是内置时：编辑 / 删规则 / 新增规则 / 上下调序全部灰掉，并给出改法提示', () => {
    const { container } = mount();
    const first = ruleRows(container)[0];
    const [up, down, edit, del] = buttonsIn(first);
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(true);
    expect(edit.disabled).toBe(true);
    expect(del.disabled).toBe(true);
    expect(btn(/新增规则/).disabled).toBe(true);
    expect(screen.getByText(/内置方案只读/)).toBeTruthy();
    // 内置方案没有"删除该方案"的入口可用
    expect(btn(/删除该方案/).disabled).toBe(true);
  });

  it('切到自己另存的方案后，同一批按钮立刻可用', () => {
    const set = custom();
    const { container } = mount({ rules: set, profiles: [...ensureProfiles(null).profiles, set] });
    const [up, down, edit, del] = buttonsIn(ruleRows(container)[0]);
    expect(edit.disabled).toBe(false);
    expect(del.disabled).toBe(false);
    expect(down.disabled).toBe(false);
    expect(up.disabled).toBe(true); // 第一行仍然不能上移
    expect(btn(/删除该方案/).disabled).toBe(false);
  });
});

describe('方案的另存与切换', () => {
  it('另存为自定义方案：先弹对话框，确定后清单和生效方案各回调一次，新方案可改', () => {
    const { onRules, onProfiles } = mount();
    fireEvent.click(btn(/另存为自定义方案/));
    const nameInput = screen.getByLabelText('方案名') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '乙方案' } });
    fireEvent.click(within(screen.getByRole('dialog') as HTMLElement).getByRole('button', { name: '确定' }));

    expect(onProfiles).toHaveBeenCalledTimes(1);
    expect(onProfiles.mock.calls[0][0].map((p: F02RuleSet) => p.name)).toEqual([builtinProfileName(), '乙方案']);
    expect(onRules).toHaveBeenCalledTimes(1);
    expect(onRules.mock.calls[0][0].name).toBe('乙方案');
    expect(onRules.mock.calls[0][0].builtin).toBe(false);
  });

  it('方案名留空不让过：不回调、给错误提示（方案名要进溯源列，空名等于溯源失效）', () => {
    const { onRules, onProfiles, toast } = mount();
    fireEvent.click(btn(/另存为自定义方案/));
    fireEvent.change(screen.getByLabelText('方案名'), { target: { value: '   ' } });
    fireEvent.click(within(screen.getByRole('dialog') as HTMLElement).getByRole('button', { name: '确定' }));
    expect(onProfiles).not.toHaveBeenCalled();
    expect(onRules).not.toHaveBeenCalled();
    expect(toast.mock.calls.some((c) => c[0] === 'error' && String(c[1]).includes('不能为空'))).toBe(true);
  });
});

describe('冲突必须摆在保存之前', () => {
  it('同一格两条规则：页面直接点名是哪一格，并说明保存会被挡住', () => {
    const base = builtinF02RuleSet();
    const dupSet: F02RuleSet = {
      ...cloneF02RuleSet(base),
      name: '冲突方案',
      builtin: false,
      rules: [...base.rules, { ...cloneF02RuleSet(base).rules[1], no: 77 }],
    };
    mount({ rules: dupSet, profiles: [...ensureProfiles(null).profiles, dupSet] });
    // 标题里插了错误条数（React 会把它拆成多个文本节点），所以整段取 textContent 判
    expect(document.body.textContent).toContain('处会让判定不确定，保存会被挡住');
    expect(document.body.textContent).toContain('硬质岩·块状结构·较完整');
  });
});

describe('删除与恢复都要二次确认', () => {
  it('点"删"只弹确认框；确认后才少一条规则，取消则一条不动', () => {
    const set = custom();
    const { container, onRules } = mount({ rules: set, profiles: [...ensureProfiles(null).profiles, set] });
    const before = set.rules.length;

    fireEvent.click(buttonsIn(ruleRows(container)[0])[3]);
    expect(onRules).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('dialog') as HTMLElement).getByRole('button', { name: '取消' }));
    expect(onRules).not.toHaveBeenCalled();

    fireEvent.click(buttonsIn(ruleRows(container)[0])[3]);
    fireEvent.click(within(screen.getByRole('dialog') as HTMLElement).getByRole('button', { name: '删除' }));
    expect(onRules).toHaveBeenCalledTimes(1);
    expect(onRules.mock.calls[0][0].rules).toHaveLength(before - 1);
  });

  it('恢复内置口径：确认回调拿到内置方案（自定义方案本身不会被删）', () => {
    const set = custom();
    const profiles = [...ensureProfiles(null).profiles, set];
    const { onRules, onProfiles } = mount({ rules: set, profiles });
    fireEvent.click(btn(/恢复内置口径/));
    fireEvent.click(within(screen.getByRole('dialog') as HTMLElement).getByRole('button', { name: '恢复' }));
    expect(onRules).toHaveBeenCalledTimes(1);
    expect(onRules.mock.calls[0][0].name).toBe(builtinProfileName());
    expect(onRules.mock.calls[0][0].builtin).toBe(true);
    expect(onProfiles).not.toHaveBeenCalled();
  });
});

describe('规则编辑器', () => {
  it('改一条分支的结论类别：确定后回调里的规则带上新类别', () => {
    const set = custom();
    const { container, onRules } = mount({ rules: set, profiles: [...ensureProfiles(null).profiles, set] });
    fireEvent.click(buttonsIn(ruleRows(container)[0])[2]); // 编辑
    const dialog = screen.getByRole('dialog') as HTMLElement;
    // 分支行里第 5 个下拉是围岩类别（坚硬程度/地下水/均一性/夹角/类别）
    const classSel = within(dialog).getByLabelText('分支 1 围岩类别') as HTMLSelectElement;
    fireEvent.change(classSel, { target: { value: String(RockClass.I) } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确定' }));

    expect(onRules).toHaveBeenCalledTimes(1);
    expect(onRules.mock.calls[0][0].rules[0].branches[0].rockClass).toBe(RockClass.I);
  });

  it('条件选"不限"就是把该条件撤掉（撤光即兜底分支），不再受前面条件约束', () => {
    const set: F02RuleSet = {
      ...cloneF02RuleSet(builtinF02RuleSet()),
      name: '乙方案',
      builtin: false,
      rules: [
        {
          no: 1,
          rock: RockType.HardRock,
          structure: RockStructureType.Blocky,
          integrity: IntegrityLevel.RelativelyIntact,
          branches: [{ when: { hardness: 1 }, rockClass: RockClass.II, basis: '坚硬岩 → Ⅱ类' }],
        },
      ],
    };
    const { container, onRules } = mount({ rules: set, profiles: [...ensureProfiles(null).profiles, set] });
    fireEvent.click(buttonsIn(ruleRows(container)[0])[2]);
    const dialog = screen.getByRole('dialog') as HTMLElement;
    // 坚硬程度 → 不限
    fireEvent.change(within(dialog).getByLabelText('分支 1 坚硬程度条件'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确定' }));
    expect(onRules.mock.calls[0][0].rules[0].branches[0].when).toBeUndefined();
  });

  it('最后一条分支删不掉：否则这一格会永远判不出类别', () => {
    const set: F02RuleSet = {
      ...cloneF02RuleSet(builtinF02RuleSet()),
      name: '乙方案',
      builtin: false,
      rules: [
        {
          no: 1,
          rock: RockType.HardRock,
          structure: RockStructureType.Blocky,
          integrity: IntegrityLevel.RelativelyIntact,
          branches: [{ rockClass: RockClass.II, basis: '唯一分支' }],
        },
      ],
    };
    const { container } = mount({ rules: set, profiles: [...ensureProfiles(null).profiles, set] });
    fireEvent.click(buttonsIn(ruleRows(container)[0])[2]);
    const dialog = screen.getByRole('dialog') as HTMLElement;
    const del = within(dialog)
      .getAllByRole('button')
      .find((b) => b.textContent === '×') as HTMLButtonElement | undefined;
    expect(del?.disabled).toBe(true);
  });
});
