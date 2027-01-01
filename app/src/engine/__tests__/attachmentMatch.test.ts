/**
 * 按文件名配孔的规则用例（计划 3·S6/S7）。
 * 重点守两条：① 最长命中优先（ZK3-1 不能被 ZK3 抢走）；
 * ② 整词边界（ZK3 绝不能吃掉 ZK30——用"包含"匹配就会错，这正是最容易出的事故）。
 */
import { describe, expect, it } from 'vitest';
import { SKIP_HOLE, fileNameBase, matchHoleByFileName, resolveAttachHole } from '../attachmentMatch';

describe('matchHoleByFileName：最长前缀 + 整词边界', () => {
  it('孔号在 ZK3 与 ZK3-1 并存时，ZK3-1 的照片归 ZK3-1', () => {
    const holes = ['ZK3', 'ZK3-1'];
    expect(matchHoleByFileName('ZK3-1.jpg', holes)).toBe('ZK3-1');
    expect(matchHoleByFileName('ZK3-1 岩心.jpg', holes)).toBe('ZK3-1');
    expect(matchHoleByFileName('ZK3-3.jpg', holes)).toBe('ZK3');
  });

  it('项目里只有 ZK3 时，ZK3-1.jpg 归 ZK3（现场常见：一个孔多张照片）', () => {
    expect(matchHoleByFileName('ZK3-1.jpg', ['ZK3'])).toBe('ZK3');
    expect(matchHoleByFileName('ZK3.jpg', ['ZK3'])).toBe('ZK3');
  });

  it('3 号孔与 30 号孔不能互相吃掉（子串匹配的经典事故）', () => {
    const holes = ['ZK3', 'ZK30'];
    expect(matchHoleByFileName('ZK30-2.jpg', holes)).toBe('ZK30');
    expect(matchHoleByFileName('ZK3-2.jpg', holes)).toBe('ZK3');
    expect(matchHoleByFileName('ZK30.jpg', holes)).toBe('ZK30');
    const bare = ['3', '30'];
    expect(matchHoleByFileName('30.jpg', bare)).toBe('30');
    expect(matchHoleByFileName('3.jpg', bare)).toBe('3');
    expect(matchHoleByFileName('3-1.jpg', bare)).toBe('3');
  });

  it('项目里只有 3 号孔时，30 号孔的照片绝不能错挂到 3 号孔（包含匹配必错）', () => {
    expect(matchHoleByFileName('ZK30现场.jpg', ['ZK3'])).toBeNull();
    expect(matchHoleByFileName('30-1.jpg', ['3'])).toBeNull();
    expect(matchHoleByFileName('12-3.jpg', ['1'])).toBeNull();
  });

  it('孔号必须出现在开头：中间或结尾包含不算命中（不猜）', () => {
    expect(matchHoleByFileName('abc-ZK3-1.jpg', ['ZK3'])).toBeNull();
    expect(matchHoleByFileName('照片1-ZK3.jpg', ['ZK3'])).toBeNull();
    expect(matchHoleByFileName('DSC_0012.jpg', ['0012'])).toBeNull();
    expect(matchHoleByFileName('现场照片.jpg', ['ZK3'])).toBeNull();
  });

  it('全半角、大小写、空格与括号分隔都归一化后再比', () => {
    expect(matchHoleByFileName('ｚｋ３ 照片.jpg', ['ZK3'])).toBe('ZK3');
    expect(matchHoleByFileName('zk3(1).jpg', ['ZK3'])).toBe('ZK3');
    expect(matchHoleByFileName('ZK3_2.jpg', ['ZK3'])).toBe('ZK3');
    expect(matchHoleByFileName('ZK3.现场.jpg', ['ZK3'])).toBe('ZK3');
  });

  it('纯数字孔号也认（B1 填数字的表读出来就是 "12"）', () => {
    expect(matchHoleByFileName('12-3.jpg', ['12', '123'])).toBe('12');
    expect(matchHoleByFileName('123.jpg', ['12', '123'])).toBe('123');
  });

  it('空文件名 / 空孔号集合一律不命中', () => {
    expect(matchHoleByFileName('.jpg', ['ZK3'])).toBeNull();
    expect(matchHoleByFileName('ZK3.jpg', [])).toBeNull();
    expect(matchHoleByFileName('ZK3.jpg', ['', '  '])).toBeNull();
  });

  it('fileNameBase 去掉目录与扩展名', () => {
    expect(fileNameBase('C:\\照片\\ZK3-1.jpg')).toBe('ZK3-1');
    expect(fileNameBase('/tmp/ZK3.现场.png')).toBe('ZK3.现场');
    expect(fileNameBase('无扩展名')).toBe('无扩展名');
  });
});

describe('resolveAttachHole：一个文件最终归哪个孔（报告 F-02）', () => {
  it('没设默认孔时，配不上就是没着落——软件不因为"当前正选中某孔"替他挂', () => {
    expect(resolveAttachHole(null, '')).toEqual({ hole: '', via: 'none' });
    expect(resolveAttachHole(null, '', '')).toEqual({ hole: '', via: 'none' });
  });

  it('人明确设了默认孔才生效，而且不盖掉自动匹配的结果', () => {
    expect(resolveAttachHole(null, '', 'DXK02')).toEqual({ hole: 'DXK02', via: 'default' });
    expect(resolveAttachHole('ZK5', '', 'DXK02')).toEqual({ hole: 'ZK5', via: 'auto' });
  });

  it('人工指定的优先级最高：默认孔与自动匹配都得让路', () => {
    expect(resolveAttachHole('ZK5', 'ZK7', 'DXK02')).toEqual({ hole: 'ZK7', via: 'manual' });
    expect(resolveAttachHole(null, 'ZK7', 'DXK02')).toEqual({ hole: 'ZK7', via: 'manual' });
  });

  it('「跳过这个文件」一票否决：设了默认孔也不许挂', () => {
    expect(resolveAttachHole('ZK5', SKIP_HOLE, 'DXK02')).toEqual({ hole: '', via: 'none' });
    expect(resolveAttachHole(null, SKIP_HOLE, 'DXK02')).toEqual({ hole: '', via: 'none' });
  });

  it('默认孔本身被填成跳过值时不生效（防御：不把内部哨兵值当孔号挂上去）', () => {
    expect(resolveAttachHole(null, '', SKIP_HOLE)).toEqual({ hole: '', via: 'none' });
  });
});
