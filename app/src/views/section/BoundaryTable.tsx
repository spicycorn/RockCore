// 剖面线上的界线表：列出人工圈定的折线与范围，点「改这条」回到图上继续拖点。
import type { SectionModel } from '../../engine/sectionModel';

interface BoundaryTableProps {
  boundaries: SectionModel['boundaries'];
  editingId: number | null;
  onEdit: (b: SectionModel['boundaries'][number]) => void;
  onRemove: (id: number) => void;
}

export function BoundaryTable({ boundaries, editingId, onEdit, onRemove }: BoundaryTableProps) {
  return (
    <>
      {boundaries.length > 0 && (
        <div className="mt-4">
          <div className="rc-section-label mb-1">这条线上的界线（人工圈定 {boundaries.length} 条）</div>
          <table className="rc-table">
            <thead>
              <tr>
                <th>类型</th>
                <th>备注</th>
                <th>点数</th>
                <th>改于</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {boundaries.map((b) => (
                <tr key={b.id} className={editingId === b.id ? 'rc-row-sel' : ''}>
                  <td>{b.kind === 'polygon' ? '圈定范围' : '分界折线'}</td>
                  <td>{b.note || '—'}</td>
                  <td>{b.points.length}</td>
                  <td>{b.updatedAt.slice(0, 10)}</td>
                  <td className="space-x-2">
                    <button className="rc-link" onClick={() => onEdit(b)}>
                      改这条
                    </button>
                    <button className="rc-link" onClick={() => onRemove(b.id)}>
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
