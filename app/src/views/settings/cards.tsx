// 设置页的卡片：字号档位、报表页眉、数据与备份。每张卡只管自己那组偏好。

import { useEffect, useState } from 'react';
import { useApp } from '../../store/app';
import { Button, Field } from '../../components/ui';
import { getSetting, setSetting } from '../../db';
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
} from '../../lib/backup';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_PRESETS,
  fontScaleLabel,
  parseFontScale,
  suggestFontScaleForDevicePixelRatio,
} from '../../lib/theme';
import {
  DEFAULT_REPORT_HEADER_PREFS,
  REPORT_HEADER_PREFS_KEY,
  formatReportHeaderPrefs,
  parseReportHeaderPrefs,
  type ReportHeaderField,
  type ReportHeaderPrefs,
} from '../../engine/reportModel';
import { NumField, TextField } from './fields';

/**
 * 显示（计划 12·S5）：字号档位。
 * 档位按钮只是常用落点，值本身连续可调；数字框失焦或回车才落库（避免每敲一个字写一次库）。
 * 整棵界面走 rem，改的就是 :root 的 --rc-font-scale；表格行高由内容实测、虚拟化会重算窗口，
 * 所以调大字号不会把行挤到一起——这也是为什么界面里禁止再写方括号像素字号（门禁脚本会拦）。
 */
export function FontScaleCard() {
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
        hint={`当前 ${fontScaleLabel(fontScale)}。所有文字按 rem 缩放，这一档会同时作用于顶栏、表格、对话框与图表；阈值等数值本身不受影响。`}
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

/**
 * 报表抬头的全局默认（计划 6·S2），与字号档位同属"显示"分区。
 *
 * 它是**默认层**而不是权威层：项目对话框里填了就以项目为准，两边都空着就导出后手签——
 * 三层顺序在 reportModel.resolveReportHeader 里只写一份，这里不自己判优先级。
 */
export function ReportHeaderPrefsFields() {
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

/**
 * 数据备份与体积（计划 8·S2/S3/S5）。
 *
 * 为什么备份不是"拷贝 rockcore.db"：库跑在 WAL 模式下，最近的写入还在 -wal 里，
 * 只拷主文件会拿到一个缺最后几笔的库；软件里的一键备份走 SQLite 的 VACUUM INTO，
 * 出来就是合并过 WAL 的单文件。恢复则是「校验 → 二次确认 → 自动留底 → 排队换身 → 重启生效」，
 * 因为本进程一直占着 rockcore.db，就地覆盖不安全。
 */
export function DataCard() {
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
          hint="距上次备份超过这么多天，就在顶栏亮一个黄色图标；填 0 = 不提醒。"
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
