// @vitest-environment jsdom
/**
 * Tauri 命令封装的账实锁：命令名与参数键名必须与 Rust 侧的 `#[tauri::command]` 一字不差。
 *
 * 这里最危险的错不会在编译期暴露：参数名写成 snake_case，Tauri 按 camelCase 映射，
 * 命令因缺参直接失败，而调用方把异常吞成空数组——界面上看就是「这个目录没有文件」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invokeMock(cmd, args) }));

import * as tauri from '../tauri';

type Call = [cmd: string, args: Record<string, unknown>];
const calls = (): Call[] => invokeMock.mock.calls.map((c) => [String(c[0]), c[1] as Record<string, unknown>]);

beforeEach(() => invokeMock.mockClear());

describe('IPC 封装：命令名与参数形状', () => {
  it('八个封装打出去的命令名与 Rust 的注册表逐一对应', async () => {
    await tauri.readFileBytes('C:/a/岩心.xlsx');
    await tauri.writeFileBytes('C:/o/成果表.xlsx', new Uint8Array([1, 2]));
    await tauri.bundledTemplate();
    await tauri.listFilesInDir('C:/o/照片', 2, 500);
    await tauri.backupDatabase('C:/bak/x.db');
    await tauri.verifyBackup('C:/bak/x.db');
    await tauri.stageRestore('C:/bak/x.db', '20270101-120000');
    await tauri.dbSizes();
    expect(calls().map(([cmd]) => cmd)).toEqual([
      'read_file_bytes',
      'write_file_bytes',
      'bundled_template',
      'list_files_in_dir',
      'backup_database',
      'verify_backup',
      'stage_restore',
      'db_sizes',
    ]);
  });

  it('多参数命令的键名走 camelCase：写成 snake_case 就会缺参失败并被调用方吞成空表', async () => {
    await tauri.listFilesInDir('C:/o/照片', 2, 500);
    const [, args] = calls()[0];
    expect(Object.keys(args).sort()).toEqual(['dir', 'maxDepth', 'maxFiles']);
    expect(args).toEqual({ dir: 'C:/o/照片', maxDepth: 2, maxFiles: 500 });
  });

  it('备份与恢复的入参名各自对上 Rust 形参（dest/path/src+stamp 不是一回事）', async () => {
    await tauri.backupDatabase('C:/bak/x.db');
    await tauri.verifyBackup('C:/bak/x.db');
    await tauri.stageRestore('C:/bak/x.db', 'S1');
    expect(calls().map(([, a]) => Object.keys(a))).toEqual([['dest'], ['path'], ['src', 'stamp']]);
  });

  it('读回来的字节按视图偏移剥干净：给上层的 ArrayBuffer 不带多余尾巴', async () => {
    const backing = new Uint8Array([9, 8, 7, 6]);
    invokeMock.mockResolvedValueOnce(backing.subarray(1));
    const buf = await tauri.readFileBytes('C:/a/b.xlsx');
    expect(buf.byteLength).toBe(3);
    expect(new Uint8Array(buf)).toEqual(new Uint8Array([8, 7, 6]));
  });

  it('写字节走原始字节通道：bytes 原样交给 Rust，不逐元素装箱', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    await tauri.writeFileBytes('C:/o/a.bin', bytes);
    expect(calls()[0][1]).toEqual({ path: 'C:/o/a.bin', bytes });
  });

  it('isTauri 只在桌面壳里为真，浏览器开发态为假', () => {
    expect(tauri.isTauri()).toBe(false);
    const w = window as unknown as Record<string, unknown>;
    w.__TAURI_INTERNALS__ = {};
    expect(tauri.isTauri()).toBe(true);
    delete w.__TAURI_INTERNALS__;
  });
});
