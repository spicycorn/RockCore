/**
 * 判定方案与表 F.0.2 规则编辑区（计划 10·S4）。
 *
 * 三条规矩写在这里，不靠用户自觉：
 * ① 内置方案只读——要改必须先「另存为自定义方案」，规范口径永远留着一份干净的可以回去；
 * ② 编辑只动设置页草稿，点「保存设置」才落库；落库前先过 validateF02RuleSet，
 *    有冲突就逐条列出（指出是哪一格）、一条都不写；
 * ③ 删方案、删规则、恢复内置一律走软件内 AppDialog 二次确认，绝不用系统 confirm。
 */

import { useMemo, useState } from 'react';
import {
  builtinF02RuleSet,
  cloneF02RuleSet,
  describeF02Rule,
  validateF02RuleSet,
  type F02Branch,
  type F02CondField,
  type F02Rule,
  type F02RuleSet,
  type F02When,
} from '../engine/f02Rules';
import { isBuiltinProfile, removeProfile, upsertProfile } from '../engine/config';
import {
  IntegrityLevel,
  RockClass,
  RockHardnessLevel,
  RockHomogeneity,
  RockStructureType,
  RockType,
  integrityLevelLabel,
  rockClassText,
  rockHardnessLabel,
  rockHomogeneityLabel,
  rockStructureLabel,
  rockTypeLabel,
} from '../engine/enums';
import { AppDialog, Button, Field, Select, TextInput } from './ui';
import { useApp } from '../store/app';

/** 枚举 → 下拉选项：标签一律取 enums 里的单一来源，绝不在界面里再写一套中文名 */
function enumOpts(e: Record<string, string | number>, labels: Record<number, string>, exclude: number[] = []) {
  return [...new Set(Object.values(e).filter((v): v is number => typeof v === 'number'))]
    .filter((v) => !exclude.includes(v))
    .sort((a, b) => a - b)
    .map((v) => ({ value: String(v), label: labels[v] ?? String(v) }));
}

const ROCK_OPTS = enumOpts(RockType, rockTypeLabel, [RockType.NotSet]);
const STRUCT_OPTS = enumOpts(RockStructureType, rockStructureLabel, [RockStructureType.NotSet]);
const INTEG_OPTS = enumOpts(IntegrityLevel, integrityLevelLabel, [IntegrityLevel.Unknown, IntegrityLevel.UserOverride]);
const CLASS_OPTS = ([RockClass.I, RockClass.II, RockClass.III, RockClass.IV, RockClass.V] as const).map((v) => ({
  value: String(v),
  label: rockClassText(v),
}));
const HARDNESS_OPTS = [
  { value: '', label: '不限' },
  ...enumOpts(RockHardnessLevel, rockHardnessLabel, [RockHardnessLevel.NotSet]),
];
const HOMO_OPTS = [
  { value: '', label: '不限' },
  ...enumOpts(RockHomogeneity, rockHomogeneityLabel, [RockHomogeneity.NotSet]),
];
const GW_OPTS = [
  { value: '', label: '不限' },
  { value: 'wet', label: '有地下水' },
  { value: 'notWet', label: '无地下水（含潮湿）' },
];
const CAVE_OPTS = [
  { value: '', label: '不限' },
  { value: 'true', label: '夹角 <30°' },
  { value: 'false', label: '夹角 ≥30°' },
];
const FIELD_OPTS = [
  { value: 'hardness', label: '岩石坚硬程度' },
  { value: 'groundwater', label: '地下水状态' },
  { value: 'homogeneity', label: '岩质均一性' },
  { value: 'caveLt30', label: '洞轴线夹角' },
];

/** 改分支的附加条件：下拉选「不限」就是撤掉这个条件；条件全空时整个 when 撤掉（=兜底分支） */
function setBranchWhen(b: F02Branch, key: keyof F02When, raw: string): F02Branch {
  const when: Record<string, unknown> = { ...(b.when ?? {}) };
  if (raw === '') delete when[key];
  else if (key === 'groundwater') when[key] = raw;
  else if (key === 'caveLt30') when[key] = raw === 'true';
  else when[key] = Number(raw);
  return { ...b, when: Object.keys(when).length > 0 ? (when as unknown as F02When) : undefined };
}

function branchSummary(b: F02Branch): string {
  const w = b.when;
  const parts: string[] = [];
  if (w?.hardness != null) parts.push(rockHardnessLabel[w.hardness]);
  if (w?.groundwater != null) parts.push(w.groundwater === 'wet' ? '有地下水' : '无地下水');
  if (w?.homogeneity != null) parts.push(rockHomogeneityLabel[w.homogeneity]);
  if (w?.caveLt30 != null) parts.push(w.caveLt30 ? '夹角<30°' : '夹角≥30°');
  return `${parts.length > 0 ? parts.join('、') : '无条件'} → ${rockClassText(b.rockClass)}`;
}

const GRID_BRANCH = 'grid grid-cols-[104px_140px_118px_104px_68px_minmax(0,1fr)_26px] gap-1 items-center mb-1';
const GRID_MISSING = 'grid grid-cols-[128px_minmax(0,1fr)_26px] gap-1 items-center mb-1';

/** 单条规则的编辑器：条件 + 缺项检查 + 结论分支 + 越界提示 */
function F02RuleEditor({
  rule,
  onSave,
  onCancel,
}: {
  rule: F02Rule;
  onSave: (next: F02Rule) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<F02Rule>({
    ...rule,
    missing: (rule.missing ?? []).map((m) => ({ ...m })),
    branches: rule.branches.map((b) => ({ ...b, when: b.when ? { ...b.when } : undefined })),
    invalid: rule.invalid ? { ...rule.invalid } : undefined,
  });

  const patch = (p: Partial<F02Rule>) => setDraft((d) => ({ ...d, ...p }));
  const patchBranch = (i: number, next: F02Branch) =>
    setDraft((d) => ({ ...d, branches: d.branches.map((b, k) => (k === i ? next : b)) }));

  return (
    <div className="flex flex-col gap-3 text-[0.8125rem]">
      <div className="grid grid-cols-4 gap-2">
        <Field label="规则序号" hint="同一方案内不能重复：报告与溯源列要认得出是表里第几条">
          <TextInput
            type="number"
            min={1}
            value={String(draft.no)}
            onChange={(e) => patch({ no: Math.max(1, Math.trunc(Number(e.target.value) || 1)) })}
          />
        </Field>
        <Field label="岩质">
          <Select
            aria-label="岩质"
            options={ROCK_OPTS}
            value={String(draft.rock)}
            onChange={(e) => patch({ rock: Number(e.target.value) as RockType })}
          />
        </Field>
        <Field label="岩体结构类型">
          <Select
            aria-label="岩体结构类型"
            options={STRUCT_OPTS}
            value={String(draft.structure)}
            onChange={(e) => patch({ structure: Number(e.target.value) as RockStructureType })}
          />
        </Field>
        <Field label="完整程度">
          <Select
            aria-label="完整程度"
            options={INTEG_OPTS}
            value={String(draft.integrity)}
            onChange={(e) => patch({ integrity: Number(e.target.value) as IntegrityLevel })}
          />
        </Field>
      </div>

      <div>
        <div className="rc-section-label mb-1">缺项检查（按顺序；该字段没填就判不出来，并提示补这一项）</div>
        {(draft.missing ?? []).map((m, i) => (
          <div key={i} className={GRID_MISSING}>
            <Select
              aria-label={`缺项 ${i + 1} 字段`}
              options={FIELD_OPTS}
              value={m.field}
              onChange={(e) =>
                patch({
                  missing: (draft.missing ?? []).map((x, k) =>
                    k === i ? { ...x, field: e.target.value as F02CondField } : x,
                  ),
                })
              }
            />
            <TextInput
              value={m.basis}
              placeholder="提示文本，如：硬质岩·块状结构·较完整，需补充岩石坚硬程度以区分 Ⅱ/Ⅲ 类"
              onChange={(e) =>
                patch({ missing: (draft.missing ?? []).map((x, k) => (k === i ? { ...x, basis: e.target.value } : x)) })
              }
            />
            <Button
              title="删除这项缺项检查"
              onClick={() => patch({ missing: (draft.missing ?? []).filter((_, k) => k !== i) })}
            >
              ×
            </Button>
          </div>
        ))}
        <Button
          onClick={() =>
            patch({ missing: [...(draft.missing ?? []), { field: 'hardness' as F02CondField, basis: '' }] })
          }
        >
          加缺项检查
        </Button>
      </div>

      <div>
        <div className="rc-section-label mb-1">结论分支（按顺序取第一条命中；「不限」表示该条件不参与判断）</div>
        {draft.branches.map((b, i) => (
          <div key={i} className={GRID_BRANCH}>
            <Select
              aria-label={`分支 ${i + 1} 坚硬程度条件`}
              options={HARDNESS_OPTS}
              value={b.when?.hardness != null ? String(b.when.hardness) : ''}
              onChange={(e) => patchBranch(i, setBranchWhen(b, 'hardness', e.target.value))}
            />
            <Select
              aria-label={`分支 ${i + 1} 地下水条件`}
              options={GW_OPTS}
              value={b.when?.groundwater ?? ''}
              onChange={(e) => patchBranch(i, setBranchWhen(b, 'groundwater', e.target.value))}
            />
            <Select
              aria-label={`分支 ${i + 1} 均一性条件`}
              options={HOMO_OPTS}
              value={b.when?.homogeneity != null ? String(b.when.homogeneity) : ''}
              onChange={(e) => patchBranch(i, setBranchWhen(b, 'homogeneity', e.target.value))}
            />
            <Select
              aria-label={`分支 ${i + 1} 洞轴线夹角条件`}
              options={CAVE_OPTS}
              value={b.when?.caveLt30 != null ? String(b.when.caveLt30) : ''}
              onChange={(e) => patchBranch(i, setBranchWhen(b, 'caveLt30', e.target.value))}
            />
            <Select
              aria-label={`分支 ${i + 1} 围岩类别`}
              options={CLASS_OPTS}
              value={String(b.rockClass)}
              onChange={(e) => patchBranch(i, { ...b, rockClass: Number(e.target.value) as RockClass })}
            />
            <TextInput
              value={b.basis}
              title="判定依据文本，会写进分段的「判定依据」列。占位符：{hardness} {gw} {structure} {integrity}"
              onChange={(e) => patchBranch(i, { ...b, basis: e.target.value })}
            />
            <Button
              title="删除该分支"
              disabled={draft.branches.length <= 1}
              onClick={() => patch({ branches: draft.branches.filter((_, k) => k !== i) })}
            >
              ×
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => patch({ branches: [...draft.branches, { rockClass: RockClass.IV, basis: '' }] })}>
            加分支
          </Button>
          <Button
            title="字段填了但取值超出本条覆盖时提示这句（如规则 1~4 的「应为坚硬岩或中硬岩」）"
            onClick={() =>
              patch({
                invalid: draft.invalid
                  ? undefined
                  : { field: 'hardness' as F02CondField, basis: '{hardness}：取值不在本条覆盖范围内' },
              })
            }
          >
            {draft.invalid ? '去掉越界提示' : '加越界提示'}
          </Button>
        </div>
        {draft.invalid != null && (
          <TextInput
            className="mt-1"
            value={draft.invalid.basis}
            onChange={(e) => patch({ invalid: { field: draft.invalid!.field, basis: e.target.value } })}
          />
        )}
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <Button onClick={onCancel}>取消</Button>
        <Button variant="primary" onClick={() => onSave(draft)}>
          确定
        </Button>
      </div>
    </div>
  );
}

type Dialog =
  | { kind: 'edit'; index: number; rule: F02Rule }
  | { kind: 'add' }
  | { kind: 'deleteRule'; index: number }
  | { kind: 'saveAs'; name: string }
  | { kind: 'rename'; from: string; name: string }
  | { kind: 'delete'; name: string }
  | { kind: 'restore' }
  | null;

/**
 * @param rules    当前生效方案的草稿（随设置页 draft 一起保存）
 * @param onRules  改草稿
 * @param profiles 方案清单（内置 + 自定义）
 * @param onProfiles 改清单（另存 / 重命名 / 删除）
 */
export function F02ProfilesSection({
  rules,
  onRules,
  profiles,
  onProfiles,
}: {
  rules: F02RuleSet;
  onRules: (next: F02RuleSet) => void;
  profiles: F02RuleSet[];
  onProfiles: (next: F02RuleSet[]) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [dialog, setDialog] = useState<Dialog>(null);

  const readOnly = isBuiltinProfile(rules);
  const v = useMemo(() => validateF02RuleSet(rules), [rules]);
  const activeIsCustom = profiles.some((p) => p.name === rules.name && !p.builtin);

  const replaceAt = (i: number, next: F02Rule) =>
    onRules({ ...rules, rules: rules.rules.map((r, k) => (k === i ? next : r)) });
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= rules.rules.length) return;
    const arr = [...rules.rules];
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
    onRules({ ...rules, rules: arr });
  };

  const newRule = (): F02Rule => ({
    no: rules.rules.reduce((m, r) => Math.max(m, r.no), 0) + 1,
    rock: RockType.HardRock,
    structure: RockStructureType.Massive,
    integrity: IntegrityLevel.Intact,
    branches: [{ rockClass: RockClass.III, basis: '' }],
  });

  const editing = dialog?.kind === 'edit' || dialog?.kind === 'add' ? dialog : null;

  return (
    <section className="rc-card p-4">
      <h2 className="text-sm font-semibold text-slate-700 mb-1">判定方案与表 F.0.2 规则</h2>
      <p className="text-xs text-slate-500 mb-3 leading-5">
        判定引擎按「当前生效方案」逐条查表（岩质 + 岩体结构类型 + 完整程度 → 找规则 → 查缺项 → 取第一条命中的分支）。
        内置方案是 DL/T 5894-2025 的口径，只读、删不掉；要按工程经验调整，先「另存为自定义方案」再改。
        改完点下方「保存设置」才生效，且只影响<strong>之后</strong>
        的判定——已判过的分段要在分段页「一键重算」才会跟着变。
      </p>

      <div className="flex flex-wrap items-end gap-2 mb-3">
        <Field label="当前生效方案">
          <Select
            className="min-w-[230px]"
            options={profiles.map((p) => ({ value: p.name, label: p.builtin ? `${p.name}（只读）` : p.name }))}
            value={profiles.some((p) => p.name === rules.name) ? rules.name : profiles[0].name}
            onChange={(e) => {
              const hit = profiles.find((p) => p.name === e.target.value);
              if (hit != null) onRules(cloneF02RuleSet(hit));
            }}
          />
        </Field>
        <Button
          title="把当前方案复制成一份自定义方案（改内置口径的正规入口）"
          onClick={() => setDialog({ kind: 'saveAs', name: `${rules.name}（副本）` })}
        >
          另存为自定义方案…
        </Button>
        <Button
          disabled={!activeIsCustom}
          onClick={() => setDialog({ kind: 'rename', from: rules.name, name: rules.name })}
        >
          重命名…
        </Button>
        <Button disabled={!activeIsCustom} onClick={() => setDialog({ kind: 'delete', name: rules.name })}>
          删除该方案…
        </Button>
        <Button
          title="放弃当前方案的改动，退回规范默认口径（自定义方案不会被删）"
          onClick={() => setDialog({ kind: 'restore' })}
        >
          恢复内置口径…
        </Button>
      </div>

      {readOnly && (
        <p className="text-xs text-amber-700 mb-2">
          内置方案只读：下面的编辑控件已停用。点「另存为自定义方案」后即可修改。
        </p>
      )}

      <table className="rc-table w-full text-[0.8125rem]">
        <thead>
          <tr>
            <th className="w-10">#</th>
            <th className="w-16">岩质</th>
            <th>岩体结构类型</th>
            <th className="w-24">完整程度</th>
            <th>结论（按顺序取第一条命中）</th>
            <th className="w-[168px]">操作</th>
          </tr>
        </thead>
        <tbody>
          {rules.rules.map((r, i) => (
            <tr key={`${r.no}-${i}`}>
              <td className="text-slate-400">{r.no}</td>
              <td>{rockTypeLabel[r.rock]}</td>
              <td>{rockStructureLabel[r.structure]}</td>
              <td>{integrityLevelLabel[r.integrity]}</td>
              <td className="text-slate-600">
                <span title={r.branches.map((b) => b.basis).join('\n')}>
                  {r.branches.map(branchSummary).join('；')}
                </span>
                {(r.missing?.length ?? 0) > 0 && (
                  <span className="text-slate-400"> ·缺项 {(r.missing ?? []).length} 项</span>
                )}
              </td>
              <td>
                <div className="flex gap-1">
                  <Button title="上移" disabled={readOnly || i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </Button>
                  <Button title="下移" disabled={readOnly || i === rules.rules.length - 1} onClick={() => move(i, 1)}>
                    ↓
                  </Button>
                  <Button disabled={readOnly} onClick={() => setDialog({ kind: 'edit', index: i, rule: r })}>
                    编辑
                  </Button>
                  <Button
                    title="从本方案删掉这条规则"
                    disabled={readOnly}
                    onClick={() => setDialog({ kind: 'deleteRule', index: i })}
                  >
                    删
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="flex flex-wrap items-center gap-2 mt-2">
        <Button disabled={readOnly} onClick={() => setDialog({ kind: 'add' })}>
          新增规则
        </Button>
        <span className="text-xs text-slate-400">
          共 {rules.rules.length} 条。上移/下移只改这张表的阅读顺序——判定按「岩质+结构+完整程度」定位规则，与行序无关。
        </span>
      </div>

      {(v.errors.length > 0 || v.warnings.length > 0) && (
        <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-2 text-xs leading-5">
          {v.errors.length > 0 && (
            <>
              <div className="font-semibold text-amber-800">
                这套规则有 {v.errors.length} 处会让判定不确定，保存会被挡住：
              </div>
              <ul className="list-disc pl-4 text-amber-800">
                {v.errors.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </>
          )}
          {v.warnings.length > 0 && (
            <>
              <div className="font-semibold text-slate-600 mt-1">另有 {v.warnings.length} 条提醒（不影响保存）：</div>
              <ul className="list-disc pl-4 text-slate-500">
                {v.warnings.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <AppDialog
        open={editing != null}
        onOpenChange={(o) => !o && setDialog(null)}
        title={
          editing?.kind === 'add'
            ? '新增规则'
            : editing?.kind === 'edit'
              ? `编辑规则 ${editing.rule.no}（${describeF02Rule(editing.rule)}）`
              : ''
        }
        wide
      >
        {editing != null && (
          <F02RuleEditor
            rule={editing.kind === 'edit' ? editing.rule : newRule()}
            onCancel={() => setDialog(null)}
            onSave={(next) => {
              if (editing.kind === 'add') onRules({ ...rules, rules: [...rules.rules, next] });
              else replaceAt(editing.index, next);
              setDialog(null);
            }}
          />
        )}
      </AppDialog>

      <AppDialog
        open={dialog?.kind === 'deleteRule'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="删掉这条规则？"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>取消</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (dialog?.kind !== 'deleteRule') return;
                onRules({ ...rules, rules: rules.rules.filter((_, k) => k !== dialog.index) });
                setDialog(null);
                toast('info', '已删除该规则：落在这一格的分段会提示"无对应围岩类别"，需要补回规则或改分段参数。');
              }}
            >
              删除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6">
          {dialog?.kind === 'deleteRule' && rules.rules[dialog.index] != null
            ? `「${describeF02Rule(rules.rules[dialog.index])}」这一格将没有规则：落在它的分段会提示"无对应围岩类别"，直到你补一条回来。`
            : ''}
        </p>
      </AppDialog>

      <AppDialog
        open={dialog?.kind === 'saveAs' || dialog?.kind === 'rename'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={dialog?.kind === 'rename' ? '重命名方案' : '另存为自定义方案'}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (dialog?.kind !== 'saveAs' && dialog?.kind !== 'rename') return;
                const name = dialog.name.trim();
                if (name === '') {
                  toast('error', '方案名不能为空（它要写进每条分段的溯源列）。');
                  return;
                }
                const base = dialog.kind === 'rename' ? profiles.filter((p) => p.name !== dialog.from) : profiles;
                const nextSet: F02RuleSet = { ...cloneF02RuleSet(rules), name, builtin: false };
                const r = upsertProfile(base, nextSet);
                if (r.refused != null) {
                  toast('error', r.refused);
                  return;
                }
                onProfiles(r.profiles);
                onRules(nextSet);
                setDialog(null);
                toast('success', `已切到方案「${name}」。点「保存设置」后才写入。`);
              }}
            >
              确定
            </Button>
          </>
        }
      >
        <Field label="方案名" hint="会写进每条分段的溯源列，一眼能看出这条是哪个方案判的">
          <TextInput
            value={dialog?.kind === 'saveAs' || dialog?.kind === 'rename' ? dialog.name : ''}
            onChange={(e) =>
              setDialog((d) => (d?.kind === 'saveAs' || d?.kind === 'rename' ? { ...d, name: e.target.value } : d))
            }
          />
        </Field>
      </AppDialog>

      <AppDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="删除判定方案？"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>取消</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (dialog?.kind !== 'delete') return;
                const r = removeProfile(profiles, dialog.name);
                if (r.refused != null) {
                  toast('error', r.refused);
                  return;
                }
                onProfiles(r.profiles);
                if (rules.name === dialog.name) onRules(builtinF02RuleSet());
                setDialog(null);
                toast('info', `已删除方案「${dialog.name}」。分段的溯源列保留原方案名，不追改历史。`);
              }}
            >
              删除
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6">
          方案「{dialog?.kind === 'delete' ? dialog.name : ''}」将被删除，当前生效方案回落到内置口径。
          已按这套方案判过的分段<strong>不会被改动</strong>——它们的溯源列仍记着这个方案名，那是历史事实。
        </p>
      </AppDialog>

      <AppDialog
        open={dialog?.kind === 'restore'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="恢复内置口径？"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                onRules(builtinF02RuleSet());
                setDialog(null);
                toast('success', '已切回内置 DL/T 5894-2025 口径（你另存的自定义方案没被删，随时能切回来）。');
              }}
            >
              恢复
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6">
          当前生效方案换成内置 DL/T 5894-2025 规则；你另存的自定义方案不会被删除，之后还能切回来。
        </p>
      </AppDialog>
    </section>
  );
}
