/**
 * 各域工具共用的取数与落盘助手。**只做搬运**：业务判定一律留在 engine / store，这里不写第二套口径。
 */
import { useApp } from '../../store/app';
import { dbSizes } from '../tauri';

export const obj = (props: Record<string, unknown>, required: string[] = []): object => ({
  type: 'object',
  properties: props,
  required,
  additionalProperties: false,
});

export const num = (desc: string) => ({ type: 'number', description: desc });

export const int = (desc: string) => ({ type: 'integer', description: desc });

export const str = (desc: string) => ({ type: 'string', description: desc });

/** 库路径的唯一真源在 Rust（`resolve_db_path`）。
 *  界面 store 里那份 `dbStatus.dbPath` 只是缓存：没人打开过库、或还没刷新过，它就是空串。
 *  快照与备份的落点不能建立在"界面恰好显示过"之上，所以缓存为空就直接问 Rust 一次。 */
export async function currentDbPath(): Promise<string> {
  const cached = useApp.getState().dbStatus?.dbPath ?? '';
  if (cached !== '') return cached;
  const fresh = await dbSizes();
  return fresh.dbPath ?? '';
}
