/**
 * 设置页：判定阈值 + 表 F.0.4 完整程度划分表编辑。
 * 保存写入 settings 表（settings 键 specification），缺失字段按默认补齐，用户改过的不覆盖。
 */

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
import { validateF02RuleSet, type F02RuleSet } from '../engine/f02Rules';
import { parseSpacingRange } from '../engine/integrity';
import { AppDialog, Button, Field, Select, TextInput, showContextMenu } from '../components/ui';
import { getSetting, setSetting } from '../db/repos';
import {
  AI_DEFAULTS,
  isLocalEndpoint,
  loadAiConfig,
  parseMaxTokens,
  parseMaxToolRounds,
  parseTemperature,
  saveAiConfig,
  type AiConfig,
} from '../lib/aiConfig';
import { AI_AUTO_APPROVE_LOW_RISK_KEY } from '../lib/evolveAdapter';
import {
  BACKUP_REMINDER_DAYS_KEY,
  COMPRESS_MAX_EDGE_KEY,
  COMPRESS_MIN_KB_KEY,
  DEFAULT_BACKUP_REMINDER_DAYS,
  DEFAULT_COMPRESS_MAX_EDGE,
  DEFAULT_COMPRESS_MIN_KB,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_SIZE_WARN_MB,
  JPEG_QUALITY_KEY,
  SIZE_WARN_MB_KEY,
  backupSettings,
  compressSettings,
  formatBytes,
  parseCompressMaxEdge,
  parseCompressMinKb,
  parseJpegQuality,
  parseReminderDays,
  parseSizeWarnMb,
} from '../lib/backup';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_PRESETS,
  fontScaleLabel,
  parseFontScale,
  suggestFontScaleForDevicePixelRatio,
} from '../lib/theme';
import {
  DEFAULT_REPORT_HEADER_PREFS,
  REPORT_HEADER_PREFS_KEY,
  formatReportHeaderPrefs,
  parseReportHeaderPrefs,
  type ReportHeaderField,
  type ReportHeaderPrefs,
} from '../engine/reportModel';

const LEVEL_OPTIONS: { value: string; label: string }[] = [
  { value: 'Broken', label: '破碎' },
  { value: 'RelativelyBroken', label: '较破碎' },
  { value: 'Poor', label: '完整性差' },
  { value: 'RelativelyIntact', label: '较完整' },
  { value: 'Intact', label: '完整' },
];

/**
 * 显示（计划 12·S5）：字号档位。
 * 档位按钮只是常用落点，值本身连续可调；数字框失焦或回车才落库（避免每敲一个字写一次库）。
 * 整棵界面走 rem，改的就是 :root 的 --rc-font-scale；表格行高由内容实测、虚拟化会重算窗口，
 * 所以调大字号不会把行挤到一起——这也是为什么界面里禁止再写方括号像素字号（门禁脚本会拦）。
 */
function FontScaleCard() {
  const fontScale = useApp((s) => s.fontScale);
  const setFontScale = useApp((s) => s.setFontScale);
  const [draft, setDraft] = useState(String(fontScale));

  useEffect(() => {
    setDraft(String(fontScale));
  }, [fontScale]);

  const commit = () => {
    const v = parseFontScale(draft);
    setDraft(String(v));
    void setFontScale(v);
  };

  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const suggested = suggestFontScaleForDevicePixelRatio(dpr);

  return (
    <section className="rc-card p-4">
      <h2 className="text-sm font-semibold text-slate-700 mb-3">显示</h2>
      <Field
        label="字号档位"
        hint={`当前 ${fontScaleLabel(fontScale)}。所有文字按 rem 缩放，这一档会同时作用于表格、对话框、图表与状态栏；阈值等数值本身不受影响。`}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {FONT_SCALE_PRESETS.map((p) => (
            <button
              key={p.ratio}
              type="button"
              title={`${p.hint}（比例 ${p.ratio}）`}
              onClick={() => void setFontScale(p.ratio)}
              className={
                fontScale === p.ratio
                  ? 'h-7 px-2.5 rounded border text-[0.8125rem] bg-primary-500 border-primary-500 text-white'
                  : 'h-7 px-2.5 rounded border text-[0.8125rem] bg-surface border-line text-slate-700 hover:bg-primary-50'
              }
            >
              {p.label}
            </button>
          ))}
          <label className="flex items-center gap-1 ml-1 text-[0.75rem] text-slate-500">
            比例
            <input
              type="number"
              min={FONT_SCALE_MIN}
              max={FONT_SCALE_MAX}
              step={0.05}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
              }}
              className="h-7 w-20 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
              title={`允许 ${FONT_SCALE_MIN}–${FONT_SCALE_MAX}，超出或留空回落标准 1.00（只挡误输入，不是上限）`}
            />
          </label>
          <button
            type="button"
            className="h-7 px-2 rounded border border-line text-[0.75rem] text-slate-600 hover:bg-primary-50"
            title={`按当前屏幕缩放（约 ${Math.round(dpr * 100)}%）建议的比例直接设好`}
            onClick={() => void setFontScale(suggested)}
          >
            按屏幕建议 {suggested.toFixed(2)}
          </button>
        </div>
      </Field>
      <ReportHeaderPrefsFields />
    </section>
  );
}

/** 文本阈值输入：与 NumField 同一条约定——失焦或回车才落库，不每敲一个字写一次库 */
function TextField({
  label,
  hint,
  value,
  onCommit,
  type,
}: {
  label: string;
  hint: string;
  value: string;
  onCommit: (raw: string) => void;
  type?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => {
    setV(value);
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <TextInput
        type={type}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => onCommit(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit(v);
        }}
      />
    </Field>
  );
}

/**
 * 报表抬头的全局默认（计划 6·S2），与字号档位同属"显示"分区。
 *
 * 它是**默认层**而不是权威层：项目对话框里填了就以项目为准，两边都空着就导出后手签——
 * 三层顺序在 reportModel.resolveReportHeader 里只写一份，这里不自己判优先级。
 */
function ReportHeaderPrefsFields() {
  const db = useApp((s) => s.db);
  const toast = useApp((s) => s.toast);
  const [draft, setDraft] = useState<ReportHeaderPrefs>({ ...DEFAULT_REPORT_HEADER_PREFS });

  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const raw = await getSetting(db, REPORT_HEADER_PREFS_KEY);
      if (alive) setDraft(parseReportHeaderPrefs(raw));
    })();
    return (): void => {
      alive = false;
    };
  }, [db]);

  const commit = (field: ReportHeaderField, raw: string): void => {
    const next: ReportHeaderPrefs = { ...draft, [field]: raw.trim() };
    if (next[field] === draft[field]) return; // 没改就不写库、不弹提示
    setDraft(next);
    if (db == null) return;
    void (async (): Promise<void> => {
      await setSetting(db, REPORT_HEADER_PREFS_KEY, formatReportHeaderPrefs(next));
      toast('success', '报表抬头默认已保存。');
    })();
  };

  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="rc-section-label mb-2">报表抬头（全局默认）</div>
      <p className="mb-2 text-xs text-slate-500 leading-6">
        成果表表头与签字栏的默认值。项目对话框里填过就以项目为准，两边都留空就导出后手签——
        软件不替你决定谁编的、谁审的。
      </p>
      <div className="grid grid-cols-3 gap-3">
        <TextField
          label="勘察单位"
          hint="报表表头「勘察单位」；项目字段可覆盖"
          value={draft.surveyUnit}
          onCommit={(raw) => commit('surveyUnit', raw)}
        />
        <TextField
          label="编写"
          hint="表尾「编制」栏默认人名；项目字段可覆盖"
          value={draft.compiler}
          onCommit={(raw) => commit('compiler', raw)}
        />
        <TextField
          label="审核"
          hint="表尾「审核」栏默认人名；项目字段可覆盖"
          value={draft.reviewer}
          onCommit={(raw) => commit('reviewer', raw)}
        />
      </div>
    </div>
  );
}

/** 数字阈值输入：失焦或回车才落库（每敲一个字符写一次库既吵又没必要） */
function NumField({
  label,
  hint,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  onCommit: (raw: string) => void;
}) {
  const [v, setV] = useState(String(value));
  useEffect(() => {
    setV(String(value));
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => onCommit(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit(v);
        }}
        className="h-7 w-24 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
      />
    </Field>
  );
}

/**
 * 数据备份与体积（计划 8·S2/S3/S5）。
 *
 * 为什么备份不是"拷贝 rockcore.db"：库跑在 WAL 模式下，最近的写入还在 -wal 里，
 * 只拷主文件会拿到一个缺最后几笔的库；软件里的一键备份走 SQLite 的 VACUUM INTO，
 * 出来就是合并过 WAL 的单文件。恢复则是「校验 → 二次确认 → 自动留底 → 排队换身 → 重启生效」，
 * 因为本进程一直占着 rockcore.db，就地覆盖不安全。
 */
function DataCard() {
  const db = useApp((s) => s.db);
  const status = useApp((s) => s.dbStatus);
  const refresh = useApp((s) => s.refreshDbStatus);
  const backup = useApp((s) => s.backupNow);
  const restore = useApp((s) => s.restoreFromBackup);
  const toast = useApp((s) => s.toast);
  const [draft, setDraft] = useState({
    days: DEFAULT_BACKUP_REMINDER_DAYS,
    sizeWarnMb: DEFAULT_SIZE_WARN_MB,
    maxEdge: DEFAULT_COMPRESS_MAX_EDGE,
    quality: DEFAULT_JPEG_QUALITY,
    minKb: DEFAULT_COMPRESS_MIN_KB,
  });

  useEffect(() => {
    if (db == null) return;
    void (async () => {
      const [b, c] = await Promise.all([backupSettings(db), compressSettings(db)]);
      setDraft({ days: b.days, sizeWarnMb: b.sizeWarnMb, maxEdge: c.maxEdge, quality: c.quality, minKb: c.minKb });
      await refresh();
    })();
  }, [db, refresh]);

  const saveNum = async (key: string, field: keyof typeof draft, raw: string, parse: (s: string | null) => number) => {
    if (db == null) return;
    const value = parse(raw);
    await setSetting(db, key, String(value));
    setDraft((d) => ({ ...d, [field]: value }));
    toast('success', '阈值已保存，立即生效。');
    await refresh();
  };

  const attPct =
    status != null && status.totalBytes > 0 ? Math.round((status.attachmentBytes / status.totalBytes) * 100) : 0;

  return (
    <section className="rc-card p-4">
      <h2 className="text-sm font-semibold text-slate-700 mb-3">数据备份与体积</h2>

      {status?.hint != null && <div className="rc-notice rc-notice-warn mb-3">{status.hint}</div>}
      {status?.pendingRestore === true && (
        <div className="rc-notice rc-notice-info mb-3">
          已有一个恢复排在下次启动：{'{'}库路径{'}'}.pending。重启后会自动换上，并在换身前再自检一次。
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <Field label="数据库体积" hint="主库 + WAL。WAL 是还没并回主库的写入，备份会自动合并进去。">
          <div className="h-7 flex items-center text-[0.8125rem] text-slate-700">
            {status == null ? '读取中…' : `${formatBytes(status.totalBytes)}（主库 ${formatBytes(status.mainBytes)}）`}
          </div>
        </Field>
        <Field
          label="附件占用"
          hint={`这些字节都存在库里。库变大基本都是图片撑起来的，可在下方调压缩最长边。当前占比 ${attPct}%。`}
        >
          <div className="h-7 flex items-center text-[0.8125rem] text-slate-700">
            {status == null ? '读取中…' : `${formatBytes(status.attachmentBytes)} · ${status.attachmentCount} 个`}
          </div>
        </Field>
        <Field label="数据量" hint="孔 / 回次 / 分段条数，用来判断库体积是不是正常。">
          <div className="h-7 flex items-center text-[0.8125rem] text-slate-700">
            {status == null ? '读取中…' : `${status.holes} 孔 · ${status.runs} 回次 · ${status.segments} 段`}
          </div>
        </Field>
        <Field
          label="上次备份"
          hint={
            // 只挡 null 不够：库里存的是空串时 new Date('') 得 Invalid Date，会被原样打到界面上（无头实测抓到 1 次）。
            // 口径分两层：空串与 null 同义，都是"从来没备份过"；只有确实有值却读不出时间，才说"无法识别"。
            status?.lastBackupAt == null ||
            String(status.lastBackupAt).trim() === '' ||
            Number.isNaN(new Date(status.lastBackupAt).getTime())
              ? '这份数据还没有备份过，建议现在就备份一次。'
              : `提醒阈值 ${status.remindDays} 天（填 0 = 不再提醒）`
          }
        >
          <div className="h-7 flex items-center text-[0.8125rem] text-slate-700">
            {(() => {
              const raw = status?.lastBackupAt;
              if (raw == null || String(raw).trim() === '') return '从未备份';
              const parsed = new Date(raw);
              // 读不出时间就说不清的话，绝不让 Invalid Date 出现在界面上；仍复用既有的 zh-CN 本地化格式，不另造一套
              return Number.isNaN(parsed.getTime()) ? '备份时间无法识别' : parsed.toLocaleString('zh-CN');
            })()}
          </div>
        </Field>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => void backup()}>
          立即备份…
        </Button>
        <Button onClick={() => void restore()}>从备份恢复…</Button>
        <Button onClick={() => void refresh()}>刷新</Button>
        <span className="text-[0.75rem] text-slate-400 truncate max-w-[52ch]" title={status?.dbPath ?? ''}>
          {status?.dbPath === '' || status == null ? '库路径仅桌面版显示' : status.dbPath}
        </span>
      </div>

      <div className="my-3 border-t border-line" />

      <div className="grid grid-cols-2 gap-4">
        <NumField
          label="备份提醒（天）"
          hint="距上次备份超过这么多天，就在状态栏提示；填 0 = 不提醒。"
          value={draft.days}
          min={0}
          onCommit={(raw) => void saveNum(BACKUP_REMINDER_DAYS_KEY, 'days', raw, parseReminderDays)}
        />
        <NumField
          label="库体积提醒（MB）"
          hint="超过就提示清理或压缩；填 0 = 不提醒。想多大就多大，不设上限。"
          value={draft.sizeWarnMb}
          min={0}
          onCommit={(raw) => void saveNum(SIZE_WARN_MB_KEY, 'sizeWarnMb', raw, parseSizeWarnMb)}
        />
        <NumField
          label="附件压缩最长边（px）"
          hint="新加入的图片等比缩到这个最长边再存 JPEG；填 0 = 原样存，不压缩。只影响以后新加的附件。"
          value={draft.maxEdge}
          min={0}
          onCommit={(raw) => void saveNum(COMPRESS_MAX_EDGE_KEY, 'maxEdge', raw, parseCompressMaxEdge)}
        />
        <NumField
          label="压缩质量"
          hint="0.4–1.0，越高越清晰也越大；低于 0.4 会被判为误输入并回落 0.85。"
          value={draft.quality}
          min={0.4}
          max={1}
          step={0.05}
          onCommit={(raw) => void saveNum(JPEG_QUALITY_KEY, 'quality', raw, parseJpegQuality)}
        />
        <NumField
          label="小于多少 KB 就不压"
          hint="太小的图压完省不了多少还掉画质；填 0 = 一律压。"
          value={draft.minKb}
          min={0}
          onCommit={(raw) => void saveNum(COMPRESS_MIN_KB_KEY, 'minKb', raw, parseCompressMinKb)}
        />
      </div>
    </section>
  );
}

/**
 * AI 助手配置（OpenAI 兼容端点）：云端与本地（Ollama 等）同一个接口，只有 Base URL 不同。
 * 三个约定：Key 只存本机 settings；留空 = 不启用；端点不在本机时明确提示会外发数据。
 */
function AiCard() {
  const db = useApp((s) => s.db);
  const toast = useApp((s) => s.toast);
  const [draft, setDraft] = useState<AiConfig>({ ...AI_DEFAULTS });
  const [autoApprove, setAutoApprove] = useState(false);

  useEffect(() => {
    if (db == null) return;
    let alive = true;
    void (async (): Promise<void> => {
      const cfg = await loadAiConfig(db);
      const raw = await getSetting(db, AI_AUTO_APPROVE_LOW_RISK_KEY);
      if (alive) {
        setDraft(cfg);
        setAutoApprove(raw === '1');
      }
    })();
    return (): void => {
      alive = false;
    };
  }, [db]);

  const commit = (patch: Partial<AiConfig>): void => {
    const next = { ...draft, ...patch };
    setDraft(next);
    if (db == null) return;
    void (async (): Promise<void> => {
      await saveAiConfig(db, next);
      toast('success', 'AI 配置已保存。');
    })();
  };

  const external = draft.baseUrl.trim() !== '' && !isLocalEndpoint(draft.baseUrl);

  return (
    <section className="rc-card p-4">
      <h2 className="text-sm font-semibold text-slate-700 mb-3">AI 助手（OpenAI 兼容接口）</h2>
      <p className="mb-3 text-xs text-slate-500 leading-5">
        填入 OpenAI 兼容端点后，右侧抽屉即可与 AI 对话：云端如 DeepSeek / OpenAI，本地如
        Ollama（http://127.0.0.1:11434/v1）。 留空 = 不启用。Key 只保存在本机设置里。
      </p>
      {external && (
        <div className="rc-notice rc-notice-warn mb-3">
          这是外部端点：对话内容与工程数据会发送到该服务，由你配置的服务处理。
        </div>
      )}
      <div className="grid grid-cols-2 gap-4">
        <TextField
          label="接口地址（Base URL）"
          hint="以 /v1 结尾，如 https://api.deepseek.com/v1；本地端点不外发数据"
          value={draft.baseUrl}
          onCommit={(raw) => commit({ baseUrl: raw })}
        />
        <TextField
          label="API Key"
          hint="本地端点可不填；只保存在本机设置里"
          type="password"
          value={draft.apiKey}
          onCommit={(raw) => commit({ apiKey: raw })}
        />
        <TextField
          label="模型名"
          hint="例如 deepseek-chat / gpt-4o / qwen2.5:7b"
          value={draft.model}
          onCommit={(raw) => commit({ model: raw })}
        />
        <NumField
          label="单轮最多工具调用次数"
          hint="1–50；超过就停下等你（默认 8）"
          value={draft.maxToolRounds}
          min={1}
          max={50}
          onCommit={(raw) => commit({ maxToolRounds: parseMaxToolRounds(raw) })}
        />
        <TextField
          label="温度（可空）"
          hint="0–2；留空 = 用端点默认"
          value={draft.temperature == null ? '' : String(draft.temperature)}
          onCommit={(raw) => commit({ temperature: parseTemperature(raw) })}
        />
        <TextField
          label="最大输出 token（可空）"
          hint="正整数；留空 = 用端点默认"
          value={draft.maxTokens == null ? '' : String(draft.maxTokens)}
          onCommit={(raw) => commit({ maxTokens: parseMaxTokens(raw) })}
        />
      </div>
      <div className="mt-4 border-t border-line pt-3">
        {/* 「可操作（关 = 只读）」勾选项已移除（用户拍板）：权限真相只在 AI 工作台的三档模式里，
            设置页不再留第二个能拨的开关——两处开关并存会互相骗。存储键 ai.operable 仍保留兼容，但不再参与权限判定。 */}
        <p className="text-xs text-slate-500 leading-5">
          AI 能不能改数据、动软件，由 AI 工作台的三档模式决定：计划模式只读；操作软件可改数据（本会话先备份过才放行）；
          修改软件可改工作副本源码并跑门禁与热更。每一步写与危险操作仍会在软件里弹确认框（高风险操作每次都问），并留审计。
        </p>
        <label className="mt-2 flex items-center gap-2 text-[0.8125rem] text-slate-700">
          <input
            type="checkbox"
            checked={autoApprove}
            onChange={(e) => {
              const v = e.target.checked;
              setAutoApprove(v);
              if (db == null) return;
              void (async (): Promise<void> => {
                await setSetting(db, AI_AUTO_APPROVE_LOW_RISK_KEY, v ? '1' : '0');
                toast(
                  'success',
                  v ? '已开启：非高风险写/操作不再逐次确认（高风险仍逐次确认）。' : '已关闭自动放行：写/操作逐次确认。',
                );
              })();
            }}
          />
          <span>非高风险写/操作自动放行（高风险仍逐次确认；默认关）</span>
        </label>
        <p className="mt-0.5 text-xs text-slate-500 leading-5">
          高风险 = 删项目 / 删孔 / 删分段 / 恢复备份 / 覆盖导入 / 立即备份
          等不可撤销操作，永远逐次询问，不受这个开关影响。
        </p>
      </div>
    </section>
  );
}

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
      <div className="max-w-4xl space-y-6">
        <FontScaleCard />
        <DataCard />
        <AiCard />

        <section className="rc-card p-4">
          <h2 className="text-sm font-semibold text-slate-700 mb-3">判定阈值</h2>
          <div className="grid grid-cols-2 gap-4">
            <Field label="洞轴线与岩层走向夹角阈值（°）" hint="表 F.0.2 中「夹角小于该值」的判定，默认 30">
              <TextInput
                type="number"
                value={draft.thresholds.caveAxisAngleThreshold}
                onChange={(e) => patchThresholds({ caveAxisAngleThreshold: Number(e.target.value) })}
              />
            </Field>
            <Field label="岩体段最小厚度（m）" hint="更薄的段仅在与邻段间距相容时并入，默认 1.0">
              <TextInput
                type="number"
                step="0.1"
                value={draft.thresholds.rockSegmentMinThicknessM}
                onChange={(e) => patchThresholds({ rockSegmentMinThicknessM: Number(e.target.value) })}
              />
            </Field>
            <Field label="归并间距容差比例" hint="平均间距相对差超过该比例另起一段，默认 0.5（50%）">
              <TextInput
                type="number"
                step="0.05"
                value={draft.thresholds.rockSegmentSpacingToleranceRatio}
                onChange={(e) => patchThresholds({ rockSegmentSpacingToleranceRatio: Number(e.target.value) })}
              />
            </Field>
            <Field
              label="碎屑平均块径阈值（cm）"
              hint="间距 ≤10cm 档区分「完整性差/较破碎」：碎屑平均块径（碎屑长÷碎屑块数）低于此值按 >3 组（多组交叉切割）判较破碎，默认 3.3（≈10cm÷3组）"
            >
              <TextInput
                type="number"
                step="0.1"
                value={draft.thresholds.fragMeanSizeThresholdCm}
                onChange={(e) => patchThresholds({ fragMeanSizeThresholdCm: Number(e.target.value) })}
              />
            </Field>
            <Field label="相邻回次归并为岩体段" hint="关闭后退回「一个记录段 = 一个完整性分段」">
              <label className="flex items-center gap-2 h-8 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.thresholds.mergeRunsIntoRockSegments}
                  onChange={(e) => patchThresholds({ mergeRunsIntoRockSegments: e.target.checked })}
                />
                开启归并（推荐）
              </label>
            </Field>
          </div>
        </section>

        <section className="rc-card p-4">
          <div className="flex items-center mb-1">
            <h2 className="text-sm font-semibold text-slate-700">表 F.0.4 完整程度划分</h2>
            <Button className="ml-auto" onClick={addCriterion}>
              添加行
            </Button>
            <Button
              className="ml-2"
              onClick={() => setDraft((d) => ({ ...d, integrityLevelCriteria: defaultIntegrityCriteria() }))}
            >
              恢复默认
            </Button>
          </div>
          <p className="text-xs text-slate-500 mb-3 leading-5">
            自动判级按「<b>估算组数 + 间距</b>」联合查表（间距区间写法：<code>A~B</code> 下限开上限闭、
            <code>&gt;N</code>、<code>&lt;N</code>、<code>—</code>=不限）。 组数由回次数据估算：间距 &gt;50cm→1~2
            组；10~50cm→2~3 组；≤10cm 档按碎屑平均块径（碎屑长÷碎屑块数）与上方阈值比较，细碎→&gt;3 组、否则 2~3 组。
            组数写「无序」或间距写「—」的行不参与自动判级（如破碎行，仅可在分段页人工覆盖）。 行序 =
            优先级，自上而下首次匹配即返回；本表修改<b>立即影响导入判级</b>（既有数据需重新导入重算）。
          </p>
          <table className="rc-table w-full text-[0.8125rem]">
            <thead>
              <tr>
                <th className="w-10">#</th>
                <th>完整性等级</th>
                <th>结构面间距（cm）*</th>
                <th>组数（参与匹配）</th>
                <th>发育程度（描述）</th>
              </tr>
            </thead>
            <tbody>
              {draft.integrityLevelCriteria.map((c, i) => {
                const bad = c.jointSpacing.trim() !== '' && parseSpacingRange(c.jointSpacing) == null;
                return (
                  <tr key={i} onContextMenu={(e) => rowMenu(e, i)}>
                    <td className="text-slate-400">{i + 1}</td>
                    <td>
                      <Select
                        options={LEVEL_OPTIONS}
                        value={LEVEL_OPTIONS.some((o) => o.value === c.levelKey) ? c.levelKey : 'Poor'}
                        onChange={(e) => patchCriterion(i, { levelKey: e.target.value })}
                      />
                    </td>
                    <td>
                      <TextInput
                        value={c.jointSpacing}
                        className={bad ? 'border-amber-500 bg-amber-50' : ''}
                        placeholder="如 >100 / 30~10 / ≤10 / —"
                        onChange={(e) => patchCriterion(i, { jointSpacing: e.target.value })}
                      />
                    </td>
                    <td>
                      <TextInput
                        value={c.jointSetCount}
                        onChange={(e) => patchCriterion(i, { jointSetCount: e.target.value })}
                      />
                    </td>
                    <td>
                      <TextInput
                        value={c.jointDevelopment}
                        onChange={(e) => patchCriterion(i, { jointDevelopment: e.target.value })}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="text-xs text-slate-400 mt-2">行右键：上移 / 下移 / 删除。</p>
        </section>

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
          <Button onClick={askRegrade} title="按当前判定表与阈值重算既有分段的完整性与围岩类别（人工覆盖段不参与）">
            重算分段判级…
          </Button>
          <span className="text-xs text-slate-400">
            Ctrl+S 保存 · 表 F.0.2 规则与表 F.0.4 判级表都只对之后的判定生效；既有分段点「重算分段判级…」同步
          </span>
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

/**
 * 保存后的重算询问：三个选择摆明了给，不替用户决定。
 * 数字（会动多少段、多少段人工覆盖不参与）在打开前就查好了，不让人先斩后奏。
 */
function RegradePromptDialog({
  impact,
  onClose,
  onPick,
}: {
  impact: RegradeImpact | null;
  onClose: () => void;
  onPick: (scope: 'hole' | 'project') => void;
}) {
  const open = impact != null;
  const line = (label: string, t: { total: number; auto: number; override: number }): string =>
    `${label}：共 ${t.total} 段，重算 ${t.auto} 段，${t.override} 段有人工覆盖不参与`;
  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="要按新参数重算既有分段吗？"
      footer={
        <>
          <Button onClick={onClose}>暂不重算</Button>
          <Button onClick={() => onPick('hole')} disabled={impact == null || impact.hole.auto === 0}>
            重算本孔
          </Button>
          <Button
            variant="primary"
            onClick={() => onPick('project')}
            disabled={impact == null || impact.project.auto === 0}
          >
            重算全项目
          </Button>
        </>
      }
    >
      <p className="text-[0.8125rem] text-slate-700 leading-6">
        判定表与阈值已保存。后续导入立即按新参数走；<b>已经入库的分段</b>要不要现在一起重算？
      </p>
      {impact != null && (
        <div className="mt-2 text-xs text-slate-600 leading-6 tabular-nums">
          <div>{line('当前孔', impact.hole)}</div>
          <div>{line('本项目', impact.project)}</div>
        </div>
      )}
      <div className="rc-notice rc-notice-warn mt-3">
        重算会同时更新完整性等级、围岩类别与判定依据（三者是一套结论，只改其一会让分段、三维、DXF、报表对不上）。
        带人工覆盖的段一律不动。段边界由「归并阈值」决定，那部分仍要重新导入才会变。
      </div>
    </AppDialog>
  );
}
