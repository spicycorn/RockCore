/**
 * 批量导入的逐孔提交（计划 3·S3）。
 *
 * 单独成模块是为了能脱离界面与 Tauri 单测：假 Sql 注入进来就能验证
 * ① 孔与孔不串数据（每个预览只写自己的孔）、② 某一孔入库失败不中断其余孔、
 * ③ 陌生孔号只在建孔勾选后才建孔。store 里的 commitBatch 只是它的薄封装（负责刷新与提示）。
 *
 * 落库口径与单孔导入完全一致：同一份 applyDepthAnchor + rebuildSegments + saveImport
 * （单孔一事务），本模块不产生任何计算口径。
 */

import type { Sql } from './index';
import { createBorehole, saveImport, templateParamsToPatch, updateBoreholeParams } from './index';
import { applyDepthAnchor, rebuildSegments, type ImportPreview } from '../engine/excelImport';
import type { RockSpecificationConfig } from '../engine/config';

export interface BatchCommitItem {
  fileName: string;
  /** 该文件自己的预览结果：绝不与别的文件共用同一份对象，否则孔与孔会串数据 */
  preview: ImportPreview;
  /** 已对上的目标孔；null 表示需要按 createNumber 建孔 */
  boreholeId: number | null;
  /** 陌生孔号：只有用户勾选"按该孔号新建钻孔"后才会带上 */
  createNumber: string | null;
  /** 是否把参数写入目标孔（新建孔一律写） */
  writeParams: boolean;
}

export interface BatchCommitResult {
  fileName: string;
  ok: boolean;
  /** 成功写「已写入 N 段」，失败写原因（原样进汇总，方便逐孔处理） */
  message: string;
  boreholeId: number | null;
  /** 本次是否为该文件新建了钻孔 */
  created: boolean;
}

/**
 * 逐孔提交一批预览。
 * 失败隔离：每个孔独立 try/catch，某一孔抛错只记它自己失败，后面的孔照旧提交；
 * 单孔内部仍是 saveImport 的单事务，不会出现"半个孔"。
 */
export async function commitBatchItems(
  db: Sql,
  projectId: number,
  config: RockSpecificationConfig,
  items: BatchCommitItem[],
  onProgress?: (done: number, total: number, current: string) => void,
  /** 取消门控（计划 11·S6）：返回 false 就在"下一个孔开始之前"停下 */
  shouldContinue?: () => boolean,
): Promise<BatchCommitResult[]> {
  const results: BatchCommitResult[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    // 取消只在孔与孔之间生效：每孔都是独立事务，所以不会出现"半截孔"入库
    if (shouldContinue != null && !shouldContinue()) {
      for (const rest of items.slice(i)) {
        results.push({
          fileName: rest.fileName,
          ok: false,
          message: '已取消，未写入',
          boreholeId: null,
          created: false,
        });
      }
      onProgress?.(i, items.length, '已取消');
      return results;
    }
    onProgress?.(i, items.length, it.fileName);
    try {
      let target = it.boreholeId;
      let created = false;
      if (target == null) {
        const number = it.createNumber?.trim() ?? '';
        if (number === '') {
          throw new Error('表内孔号在项目内不存在，且未勾选「按该孔号新建钻孔」');
        }
        // 参数只认预览里读到的那一份（preview.holeParams），避免调用方漏传造成两套来源
        const patch = templateParamsToPatch(it.preview.holeParams ?? {});
        target = await createBorehole(db, projectId, {
          number,
          orifice_elevation: patch.orifice_elevation ?? null,
          total_depth: null,
          measured_depth: patch.measured_depth ?? null,
          groundwater_depth: patch.groundwater_depth ?? null,
          azimuth: patch.azimuth ?? null,
          inclination_angle: patch.inclination_angle ?? null,
          orifice_x: patch.orifice_x ?? null,
          orifice_y: patch.orifice_y ?? null,
          orifice_z: null,
        });
        created = true;
      } else if (it.writeParams) {
        const patch = templateParamsToPatch(it.preview.holeParams ?? {});
        // 空值不进 UPDATE（由 updateBoreholeParams 保证），模板留空不会清空库里已有坐标
        await updateBoreholeParams(db, target, patch);
      }

      // 批量按 0m 起点整孔替换；起始深度补录只走单孔流程
      applyDepthAnchor(it.preview, 0);
      rebuildSegments(
        it.preview,
        it.preview.rows.filter((r) => r.status !== 'blocked'),
        config,
      );
      const runCount = new Set(
        it.preview.rows.filter((r) => r.status !== 'blocked' && r.runNo != null).map((r) => r.runNo),
      ).size;
      await saveImport(
        db,
        target,
        { fileName: it.fileName, startDepth: 0, runCount },
        it.preview.rows,
        it.preview.segments,
        config,
      );

      results.push({
        fileName: it.fileName,
        ok: true,
        message: `已写入 ${it.preview.segments.length} 个分段、${runCount} 个回次${created ? '（新建孔）' : ''}`,
        boreholeId: target,
        created,
      });
    } catch (ex) {
      // 失败隔离：记下原因继续下一个孔，绝不中断整批
      results.push({
        fileName: it.fileName,
        ok: false,
        message: ex instanceof Error ? ex.message : String(ex),
        boreholeId: null,
        created: false,
      });
    }
  }
  onProgress?.(items.length, items.length, '');
  return results;
}
