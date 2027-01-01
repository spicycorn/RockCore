/**
 * 系统对话框封装（打开/另存为）。
 */

import { open, save } from '@tauri-apps/plugin-dialog';

import { ATTACH_EXT_MIME } from './attachments';

/** 选择要导入的 xlsx（可一次多选做批量导入），返回路径数组或 null */
export function pickExcelFiles(): Promise<string[] | null> {
  return open({
    multiple: true,
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
  });
}

/** 选择要附加到钻孔的文件（岩心照片等），支持多选；返回路径数组或 null */
export function pickAttachmentFiles(): Promise<string[] | null> {
  return open({
    multiple: true,
    filters: [
      {
        name: '岩心照片 / 附件',
        // 与数据层白名单同一出处：选得到的文件必然挂得上，不在这里各写一份清单
        extensions: Object.keys(ATTACH_EXT_MIME),
      },
    ],
  });
}

/** 选一个文件夹（批量挂附件：整个文件夹拖不进来时用它挑）；返回目录路径或 null */
export function pickFolder(): Promise<string | null> {
  return open({ directory: true });
}

/** 另存为对话框，返回路径或 null */
export function saveFileAs(defaultName: string, extensions: string[]): Promise<string | null> {
  return save({
    defaultPath: defaultName,
    filters: [{ name: extensions.join('/').toUpperCase(), extensions }],
  });
}

/** 选一个数据库备份文件（恢复用）；返回目录路径或 null */
export async function pickBackupFile(): Promise<string | null> {
  const picked = await open({ filters: [{ name: '数据库备份', extensions: ['db', 'sqlite'] }] });
  if (Array.isArray(picked)) {
    // 插件的类型把多选结果标成 any[]，这里先收成 unknown 再判：
    // 拿 any 直接 return 会把"根本不是字符串的路径"传给调用方，恢复流程就会拿着它去开库
    const [first]: unknown[] = picked;
    return typeof first === 'string' ? first : null;
  }
  return picked ?? null;
}
