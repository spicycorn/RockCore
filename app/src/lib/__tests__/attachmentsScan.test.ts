/**
 * 批量挂附件的文件夹扫描用例（计划 13·S5）。
 *
 * 这些函数是"把整个文件夹交进来"这件事的全部判据所在：
 * 路径怎么分文件夹/文件、哪些类型收哪些不收、递归深度与扫描上限的合法性口径。
 * Rust 那条 list_files_in_dir 本机没有工具链编不了（CI 的 cargo check 管编译），
 * 所以行为上最容易出错的部分——分隔符、白名单、0=不限——都在这一层用例子卡住。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCAN_DEPTH,
  DEFAULT_SCAN_FILES,
  filterAttachablePaths,
  parseScanDepth,
  parseScanFiles,
  scanLimitLabel,
  splitDropPaths,
} from '../attachments';

describe('splitDropPaths：把拖进来的路径分成文件夹与文件', () => {
  it('Windows 反斜杠与正斜杠都认；有扩展名的算文件，没有的算文件夹', () => {
    const { dirs, files } = splitDropPaths([
      'D:\\现场照片\\2026年',
      'D:/现场照片/ZK3-1.jpg',
      '\\\\nas\\共享\\孔口照片',
      'ZK3.pdf',
    ]);
    expect(dirs).toEqual(['D:\\现场照片\\2026年', '\\\\nas\\共享\\孔口照片']);
    expect(files).toEqual(['D:/现场照片/ZK3-1.jpg', 'ZK3.pdf']);
  });

  it('目录名里带点也算目录（只看最后一段有没有点）', () => {
    const { dirs, files } = splitDropPaths(['D:\\v1.2 备份\\照片', 'D:\\v1.2 备份\\a.jpg']);
    expect(dirs).toEqual(['D:\\v1.2 备份\\照片']);
    expect(files).toEqual(['D:\\v1.2 备份\\a.jpg']);
  });

  it('空白项丢掉；全空输入不炸', () => {
    expect(splitDropPaths([])).toEqual({ dirs: [], files: [] });
    expect(splitDropPaths(['  ', ''])).toEqual({ dirs: [], files: [] });
  });
});

describe('filterAttachablePaths：只收白名单，其余报原因', () => {
  it('图片与 PDF 留下（扩展名大小写不敏感）', () => {
    const { keep, skipped } = filterAttachablePaths([
      'a\\ZK1.jpg',
      'a\\ZK2.JPEG',
      'a\\ZK3.png',
      'a\\ZK4.GIF',
      'a\\ZK5.webp',
      'a\\ZK6.bmp',
      'a\\ZK7.pdf',
    ]);
    expect(keep).toHaveLength(7);
    expect(skipped).toEqual([]);
  });

  it('非图片/PDF 一律不收，且必须带回能给人看的理由（不许静默丢）', () => {
    const { keep, skipped } = filterAttachablePaths(['x\\说明.docx', 'x\\原始数据.xlsx', 'x\\无扩展名']);
    expect(keep).toEqual([]);
    expect(skipped).toHaveLength(3);
    for (const s of skipped) {
      expect(s.reason).toContain('类型不收');
      expect(s.reason).toContain('pdf');
    }
    expect(skipped.map((s) => s.path)).toEqual(['x\\说明.docx', 'x\\原始数据.xlsx', 'x\\无扩展名']);
  });
});

describe('扫描参数：设置项的合法性口径（阈值不硬编码，但非法输入必须兜住）', () => {
  it('递归深度：0 合法（只列这一层），负数/小数/超大/非数字回落默认', () => {
    expect(parseScanDepth('0')).toBe(0);
    expect(parseScanDepth('3')).toBe(3);
    expect(parseScanDepth('64')).toBe(64);
    expect(parseScanDepth(null)).toBe(DEFAULT_SCAN_DEPTH);
    expect(parseScanDepth('')).toBe(DEFAULT_SCAN_DEPTH);
    expect(parseScanDepth('   ')).toBe(DEFAULT_SCAN_DEPTH); // 空串/空白是"没填"，不能当 0=只列一层
    expect(parseScanDepth('-1')).toBe(DEFAULT_SCAN_DEPTH);
    expect(parseScanDepth('2.5')).toBe(DEFAULT_SCAN_DEPTH);
    expect(parseScanDepth('abc')).toBe(DEFAULT_SCAN_DEPTH);
    expect(parseScanDepth('999')).toBe(DEFAULT_SCAN_DEPTH); // 手滑输入，当误输入兜住而不是真钻 999 层
  });

  it('扫描上限：0 表示不限（不能把 0 当非法回落默认）', () => {
    expect(parseScanFiles('0')).toBe(0);
    expect(parseScanFiles('12000')).toBe(12000);
    expect(parseScanFiles(null)).toBe(DEFAULT_SCAN_FILES);
    expect(parseScanFiles('')).toBe(DEFAULT_SCAN_FILES);
    expect(parseScanFiles('-5')).toBe(DEFAULT_SCAN_FILES);
    expect(parseScanFiles('1.5')).toBe(DEFAULT_SCAN_FILES);
    expect(parseScanFiles('nan')).toBe(DEFAULT_SCAN_FILES);
  });

  it('上限文案：0 要说"不限条数"，不能显示"最多 0 个文件"', () => {
    expect(scanLimitLabel(0)).toBe('不限条数');
    expect(scanLimitLabel(5000)).toContain('5000');
  });
});
