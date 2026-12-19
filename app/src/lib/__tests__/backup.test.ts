/**
 * 备份与附件压缩的口径用例（计划 8·S6）。
 *
 * 备份这件事的失败模式基本都是"该拦的没拦住"和"该提醒的时候不提醒"，
 * 两种都发生在判断层，所以判断层全部留在这里可测；文件与 SQLite 原语在 Rust（靠 CI cargo check + 人工实跑）。
 */

import { describe, expect, it } from 'vitest';
import {
  BACKUP_REMINDER_DAYS_KEY,
  COMPRESS_MAX_EDGE_KEY,
  DAY_MS,
  DEFAULT_BACKUP_REMINDER_DAYS,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_SIZE_WARN_MB,
  JPEG_QUALITY_KEY,
  LAST_BACKUP_KEY,
  SIZE_WARN_MB_KEY,
  backupAgeDays,
  backupStamp,
  compressDecision,
  formatBytes,
  healthBlocker,
  healthSummary,
  parseCompressMaxEdge,
  parseCompressMinKb,
  parseJpegQuality,
  parseReminderDays,
  parseSizeWarnMb,
  remindText,
  restoreDoneText,
  shouldRemindBackup,
  sizeWarnText,
  suggestBackupName,
  type DbHealth,
} from '../backup';

const NOW = Date.parse('2026-12-16T12:00:00Z');

function health(over: Partial<DbHealth> = {}): DbHealth {
  return {
    path: 'D:\\x\\rockcore-备份-20261216-2031.db',
    size_bytes: 8 * 1024 * 1024,
    sqlite_version: '3.49.1',
    schema_version: 7,
    table_count: 9,
    integrity: 'ok',
    ...over,
  };
}

describe('阈值一律可设置，代码只留默认与合法性校验', () => {
  it('提醒天数：默认 7，能往大调，填 0 = 关掉提醒', () => {
    expect(parseReminderDays(null)).toBe(DEFAULT_BACKUP_REMINDER_DAYS);
    expect(parseReminderDays('')).toBe(DEFAULT_BACKUP_REMINDER_DAYS);
    expect(parseReminderDays('   ')).toBe(DEFAULT_BACKUP_REMINDER_DAYS);
    expect(parseReminderDays('0')).toBe(0);
    expect(parseReminderDays('365')).toBe(365); // 想一年提醒一次也行
    expect(parseReminderDays('-1')).toBe(DEFAULT_BACKUP_REMINDER_DAYS);
    expect(parseReminderDays('一周')).toBe(DEFAULT_BACKUP_REMINDER_DAYS);
    expect(BACKUP_REMINDER_DAYS_KEY).toBe('db.backupReminderDays');
  });

  it('体积提醒阈值同理（0 = 不提醒），且不设业务上限式的小气封顶', () => {
    expect(parseSizeWarnMb(null)).toBe(DEFAULT_SIZE_WARN_MB);
    expect(parseSizeWarnMb('0')).toBe(0);
    expect(parseSizeWarnMb('5000')).toBe(5000);
    expect(parseSizeWarnMb('abc')).toBe(DEFAULT_SIZE_WARN_MB);
    expect(SIZE_WARN_MB_KEY).toBe('db.sizeWarnMb');
  });

  it('附件压缩三项各自有键，非法值回落默认；质量不许低到糊', () => {
    expect(COMPRESS_MAX_EDGE_KEY).toBe('attachment.maxEdge');
    expect(JPEG_QUALITY_KEY).toBe('attachment.jpegQuality');
    expect(parseCompressMaxEdge('0')).toBe(0); // 0 = 明确关掉压缩，原样存
    expect(parseCompressMaxEdge('4000')).toBe(4000);
    expect(parseCompressMaxEdge('-5')).toBe(1600);
    expect(parseCompressMinKb('0')).toBe(0);
    expect(parseJpegQuality('0.9')).toBe(0.9);
    expect(parseJpegQuality('0.1')).toBe(DEFAULT_JPEG_QUALITY); // 低于 0.4 的质量不许生效
    expect(parseJpegQuality('2')).toBe(DEFAULT_JPEG_QUALITY);
  });

  it('上次备份时间戳坏了要按「从没备份」处理，宁多提醒一次', () => {
    expect(LAST_BACKUP_KEY).toBe('db.lastBackupAt');
    expect(backupAgeDays(null, NOW)).toBeNull();
    expect(backupAgeDays('', NOW)).toBeNull();
    expect(backupAgeDays('不是时间', NOW)).toBeNull();
    expect(backupAgeDays(new Date(NOW - 3 * DAY_MS).toISOString(), NOW)).toBeCloseTo(3, 5);
    expect(backupAgeDays(new Date(NOW + 5 * DAY_MS).toISOString(), NOW)).toBe(0); // 时钟倒退不报负数
  });
});

describe('什么时候该提醒备份', () => {
  it('填 0 就绝不再提醒；到阈值才提醒；从没备份过一定提醒', () => {
    expect(shouldRemindBackup(null, 7, NOW)).toBe(true);
    expect(shouldRemindBackup('坏值', 7, NOW)).toBe(true);
    expect(shouldRemindBackup(new Date(NOW - 2 * DAY_MS).toISOString(), 7, NOW)).toBe(false);
    expect(shouldRemindBackup(new Date(NOW - 7 * DAY_MS).toISOString(), 7, NOW)).toBe(true);
    expect(shouldRemindBackup(null, 0, NOW)).toBe(false); // 用户明确不要提醒
    expect(shouldRemindBackup(new Date(NOW - 400 * DAY_MS).toISOString(), 0, NOW)).toBe(false);
  });

  it('提醒文案要带上过了几天和阈值，不能只说「该备份了」', () => {
    const t = remindText(new Date(NOW - 9 * DAY_MS).toISOString(), 7, NOW);
    expect(t).toContain('9 天');
    expect(t).toContain('阈值 7 天');
    expect(remindText(null, 7, NOW)).toContain('还没有备份过');
  });

  it('体积提示：没到阈值不给，0 表示关掉', () => {
    const mb = 1024 * 1024;
    expect(sizeWarnText(12 * mb, 200)).toBeNull();
    expect(sizeWarnText(201 * mb, 200)).toContain('200 MB');
    expect(sizeWarnText(9999 * mb, 0)).toBeNull();
  });
});

describe('体积与文件名显示', () => {
  it('formatBytes 单位跟着量级走，负数与非数不乱显示', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(9.5 * 1024)).toBe('9.5 KB');
    expect(formatBytes(45 * 1024)).toBe('45 KB');
    expect(formatBytes(8 * 1024 * 1024)).toBe('8.0 MB');
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');
    expect(formatBytes(-1)).toBe('未知');
    expect(formatBytes(Number.NaN)).toBe('未知');
  });

  it('备份文件名带日期与时分，同一天多次备份不会互相覆盖', () => {
    // 备份文件名用本地时间（给用户看的）。断言也要从"本地时间"构造：
    // 之前写死带 +08:00 的 UTC 时刻，在 CI（UTC 时区）会落到前一天，把门禁跑红过。
    const a = suggestBackupName(new Date(2026, 11, 16, 13, 5).getTime()); // 本地 2026-12-16 13:05
    expect(a).toMatch(/^rockcore-备份-\d{8}-\d{4}\.db$/);
    expect(a).toBe('rockcore-备份-20261216-1305.db');
    expect(backupStamp(new Date(2026, 0, 2, 3, 4).getTime())).toBe('20260102-0304');
    expect(suggestBackupName(new Date(2026, 11, 16, 13, 5).getTime())).not.toBe(
      suggestBackupName(new Date(2026, 11, 16, 18, 5).getTime()),
    );
  });
});

describe('恢复前的把关', () => {
  it('摘要一行看得到 SQLite 版本、表数、完整性与体积', () => {
    const s = healthSummary(health());
    expect(s).toContain('3.49.1');
    expect(s).toContain('9 张表');
    expect(s).toContain('ok');
    expect(s).toContain('8.0 MB');
  });

  it('完整性不是 ok、没有表、0 字节，任何一条都不许进二次确认', () => {
    expect(healthBlocker(health())).toBeNull();
    expect(healthBlocker(health({ integrity: '*** in database N ***' }))).toContain('不是 ok');
    expect(healthBlocker(health({ table_count: 0 }))).toContain('没有任何表');
    expect(healthBlocker(health({ size_bytes: 0 }))).toContain('0 字节');
  });

  it('恢复完成后必须说清「要重启才生效」以及留底在哪', () => {
    const t = restoreDoneText('D:\\app\\rockcore.pre-restore-20261216-2031.db');
    expect(t).toContain('重新打开');
    expect(t).toContain('rockcore.pre-restore-20261216-2031.db');
  });
});

describe('附件压不压，得有说法', () => {
  it('关掉压缩、非图片、矢量图、动图都不压，且各自给出原因', () => {
    expect(compressDecision('image/jpeg', 3 * 1024 * 1024, 0, 64).doCompress).toBe(false);
    expect(compressDecision('application/pdf', 3 * 1024 * 1024, 1600, 64).doCompress).toBe(false);
    expect(compressDecision('image/svg+xml', 3 * 1024 * 1024, 1600, 64).reason).toContain('矢量');
    expect(compressDecision('image/gif', 3 * 1024 * 1024, 1600, 64).reason).toContain('掉帧');
    expect(compressDecision(null, 3 * 1024 * 1024, 1600, 64).doCompress).toBe(false);
  });

  it('小图不值得压；把最小体积调成 0 就一律压', () => {
    expect(compressDecision('image/jpeg', 30 * 1024, 1600, 64).doCompress).toBe(false);
    expect(compressDecision('image/jpeg', 30 * 1024, 1600, 0).doCompress).toBe(true);
    expect(compressDecision('image/png', 4 * 1024 * 1024, 1600, 64).doCompress).toBe(true);
  });
});
