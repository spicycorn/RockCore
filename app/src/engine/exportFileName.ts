// 导出文件名的共用件：Excel / SVG / PNG / DXF 的落地名都靠它兜底。
// Windows 不允许文件名里出现 \ / : * ? " < > |，工程名与剖面线名都是人敲的，必须过这一道。

/** 把任意文本压成可当文件名的一段：非法字符换成下划线，去掉首尾空白。 */
export function safeFileName(text: string): string {
  return text.replace(/[\\/:*?"<>|]/g, '_').trim();
}
