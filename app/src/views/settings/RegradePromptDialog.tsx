// 改了判级口径后的提示：列出有多少段会被重判，确认后才执行。

import type { RegradeImpact } from '../../store/app';
import { AppDialog, Button } from '../../components/ui';

/**
 * 保存后的重算询问：三个选择摆明了给，不替用户决定。
 * 数字（会动多少段、多少段按人工覆盖的等级判）在打开前就查好了，不让人先斩后奏。
 */
export function RegradePromptDialog({
  impact,
  onClose,
  onPick,
}: {
  impact: RegradeImpact | null;
  onClose: () => void;
  onPick: (scope: 'hole' | 'project') => void;
}) {
  const open = impact != null;
  const line = (label: string, t: { total: number; auto: number; override: number }): string =>
    `${label}：共 ${t.total} 段，重算 ${t.auto} 段，${t.override} 段按人工覆盖的等级判（等级不动）`;
  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="要按新参数重算既有分段吗？"
      footer={
        <>
          <Button onClick={onClose}>暂不重算</Button>
          <Button onClick={() => onPick('hole')} disabled={impact == null || impact.hole.auto === 0}>
            重算本孔
          </Button>
          <Button
            variant="primary"
            onClick={() => onPick('project')}
            disabled={impact == null || impact.project.auto === 0}
          >
            重算全项目
          </Button>
        </>
      }
    >
      <p className="text-[0.8125rem] text-slate-700 leading-6">
        判定表与阈值已保存。后续导入立即按新参数走；<b>已经入库的分段</b>要不要现在一起重算？
      </p>
      {impact != null && (
        <div className="mt-2 text-xs text-slate-600 leading-6 tabular-nums">
          <div>{line('当前孔', impact.hole)}</div>
          <div>{line('本项目', impact.project)}</div>
        </div>
      )}
      <div className="rc-notice rc-notice-warn mt-3">
        重算会同时更新完整性等级、围岩类别与判定依据（三者是一套结论，只改其一会让分段、三维、DXF、报表对不上）。
        带人工覆盖的段一律不动。段边界由「归并阈值」决定，那部分仍要重新导入才会变。
      </div>
    </AppDialog>
  );
}
