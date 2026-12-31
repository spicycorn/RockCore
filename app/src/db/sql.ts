// SQL 通道：数据层的最小接口与事务助手，database.ts 把 Rust 命令适配到这个接口上。

export interface Sql {
  execute(sql: string, bind?: unknown[]): Promise<unknown>;
  select<T>(sql: string, bind?: unknown[]): Promise<T[]>;
  /**
   * 单事务执行一组语句（Rust 端单连接全程持锁，事务之间不可能交错）。
   * 返回最后一条 INSERT 的自增 id；无 INSERT 时为 0。
   */
  transaction(statements: { sql: string; params?: unknown[] }[]): Promise<number>;
}

/**
 * 事务执行一组语句：整组原子提交，任一失败整体回滚并抛出原始错误。
 * 事务控制（BEGIN/COMMIT）由 Rust 端 db_transaction 负责，JS 层永远发不出裸 BEGIN，
 * "cannot start a transaction within a transaction" 这类问题在结构上不可能再发生。
 */
export async function runOps(db: Sql, ops: { query: string; values?: unknown[] }[]): Promise<void> {
  if (ops.length === 0) return;
  await db.transaction(ops.map((op) => ({ sql: op.query, params: op.values ?? [] })));
}

/** 从 execute 返回值取自增主键（db_execute 返回 { lastInsertId, rowsAffected }） */
export function lastId(res: unknown): number {
  if (typeof res === 'number') return res;
  const v = (res as { lastInsertId?: unknown } | null)?.lastInsertId;
  return Number(v ?? 0);
}
