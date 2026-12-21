/**
 * AI 模式闸门的负面用例（PLAN-mxwkopzw S3 新增，不改任何既有用例）。
 *
 * 这组测试要守的是权限模型本身：计划模式必须**一次写都做不出来**；操作软件档改数据前必须真的先备份过；
 * 源码与门禁只能在修改软件档。断言的是判定与调用顺序，不是按钮是否变灰。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { gateDecision, resetBackupFlag, withAiGate } from '../aiGate';
import { setAiMode } from '../aiMode';

const WRITE_NAMES = [
  'create_project',
  'create_borehole',
  'preview_import',
  'commit_import',
  'update_segment',
  'batch_apply',
  'recompute_project',
  'export_report_excel',
  'write_source',
  'run_guard',
  'apply_evolution',
  'rollback_evolution',
  'write_plugin',
];

beforeEach(() => {
  resetBackupFlag();
  setAiMode('plan');
});

describe('AI 模式闸门', () => {
  it('计划模式：除备份外，任何写动作都被拒且给出可读原因', () => {
    for (const name of WRITE_NAMES) {
      const d = gateDecision(name, 'plan');
      expect(d.ok, `计划模式下 ${name} 不应放行`).toBe(false);
      if (!d.ok) {
        expect(d.reason).toContain('计划模式');
        expect(d.reason.length).toBeGreaterThan(10);
      }
    }
    // 唯一放开的写：备份是只增不改的安全动作
    expect(gateDecision('backup_now', 'plan').ok).toBe(true);
  });

  it('操作软件档：能改数据，但改代码、跑门禁、应用热更都被挡', () => {
    resetBackupFlag();
    setAiMode('operate');
    // 未先备份前，改数据的写会被前置条件拦住
    const blocked = gateDecision('update_segment', 'operate');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toContain('备份');
    // 软件自身的事，这一档一律不放
    for (const name of ['write_source', 'run_guard', 'apply_evolution', 'write_plugin']) {
      const d = gateDecision(name, 'operate');
      expect(d.ok, `操作软件档不应允许 ${name}`).toBe(false);
      if (!d.ok) expect(d.reason).toContain('修改软件');
    }
  });

  it('写前先备份：顺序可被断言——备份成功后才放行写', async () => {
    resetBackupFlag();
    setAiMode('operate');
    const calls: string[] = [];

    const backup = withAiGate({
      name: 'backup_now',
      handler: async () => {
        calls.push('backup_now');
        return { ok: true };
      },
    });
    const commit = withAiGate({
      name: 'commit_import',
      handler: async () => {
        calls.push('commit_import');
        return { ok: true };
      },
    });

    // 先试写：必须被拒，且**没有**真的执行到 handler
    const first = (await commit.handler()) as { error?: string };
    expect(first.error).toContain('备份');
    expect(calls).toEqual([]);

    // 备份成功后，同一写才放行
    await backup.handler();
    const second = (await commit.handler()) as { ok?: boolean };
    expect(second.ok).toBe(true);
    // 顺序：备份必须早于写
    expect(calls).toEqual(['backup_now', 'commit_import']);
  });

  it('备份失败不解锁：handler 返回 error 时仍视为未备份', async () => {
    resetBackupFlag();
    setAiMode('operate');
    const failingBackup = withAiGate({
      name: 'backup_now',
      handler: async () => ({ error: '磁盘写不进' }),
    });
    await failingBackup.handler();
    const d = gateDecision('update_segment', 'operate');
    expect(d.ok).toBe(false);
  });

  it('修改软件档：源码、门禁、应用热更、写插件可用；只读工具任何档都可用', () => {
    setAiMode('modify');
    for (const name of ['write_source', 'run_guard', 'apply_evolution', 'write_plugin', 'rollback_evolution']) {
      expect(gateDecision(name, 'modify').ok, `修改软件档应允许 ${name}`).toBe(true);
    }
    for (const name of ['get_context', 'list_segments', 'read_source', 'switch_view']) {
      expect(gateDecision(name, 'plan').ok, `${name} 是只读，任何档都该放行`).toBe(true);
    }
  });

  it('未登记的工具名一律拒绝：新动作不许默认拿到权限', () => {
    setAiMode('modify');
    const d = gateDecision('drop_everything', 'modify');
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.reason).toContain('未登记');
  });
});
