/**
 * 「清掉一个孔名下的数据」的唯一出处。
 *
 * 重导入前要清、删孔也要清，两处必须是同一口径。写第二遍的坏处不是重复几行，
 * 而是将来新增一张挂孔的表时只改一边——表现是孔删掉了、数据还在库里，
 * 而界面上永远看不见，只有两份报表对不上时才被发现。
 *
 * 返回 db.transaction 的原生形态：调用方把它**展开进自己那一个事务**。
 * 清理与写入必须原子——另起一次事务就会留下「孔被清空、新数据没进来」的洞。
 */
export function clearBoreholeOps(boreholeId: number): { sql: string; params: unknown[] }[] {
  return [
    { sql: 'DELETE FROM segments WHERE borehole_id = ?1', params: [boreholeId] },
    {
      sql: 'DELETE FROM run_stats WHERE batch_id IN (SELECT id FROM import_batches WHERE borehole_id = ?1)',
      params: [boreholeId],
    },
    { sql: 'DELETE FROM import_batches WHERE borehole_id = ?1', params: [boreholeId] },
  ];
}
