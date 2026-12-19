/**
 * 导入页：当前钻孔的导入入口（按钮 / 拖拽 / 右键都汇聚到同一流程）与批次信息。
 */

import { useState } from 'react';
import { Button } from '../components/ui';
import { startImport } from '../components/ImportFlow';
import { AttachmentDialog } from '../components/AttachmentDialog';
import { useApp } from '../store/app';
import { saveFileAs } from '../lib/dialogs';
import { bundledTemplate, writeFileBytes } from '../lib/tauri';

export function ImportView() {
  const borehole = useApp((s) => s.boreholes.find((b) => b.id === s.boreholeId) ?? null);
  const batches = useApp((s) => s.batches);
  const segments = useApp((s) => s.segments);
  const runStatsCount = useApp((s) => s.runStatsCount);
  const setTab = useApp((s) => s.setTab);
  const toast = useApp((s) => s.toast);
  const [attachOpen, setAttachOpen] = useState(false);

  const latest = batches[0];

  async function downloadTemplate(): Promise<void> {
    const path = await saveFileAs('岩心回次统计导入模板.xlsx', ['xlsx']);
    if (path == null) return;
    const buf = await bundledTemplate();
    await writeFileBytes(path, new Uint8Array(buf));
    toast('success', `模板已保存到 ${path}`);
  }

  return (
    <div className="h-full overflow-auto p-6">
      <div className="mx-auto max-w-3xl flex flex-col gap-4">
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <div className="text-base font-semibold text-slate-800 mb-1">
            {borehole != null ? `导入钻孔 ${borehole.number} 的回次数据` : '导入现场记录'}
          </div>
          <p className="text-xs text-slate-500 leading-5 mb-4">
            使用 v14 模板填写（一行一回次）：第 1 行是钻孔参数区，B1
            填钻孔编号，孔口X/Y、孔口高程、水位埋深、方位角、倾角、测量孔深都选填（空着的不覆盖库里已有值）；「岩心记录」填
            回次号/进尺(m)，岩心段从 G
            列起一段一格、按由浅到深依次填、列数不限——每段只填长度（米，短于10厘米也直接填数字），压碎到无法逐块记录的破碎段填
            长度，破碎（如 1.8，破碎）；RQD 列自动计算（只统计≥10cm段）；D..F 列选填 岩质/结构类型/坚硬程度。第 3
            行灰字是填写提示，数据从第 4 行起。v13 老表照样能导，判级结果一致。 软件会校验闭合、重算 RQD
            与平均间距、按表 F.0.4 判完整性、归并完整性分段，并在下一步引导录入围岩分类参数。
            <b className="text-slate-600">
              不用先建钻孔：直接选 Excel，按表内 B1
              孔号自动匹配；项目里没有这个孔号时，勾选「按该孔号新建钻孔」就会建孔并导入。
            </b>
          </p>
          <div className="flex items-center gap-2">
            <Button variant="primary" className="h-9 px-4 text-sm" title="Ctrl+I" onClick={() => startImport()}>
              选择 Excel 文件导入…
            </Button>
            <Button
              className="h-9 px-3"
              onClick={() => void downloadTemplate()}
              title="保存随安装包发布的 v14 空白模板"
            >
              下载导入模板
            </Button>
            {borehole != null && (
              <Button
                className="h-9 px-3"
                onClick={() => setAttachOpen(true)}
                title="为当前钻孔附加岩心照片等文件（保存在本机数据库，可预览）"
              >
                附件…
              </Button>
            )}
            <span className="text-xs text-slate-400 ml-2">也可以把 .xlsx 直接拖进窗口</span>
          </div>
        </div>

        {borehole == null ? (
          <div className="rounded-lg border border-dashed border-line p-6 text-center text-xs text-slate-400 leading-6">
            还没有选中钻孔——也可以直接点上方「选择 Excel 文件导入…」或把 .xlsx 拖进窗口：
            表内有孔号（B1）就按孔号匹配/新建，孔号对不上时会让你确认。
          </div>
        ) : latest != null ? (
          <div className="rounded-lg border border-line bg-surface p-4 shadow-sm text-[0.8125rem]">
            <div className="font-medium text-slate-700 mb-2">当前数据</div>
            <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-slate-600">
              <span>最近导入：{latest.file_name}</span>
              <span>时间：{latest.imported_at.replace('T', ' ').slice(0, 19)}</span>
              <span>起始深度：{latest.start_depth.toFixed(2)} m</span>
              <span>回次数：{latest.run_count}</span>
              <span>记录段：{runStatsCount}</span>
              <span>完整性分段：{segments.length}</span>
            </div>
            <div className="flex gap-2 mt-3">
              <Button onClick={() => setTab('runs')}>查看回次明细</Button>
              <Button onClick={() => setTab('segments')}>分段与围岩分类</Button>
              <Button onClick={() => setTab('column')}>三维模型</Button>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-line p-6 text-center text-xs text-slate-400 leading-6">
            该钻孔还没有导入过数据。
            <br />
            没有模板？点上方「下载导入模板」，按现场记录填写后即可导入。
          </div>
        )}
      </div>
      {borehole != null && (
        <AttachmentDialog open={attachOpen} borehole={borehole} onClose={() => setAttachOpen(false)} />
      )}
    </div>
  );
}
