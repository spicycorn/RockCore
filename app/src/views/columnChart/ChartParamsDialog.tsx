// 出图参数对话框：比例尺、幅面、页边注记开关，改动即时反映到预览。

import { type ChartSettings } from '../../engine/columnModel';
import { AppDialog, Button, Field } from '../../components/ui';

/**
 * 出图参数对话框。这里的原则与全局一致：**没有业务上限**，
 * 只有防误输入的合法性夹取（在 normalizeColumnOptions 里做），
 * 所以填了离谱的值不会被偷偷改掉，而是会在图上以警告条的形式说明被夹到哪。
 */
export function ChartParamsDialog({
  open,
  settings,
  onPatch,
  onClose,
  onReset,
}: {
  open: boolean;
  settings: ChartSettings;
  onPatch: (field: keyof ChartSettings, value: number | boolean | string) => void;
  onClose: () => void;
  onReset: () => void;
}) {
  const num = (field: keyof ChartSettings, label: string, hint: string, step = 1): React.ReactNode => (
    <Field key={field} label={label} hint={hint}>
      <input
        type="number"
        step={step}
        min={0}
        className="h-7 w-20 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
        value={String(settings[field])}
        onChange={(e) => onPatch(field, Number(e.target.value))}
      />
    </Field>
  );
  return (
    <AppDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title="柱状图出图参数"
      footer={
        <>
          <Button onClick={onReset}>恢复默认</Button>
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <p className="mb-2 text-xs text-slate-500 leading-6">
        这里的数字都是纸面毫米。填 0 就是关掉那一块（如图头、页脚图例条）；
        离谱的值不会被偷偷改掉，但会在图上告诉你被夹到了哪个合法范围。
      </p>
      <div className="grid grid-cols-3 gap-2">
        {num('marginMm', '页边距 (mm)', '四周留白；打印时边距选「无」，纸张尺寸由 @page 决定')}
        {num('headerMm', '图头高 (mm)', '首页抬头信息区高度，0 = 不画图头')}
        {num('continuationMm', '续页条 (mm)', '第二页起的窄条，写孔号与本页深度区间')}
        {num('footerMm', '页脚图例 (mm)', '每页底部的图例条，0 = 不画图例')}
        {num('textHeightMm', '图面字号 (mm)', '说明栏文字高度，2.5mm≈7pt')}
        {num('exportDpi', 'PNG 密度 (dpi)', '导出位图用；300 是打印常用密度')}
      </div>
      <div className="mt-3 rc-section-label">分栏宽度（mm）</div>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {num('depthAxisMm', '深度轴', '刻度与深度数字所在的一栏')}
        {num('coreMm', '孔身', '未记录段在这里画灰斜线（岩性未录入，这里不画岩性花纹）')}
        {num('classMm', '围岩类别', '五色带 + 罗马字')}
        {num('integrityMm', '完整程度', '五档色带，人工覆盖画角标')}
        {num('rqdMm', 'RQD', '0–100 的阶梯折线')}
        {num('noteMinMm', '说明栏最小', '实际宽度会自动吃掉剩余纸宽（A3 上不用手改）')}
      </div>
      <div className="mt-3 rc-section-label">自定义幅面（两个都填才生效，0 = 用 A4/A3）</div>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {num('customPaperW', '纸宽 (mm)', '例如 210 或 297')}
        {num('customPaperH', '纸高 (mm)', '例如 297 或 420')}
      </div>
    </AppDialog>
  );
}
