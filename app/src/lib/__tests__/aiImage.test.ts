import { describe, expect, it } from 'vitest';
import {
  AI_IMAGE_MAX_MB_MAX,
  AI_IMAGE_MAX_MB_MIN,
  DEFAULT_AI_IMAGE_MAX_MB,
  checkAiImageSize,
  formatKb,
  imageBytesToDataUrl,
  parseAiImageMaxMb,
} from '../aiImage';

const bytes = (n: number): Uint8Array => new Uint8Array(Array.from({ length: n }, (_, i) => i % 256));

describe('AI 图片参数与校验', () => {
  it('parseAiImageMaxMb：空/非数字回默认 5；夹在 1–50', () => {
    expect(parseAiImageMaxMb('')).toBe(DEFAULT_AI_IMAGE_MAX_MB);
    expect(parseAiImageMaxMb(null)).toBe(DEFAULT_AI_IMAGE_MAX_MB);
    expect(parseAiImageMaxMb('abc')).toBe(DEFAULT_AI_IMAGE_MAX_MB);
    expect(parseAiImageMaxMb('0')).toBe(AI_IMAGE_MAX_MB_MIN);
    expect(parseAiImageMaxMb('999')).toBe(AI_IMAGE_MAX_MB_MAX);
    expect(parseAiImageMaxMb('8')).toBe(8);
    expect(parseAiImageMaxMb('2.9')).toBe(2);
  });

  it('formatKb：B / KB / MB 三档', () => {
    expect(formatKb(512)).toBe('512 B');
    expect(formatKb(2048)).toBe('2 KB');
    expect(formatKb(3 * 1024 * 1024)).toBe('3.0 MB');
  });

  it('imageBytesToDataUrl：png/jpg → image/* 的 data URL；不认识/非图片/空字节 → null', () => {
    const url = imageBytesToDataUrl('photo.png', bytes(4));
    expect(url).toMatch(/^data:image\/png;base64,/);
    expect(imageBytesToDataUrl('a.jpg', bytes(2))).toMatch(/^data:image\/jpeg;base64,/);
    expect(imageBytesToDataUrl('a.exe', bytes(2))).toBeNull();
    expect(imageBytesToDataUrl('a.pdf', bytes(2))).toBeNull();
    expect(imageBytesToDataUrl('a.png', new Uint8Array(0))).toBeNull();
  });

  it('checkAiImageSize：空文件/超上限给可读错误；正常通过返回 null', () => {
    expect(checkAiImageSize('a.png', 1024, 5)).toBeNull();
    expect(checkAiImageSize('a.png', 0, 5)).toContain('空文件');
    const big = checkAiImageSize('big.png', 6 * 1024 * 1024, 5);
    expect(big).toContain('超过单张上限 5 MB');
    expect(big).toContain('big.png');
  });
});
