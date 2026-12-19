/**
 * 照片/附件按文件名配孔（计划 3·S6）。
 * 规则（用户已定，出结果后再核对）：拿项目现有孔号集合做**最长前缀 + 整词边界**匹配——
 * 孔号必须出现在文件名开头，且其后紧跟分隔符（- _ . ( ）或到名字结尾，取最长命中。
 *
 * 为什么不能简单用"包含"：3 号孔会被 30 号孔的照片吃掉（ZK3 命中 ZK30_1.jpg）。
 * 为什么要最长：项目里同时有 ZK3 和 ZK3-1 时，ZK3-1.jpg 应归 ZK3-1 而不是 ZK3。
 * 匹配不上的一律交给人处理，绝不默认挂到当前选中孔。
 */

import { normalizeHoleNo } from './excelImport';

/** 归一化后仍可能出现的边界字符（全角括号已被 NFKC 转成半角；空格在"保留"口径下换成 -） */
const BOUNDARY = /[-_.(!(【]/;

/**
 * 两种归一化口径同时试：
 * keep —— 空格换成 '-'（这样「ZK3 照片」里的空格仍算分隔符，不会把 zk3 和 照片 粘成一坨）；
 * drop —— 空白直接去掉（与孔号自身的 normalizeHoleNo 同口径，容忍孔号里带空格的写法）。
 * 只用 drop 会漏掉"孔号后跟空格"的文件名；只用 keep 会漏掉孔号本身带空格的写法，所以两个都要。
 */
function matchVariants(text: string): [string, string] {
  const keep = text.normalize('NFKC').toLowerCase().replace(/\s+/g, '-');
  return [keep, normalizeHoleNo(text)];
}

/** 去掉目录与扩展名，得到用于匹配的基名 */
export function fileNameBase(name: string): string {
  const noDir = name.replace(/^.*[\\/]/, '');
  const dot = noDir.lastIndexOf('.');
  return dot > 0 ? noDir.slice(0, dot) : noDir;
}

/**
 * 在 holeNos 里找文件名最匹配的孔号；找不到返回 null（不猜）。
 * 返回的是 holeNos 里的原始孔号字符串（写库与展示都用它，不用归一化后的形式）。
 */
export function matchHoleByFileName(fileName: string, holeNos: readonly string[]): string | null {
  const rawBase = fileNameBase(fileName);
  if (rawBase.trim() === '') return null;
  const [baseKeep, baseDrop] = matchVariants(rawBase);
  let best: string | null = null;
  let bestLen = 0;
  for (const no of holeNos) {
    const [keyKeep, keyDrop] = matchVariants(no);
    // 整词边界：ZK3 不能吃掉 ZK30（后面紧跟数字/字母就不算命中）
    const hit = (key: string, base: string): boolean => {
      if (key === '' || key.length > base.length) return false;
      if (!base.startsWith(key)) return false;
      const rest = base.slice(key.length);
      return rest === '' || BOUNDARY.test(rest[0]);
    };
    const matched = hit(keyKeep, baseKeep) || hit(keyDrop, baseDrop);
    if (!matched) continue;
    const len = Math.max(keyKeep.length, keyDrop.length);
    if (len > bestLen) {
      best = no;
      bestLen = len;
    }
  }
  return best;
}
