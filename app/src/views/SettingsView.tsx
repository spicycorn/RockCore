/**
 * 设置页：四个分区（显示｜数据｜AI 接入｜判定），左侧导航一次看一组。
 * 「判定」= 判定阈值 + 表 F.0.4 判级表（渲染层在 settings/JudgmentSections）+ 判定方案 + 保存/重算条。
 * 注意：保存链（draft/save/Ctrl+S/右键恢复默认）与 RegradePromptDialog 都留在本文件顶层——
 * 弹窗绝不能放进分区的条件渲染里（切分区会把弹窗连根卸掉，重算流程就断了）。
 * 保存写入 settings 表（settings 键 specification），缺失字段按默认补齐，用户改过的不覆盖。
 */

import { AiAccessCard } from '../components/AiAccessCard';
import { useEffect, useState } from 'react';
import { useApp } from '../store/app';
import type { RegradeImpact } from '../store/app';
import {
  defaultIntegrityCriteria,
  defaultThresholds,
  ensureDefaults,
  ensureProfiles,
  serializeProfiles,
  F02_PROFILES_KEY,
  type IntegrityLevelCriterion,
  type RockSpecificationConfig,
} from '../engine/config';
import { F02ProfilesSection } from '../components/F02RulesEditor';
import { JudgmentSections } from './settings/JudgmentSections';
import { validateF02RuleSet, type F02RuleSet } from '../engine/f02Rules';
import { parseSpacingRange } from '../engine/integrity';
import { Button, showContextMenu } from '../components/ui';
import { getSetting, setSetting } from '../db';
import { DataCard, FontScaleCard } from './settings/cards.tsx';
import { RegradePromptDialog } from './settings/RegradePromptDialog.tsx';

export function SettingsView() {
  const config = useApp((s) => s.config);
  const applyConfig = useApp((s) => s.applyConfig);
  const toast = useApp((s) => s.toast);
  const regradeSegments = useApp((s) => s.regradeSegments);
  const regradeImpact = useApp((s) => s.regradeImpact);
  const db = useApp((s) => s.db);

  const [draft, setDraft] = useState<RockSpecificationConfig>(config);
  useEffect(() => {
    setDraft(config);
  }, [config]);
  /** 保存后（或手动点重算时）弹出的影响面确认；null = 不显示 */
  const [prompt, setPrompt] = useState<RegradeImpact | null>(null);
  /** 设置页四分区：只影响本页显示哪组卡片；不入 store、与 MCP 视图键无关 */
  const [section, setSection] = useState<'display' | 'data' | 'ai' | 'judge'>('display');

  /** 判定方案清单（内置第一位由代码生成 + 自定义从 settings 读）；profilesDirty 标记需要落库的改动 */
  const [profiles, setProfiles] = useState<F02RuleSet[]>(() => ensureProfiles(null).profiles);
  const [profilesDirty, setProfilesDirty] = useState(false);
  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const raw = await getSetting(db, F02_PROFILES_KEY);
      let parsed: { profiles: F02RuleSet[]; dropped: number } | null = null;
      if (raw != null) {
        try {
          parsed = ensureProfiles(JSON.parse(raw));
        } catch {
          parsed = null;
        }
      }
      if (!alive) return;
      // 读不到 / 解不动：只摆内置方案，绝不覆盖库里那段内容（等用户自己点保存才会写回）
      if (parsed != null) {
        setProfiles(parsed.profiles);
        if (parsed.dropped > 0) {
          toast('warn', `判定方案里有 ${parsed.dropped} 条数据不完整，本次已忽略（没动库里存的原样内容）。`);
        }
      }
    })();
    return (): void => {
      alive = false;
    };
  }, [db, toast]);

  const save = () => {
    const bad = draft.integrityLevelCriteria.findIndex(
      (c) => c.jointSpacing.trim() !== '' && parseSpacingRange(c.jointSpacing) == null,
    );
    if (bad >= 0) {
      toast('error', `判定表第 ${bad + 1} 行间距写法无法解析：${draft.integrityLevelCriteria[bad].jointSpacing}`);
      return;
    }
    // 判定方案有冲突就一条都不写：同一格出两个类别这种事绝不能进库（错误详情在页面上逐条列着）
    const v = validateF02RuleSet(draft.f02Rules);
    if (v.errors.length > 0) {
      toast(
        'error',
        `判定方案有 ${v.errors.length} 处会让判定结果不确定的问题，未保存（详见「判定方案与表 F.0.2 规则」区）`,
      );
      return;
    }
    void (async () => {
      await applyConfig(ensureDefaults(draft));
      if (profilesDirty && db != null) {
        await setSetting(db, F02_PROFILES_KEY, JSON.stringify(serializeProfiles(profiles)));
        setProfilesDirty(false);
      }
      // 判定表 / 阈值一变，既有分段的等级与围岩类别就成了"上一次的结论"。
      // 先算清影响面再问要不要重算——一键重算只重算判级，段边界仍要靠重新导入才会变。
      const impact = await regradeImpact();
      if (impact == null || impact.project.total === 0) {
        toast('success', '设置已保存。当前还没有分段数据，无需重算。');
        return;
      }
      setPrompt(impact);
    })();
  };

  const askRegrade = () => {
    void (async () => {
      const impact = await regradeImpact();
      if (impact == null || impact.project.total === 0) {
        toast('info', '当前还没有分段数据，无需重算。');
        return;
      }
      setPrompt(impact);
    })();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const patchThresholds = (patch: Partial<RockSpecificationConfig['thresholds']>) =>
    setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, ...patch } }));

  const patchCriterion = (i: number, patch: Partial<IntegrityLevelCriterion>) =>
    setDraft((d) => ({
      ...d,
      integrityLevelCriteria: d.integrityLevelCriteria.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    }));

  const moveCriterion = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      const rows = [...d.integrityLevelCriteria];
      const j = i + dir;
      if (j < 0 || j >= rows.length) return d;
      [rows[i], rows[j]] = [rows[j], rows[i]];
      return { ...d, integrityLevelCriteria: rows };
    });

  const removeCriterion = (i: number) =>
    setDraft((d) => ({
      ...d,
      integrityLevelCriteria: d.integrityLevelCriteria.filter((_, j) => j !== i),
    }));

  const addCriterion = () =>
    setDraft((d) => ({
      ...d,
      integrityLevelCriteria: [
        ...d.integrityLevelCriteria,
        { levelKey: 'Poor', jointSetCount: '—', jointSpacing: '', jointDevelopment: '' },
      ],
    }));

  const rowMenu = (e: React.MouseEvent, i: number) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: '上移', action: () => moveCriterion(i, -1) },
      { label: '下移', action: () => moveCriterion(i, 1) },
      { sep: true },
      { label: '删除本行', danger: true, action: () => removeCriterion(i) },
    ]);
  };

  return (
    <div
      className="h-full overflow-auto p-4"
      onContextMenu={(e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, [
          { label: '保存设置', hint: 'Ctrl+S', action: save },
          { sep: true },
          {
            label: '判定表恢复默认',
            action: () => setDraft((d) => ({ ...d, integrityLevelCriteria: defaultIntegrityCriteria() })),
          },
          { label: '阈值恢复默认', action: () => setDraft((d) => ({ ...d, thresholds: defaultThresholds() })) },
        ]);
      }}
    >
      <div className="flex gap-4 items-start">
        <nav className="sticky top-0 shrink-0 w-28 flex flex-col gap-1" aria-label="设置分区">
          {(
            [
              ['display', '显示'],
              ['data', '数据'],
              ['ai', 'AI 接入'],
              ['judge', '判定'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-current={section === key ? 'page' : undefined}
              onClick={() => setSection(key)}
              className={
                'h-8 rounded text-[0.8125rem] border transition-colors ' +
                (section === key
                  ? 'bg-primary-50 border-primary-300 text-primary-700 font-medium'
                  : 'border-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-700')
              }
            >
              {label}
            </button>
          ))}
          <span className="mt-1 text-[0.65rem] text-slate-400 leading-4 px-1">
            判定分区的 Ctrl+S 保存与右键恢复默认为全局快捷键（在任何分区按都生效）
          </span>
        </nav>
        <div className="flex-1 max-w-3xl space-y-6 min-w-0">
          {section === 'display' && <FontScaleCard />}
          {section === 'data' && <DataCard />}
          {section === 'ai' && <AiAccessCard />}
          {section === 'judge' && (
            <>
              <JudgmentSections
                draft={draft}
                patchThresholds={patchThresholds}
                patchCriterion={patchCriterion}
                addCriterion={addCriterion}
                onResetCriteria={() => setDraft((d) => ({ ...d, integrityLevelCriteria: defaultIntegrityCriteria() }))}
                rowMenu={rowMenu}
              />
              <F02ProfilesSection
                rules={draft.f02Rules}
                onRules={(next) => setDraft((d) => ({ ...d, f02Rules: next }))}
                profiles={profiles}
                onProfiles={(next) => {
                  setProfiles(next);
                  setProfilesDirty(true);
                }}
              />
              <div className="flex items-center gap-2">
                <Button variant="primary" onClick={save}>
                  保存设置
                </Button>
                <Button
                  onClick={askRegrade}
                  title="按当前判定表与阈值重算既有分段的完整性与围岩类别（人工覆盖段：等级不动，类别与依据按它重算）"
                >
                  重算分段判级…
                </Button>
                <span className="text-xs text-slate-400">
                  Ctrl+S 保存 · 表 F.0.2 规则与表 F.0.4 判级表都只对之后的判定生效；既有分段点「重算分段判级…」同步
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      <RegradePromptDialog
        impact={prompt}
        onClose={() => setPrompt(null)}
        onPick={(scope) => {
          setPrompt(null);
          void regradeSegments(scope);
        }}
      />
    </div>
  );
}
