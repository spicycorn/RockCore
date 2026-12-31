/**
 * 全局应用状态（zustand）：数据 + 动作。视图只做渲染与交互编排。
 */

import { prefsSlice } from './prefs';
import { toastSlice } from './toast';
import { progressSlice } from './progress';
import { loadsSlice } from './loads';
import { backupSlice } from './backup';
import { create } from 'zustand';
import { getSetting, setSetting } from '../db';
import { askConfirmAsync } from '../components/ui';
import { backupSettings, remindText, shouldRemindBackup, sizeWarnText } from '../lib/backup';
import { dbSizes, isTauri } from '../lib/tauri';
import {
  createBorehole,
  createProject,
  deleteBorehole,
  deleteProject,
  countRegradeTargets,
  mergeSegments,
  previewSplit,
  regradeAutoIntegrity,
  saveImport,
  saveSegmentClassifications,
  splitSegment,
  updateBorehole,
  updateBoreholeParams,
  updateProject,
  templateParamsToPatch,
  createProfileBoundary,
  createProfileLine,
  deleteProfileBoundary,
  deleteProfileLine,
  updateProfileBoundary,
  updateProfileLine,
} from '../db';
import { commitBatchItems } from '../db/batchImport';
import { loadConfig, openDatabase } from '../db/database';
import { defaultConfig } from '../engine/config';
import { applyDepthAnchor, previewWorkbook, rebuildSegments } from '../engine/excelImport';
import { DEFAULT_FONT_SCALE, FONT_SCALE_KEY, parseFontScale } from '../lib/theme';
import { MANUAL_SEEN_KEY, MANUAL_SEEN_MARK } from '../manual/manual';
import { applyFontScale, readSidebarCollapsed } from './prefs';
import type { AppState } from './types';
export const useApp = create<AppState>((set, get, store) => {
  // 写动作成功后统一走这里：dbStatus 是库级汇总（孔/回次/段/附件计数），
  // 每个写动作成功都要刷：否则界面状态栏与 MCP ui_state 会滞后于库
  const afterWrite = async (): Promise<void> => {
    await get().refreshDbStatus();
  };
  return {
    ...prefsSlice(set, get, store),
    ...toastSlice(set, get, store),
    ...progressSlice(set, get, store),
    ...loadsSlice(set, get, store),
    ...backupSlice(set, get, store),
    db: null,

    config: defaultConfig(),

    ready: false,

    initError: null,

    fontScale: DEFAULT_FONT_SCALE,

    sidebarCollapsed: readSidebarCollapsed(),

    dbStatus: null,

    busy: null,

    projects: [],

    projectId: null,

    boreholes: [],

    boreholeId: null,

    profileLines: [],

    profileLineId: null,

    profileBoundaries: [],

    batches: [],

    runStats: [],

    segments: [],

    runStatsLoaded: false,

    runStatsCount: 0,

    dataLoading: false,

    activeTab: 'runs',

    toasts: [],

    tasks: [],

    async init() {
      try {
        const db = await openDatabase();
        const config = await loadConfig(db);
        // 字号档位要在首屏之前就生效，否则先看到标准档再跳一下
        const fontScale = parseFontScale(await getSetting(db, FONT_SCALE_KEY));
        applyFontScale(fontScale);
        set({ db, config, ready: true, fontScale });
        await get().refreshProjects();
        // 备份提醒只在启动时算一次：够醒目（状态栏常驻 + 一次提示），又不会每切一个孔就唠叨
        await get().refreshDbStatus();
        const s = get().dbStatus;
        if (s?.overdue === true && s.hint != null) get().toast('warn', s.hint);
        // 说明书每个版本自动打开一次：升级后新内容也能被看到；此后从视图菜单/设置页进
        if ((await getSetting(db, MANUAL_SEEN_KEY)) !== MANUAL_SEEN_MARK) {
          await setSetting(db, MANUAL_SEEN_KEY, MANUAL_SEEN_MARK);
          set({ activeTab: 'manual' });
        }
      } catch (ex) {
        set({ initError: ex instanceof Error ? ex.message : String(ex) });
      }
    },

    async refreshDbStatus() {
      const db = get().db;
      if (db == null) return;
      const { days, sizeWarnMb, lastBackupAt } = await backupSettings(db);
      let sizes = { dbPath: '', mainBytes: 0, walBytes: 0, shmBytes: 0, totalBytes: 0, pendingRestore: false };
      if (isTauri()) {
        try {
          sizes = await dbSizes();
        } catch (ex) {
          // 体积读不到不影响使用，但要留话，不能让界面显示 0 B 当作事实
          console.warn('读取库文件体积失败', ex);
        }
      }
      const agg = await db.select<{ attBytes: number; attCount: number; holes: number; runs: number; segs: number }>(
        `SELECT
         (SELECT COALESCE(sum(size_bytes), 0) FROM attachments) AS attBytes,
         (SELECT count(*) FROM attachments) AS attCount,
         (SELECT count(*) FROM boreholes) AS holes,
         (SELECT count(*) FROM run_stats) AS runs,
         (SELECT count(*) FROM segments) AS segs`,
      );
      const row = agg[0] ?? { attBytes: 0, attCount: 0, holes: 0, runs: 0, segs: 0 };
      const overdue = shouldRemindBackup(lastBackupAt, days, Date.now());
      set({
        dbStatus: {
          ...sizes,
          attachmentBytes: row.attBytes,
          attachmentCount: row.attCount,
          holes: row.holes,
          runs: row.runs,
          segments: row.segs,
          lastBackupAt,
          remindDays: days,
          sizeWarnMb,
          overdue,
          hint: overdue ? remindText(lastBackupAt, days, Date.now()) : sizeWarnText(sizes.totalBytes, sizeWarnMb),
        },
      });
    },

    setBusy(text) {
      set({ busy: text });
    },

    setTab(tab) {
      set({ activeTab: tab });
      // 按需：第一次切进回次明细页才取那一页要的千行数据
      if (tab === 'runs') void get().ensureRunStats();
    },

    async selectProject(id) {
      // 切项目：剖面线是项目级的，旧的线留在内存里会让平面图画出别的工程的线
      set({ projectId: id, profileLines: [], profileLineId: null, profileBoundaries: [] });
      await get().refreshBoreholes();
    },

    async saveProject(id, input) {
      const db = get().db;
      if (!db) return null;
      let newId = id;
      if (id == null) newId = await createProject(db, input);
      else await updateProject(db, id, input);
      await get().refreshProjects();
      if (id == null && newId != null) await get().selectProject(newId);
      await afterWrite();
      return newId;
    },

    async removeProject(id) {
      const db = get().db;
      if (!db) return;
      await deleteProject(db, id);
      await get().refreshProjects();
      await afterWrite();
    },

    async selectProfileLine(id) {
      set({ profileLineId: id });
      await get().refreshProfileBoundaries();
    },

    async saveProfileLine(id, name, points, note) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) {
        get().toast('error', '先选择一个项目，再保存剖面线。');
        return null;
      }
      if (points.length < 2) {
        get().toast('error', '剖面线至少要两个点：在平面图上点出转折点，再点一次结束。');
        return null;
      }
      try {
        let lineId = id;
        if (id == null) lineId = await createProfileLine(db, projectId, name, points, note ?? '');
        else await updateProfileLine(db, id, { name, points, note });
        await get().refreshProfileLines();
        await get().selectProfileLine(lineId);
        get().toast('success', id == null ? '剖面线已保存。' : '剖面线已更新。');
        await afterWrite();
        return lineId;
      } catch (ex) {
        get().toast('error', `保存剖面线失败：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      }
    },

    async removeProfileLine(id, skipConfirm = false) {
      const db = get().db;
      if (!db) return;
      // 确认框只对"人正在界面上点"这条路径生效；MCP 侧由权限档 + 备份前置 + 审计 + 名称核对兜底，
      // 不会因为免弹窗就降低门槛（见 lib/mcp/opsData.ts 的 section_line_delete）
      const ok =
        skipConfirm ||
        (await askConfirmAsync({
          title: '删除这条剖面线？',
          detail:
            '这条线上人工圈定的地层界线会一起删掉。剖面线本身只是画出来的辅助线，删除它不动任何钻孔、分段与回次数据。',
          confirmText: '删除剖面线',
          danger: true,
        }));
      if (!ok) return;
      await deleteProfileLine(db, id);
      await get().refreshProfileLines();
      await afterWrite();
    },

    async saveProfileBoundary(id, kind, points, note) {
      const db = get().db;
      const { profileLineId } = get();
      if (!db || profileLineId == null) {
        get().toast('error', '先选一条剖面线，再画地层界线。');
        return null;
      }
      const min = kind === 'polygon' ? 3 : 2;
      if (points.length < min) {
        get().toast('error', kind === 'polygon' ? '圈一块范围至少要三个点。' : '一条界线至少要两个点。');
        return null;
      }
      try {
        let boundaryId = id;
        if (id == null) boundaryId = await createProfileBoundary(db, profileLineId, kind, points, note ?? '');
        else await updateProfileBoundary(db, id, { kind, points, note });
        await get().refreshProfileBoundaries();
        get().toast('success', id == null ? '界线已保存（人工圈定：软件不做地层推断）。' : '界线已更新。');
        await afterWrite();
        return boundaryId;
      } catch (ex) {
        get().toast('error', `保存界线失败：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      }
    },

    async removeProfileBoundary(id) {
      const db = get().db;
      if (!db) return;
      await deleteProfileBoundary(db, id);
      await get().refreshProfileBoundaries();
      await afterWrite();
    },

    async selectBorehole(id) {
      // 切孔：只换 id，旧数据先留着显示，等新数据到位再整体替换（不闪白）
      set({ boreholeId: id, runStatsLoaded: false });
      await get().refreshBoreholeData();
    },

    async saveBorehole(id, input) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) return null;
      let newId = id;
      if (id == null) newId = await createBorehole(db, projectId, input);
      else await updateBorehole(db, id, input);
      await get().refreshBoreholes();
      if (id == null && newId != null) await get().selectBorehole(newId);
      await afterWrite();
      return newId;
    },

    async applyTemplateParams(boreholeId, params) {
      const db = get().db;
      if (!db) return 0;
      const written = await updateBoreholeParams(db, boreholeId, templateParamsToPatch(params));
      if (written > 0) {
        await get().refreshBoreholes();
        await afterWrite();
      }
      return written;
    },

    async createBoreholeFromTemplate(number, params) {
      const db = get().db;
      const { projectId } = get();
      if (!db || projectId == null) return null;
      const patch = templateParamsToPatch(params);
      const id = await createBorehole(db, projectId, {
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
      await get().refreshBoreholes();
      await get().selectBorehole(id);
      await afterWrite();
      return id;
    },

    async removeBorehole(id) {
      const db = get().db;
      if (!db) return;
      await deleteBorehole(db, id);
      await get().refreshBoreholes();
      await afterWrite();
    },

    async previewFile(path, startDepth) {
      const { db, config } = get();
      if (!db) throw new Error('数据库未就绪');
      const taskId = get().progressStart('解析台账', 3, false);
      try {
        get().progressStep(taskId, { phase: '读取文件' });
        const { readFileBytes } = await import('../lib/tauri');
        const buffer = await readFileBytes(path);
        get().progressStep(taskId, { phase: '逐行解析与校验', step: 1 });
        const preview = await previewWorkbook(buffer, config);
        get().progressStep(taskId, { phase: '重算分段与判级', step: 1 });
        if (!preview.error && startDepth !== 0) {
          applyDepthAnchor(preview, startDepth);
          rebuildSegments(
            preview,
            preview.rows.filter((r) => r.status !== 'blocked'),
            config,
          );
        }
        return preview;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async commitImport(preview, fileName, startDepth, targetBoreholeId?) {
      const db = get().db;
      const { boreholeId, config } = get();
      // 批量导入按表内孔号写各自的孔；省略时才是当前选中孔（单孔流程）
      const target = targetBoreholeId ?? boreholeId;
      if (!db || target == null) {
        get().toast('error', '请先在左侧选择一个钻孔再导入');
        return false;
      }
      const taskId = get().progressStart(`提交导入 ${fileName}`, 3, false);
      try {
        get().progressStep(taskId, { phase: '重算分段与判级' });
        applyDepthAnchor(preview, startDepth);
        rebuildSegments(
          preview,
          preview.rows.filter((r) => r.status !== 'blocked'),
          config,
        );
        const runCount = new Set(
          preview.rows.filter((r) => r.status !== 'blocked' && r.runNo != null).map((r) => r.runNo),
        ).size;
        get().progressStep(taskId, { phase: '写入数据库（单事务原子替换）', step: 1 });
        await saveImport(db, target, { fileName, startDepth, runCount }, preview.rows, preview.segments);
        get().progressStep(taskId, { phase: '刷新界面数据', step: 1 });
        if (target === boreholeId) await get().refreshBoreholeData(); // 只刷当前正在看的孔，批量时不白拉
        await get().refreshBoreholes(); // 孔深已按 Σ回次进尺 自动回写，侧栏立即反映
        get().toast('success', `导入完成：${preview.segments.length} 个完整性分段`);
        await afterWrite();
        return true;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async commitBatch(items, onProgress) {
      const db = get().db;
      const { projectId, config } = get();
      if (!db || projectId == null) {
        get().toast('error', '请先在左侧选择一个项目再批量导入');
        return [];
      }
      const taskId = get().progressStart(`批量导入（${items.length} 个文件）`, items.length, true);
      try {
        // 逐孔之间检查取消：每孔都是一个独立事务，所以取消不会留下"半截孔"
        const results = await commitBatchItems(
          db,
          projectId,
          config,
          items,
          (done, total, current) => {
            onProgress?.(done, total, current);
            get().progressStep(taskId, { phase: `正在提交：${current}`, done });
          },
          () => !get().taskCancelled(taskId),
        );
        await get().refreshBoreholes(); // 新建的孔与回写的孔深立刻出现在侧栏
        if (results.some((r) => r.ok && r.boreholeId === get().boreholeId)) await get().refreshBoreholeData();
        const okCount = results.filter((r) => r.ok).length;
        const badCount = results.length - okCount;
        const cancelled = get().taskCancelled(taskId);
        get().toast(
          badCount === 0 && !cancelled ? 'success' : 'warn',
          cancelled
            ? `批量导入已取消：已成功提交 ${okCount} 个孔，其余未写入（再点一次可继续补剩下的）`
            : `批量导入：成功 ${okCount} 个孔${badCount > 0 ? `、失败 ${badCount} 个孔（列表里看原因）` : ''}`,
        );
        await afterWrite();
        return results;
      } finally {
        get().progressEnd(taskId);
      }
    },

    async saveSegmentEdits(writes) {
      const db = get().db;
      if (!db) return;
      const taskId = get().progressStart(`保存分段与围岩分类（${writes.length} 段）`, 2, false);
      try {
        await saveSegmentClassifications(db, writes);
        get().progressStep(taskId, { phase: '刷新界面数据', step: 1 });
        await get().refreshBoreholeData();
        await afterWrite();
      } finally {
        get().progressEnd(taskId);
      }
    },

    async previewSegmentSplit(id, depth) {
      const db = get().db;
      if (db == null) return { error: '数据库还没就绪', first: null, second: null, prorated: [] };
      try {
        return await previewSplit(db, id, depth);
      } catch (ex) {
        return { error: ex instanceof Error ? ex.message : String(ex), first: null, second: null, prorated: [] };
      }
    },

    async splitSegmentAt(id, depth) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return false;
      const taskId = progressStart('拆分段（只动分段边界，原始回次不改）', 3, false);
      try {
        progressStep(taskId, { phase: '第 1 步：从原始回次还原两段的厚 / n / S / RQD…' });
        const r = await splitSegment(db, id, depth);
        progressStep(taskId, { phase: '第 2 步：按当前判定表重算本孔分段判级与围岩类别…' });
        const re = await regradeAutoIntegrity(db, [r.first.borehole_id], get().config);
        progressStep(taskId, { phase: '第 3 步：刷新界面…' });
        await get().refreshBoreholeData();
        const pr =
          r.prorated.length > 0 ? `；回次 ${r.prorated.join('、')} 跨拆分点，按比例摊到两段（已记入该段溯源）` : '';
        toast(
          'success',
          `已拆成两段${pr}。本孔 ${re.updated} 段的完整性与围岩类别已按当前判定表重算（${re.keptOverride} 段有人工覆盖，未动）。`,
        );
        await afterWrite();
        return true;
      } catch (ex) {
        // 全部写语句在同一事务里：失败就是什么都没改，这里必须敢这么说
        toast('error', `拆段没完成：${ex instanceof Error ? ex.message : String(ex)}（库未改动）`);
        return false;
      } finally {
        progressEnd(taskId);
      }
    },

    async mergeSegmentsAt(ids) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return false;
      const taskId = progressStart('合并分段（只动分段边界，原始回次不改）', 3, false);
      try {
        progressStep(taskId, { phase: '第 1 步：校验相邻关系并加权合并厚 / n / RQD…' });
        const merged = await mergeSegments(db, ids);
        progressStep(taskId, { phase: '第 2 步：按当前判定表重算本孔分段判级与围岩类别…' });
        const re = await regradeAutoIntegrity(db, [merged.borehole_id], get().config);
        progressStep(taskId, { phase: '第 3 步：刷新界面…' });
        await get().refreshBoreholeData();
        toast(
          'success',
          `已合并为 ${merged.depth_start}–${merged.depth_end} m 一段。本孔 ${re.updated} 段已重算（${re.keptOverride} 段有人工覆盖，未动）。`,
        );
        await afterWrite();
        return true;
      } catch (ex) {
        toast('error', `合并没完成：${ex instanceof Error ? ex.message : String(ex)}（库未改动）`);
        return false;
      } finally {
        progressEnd(taskId);
      }
    },

    async regradeSegments(scope) {
      const { db, toast, progressStart, progressStep, progressEnd } = get();
      if (db == null) return null;
      const { boreholeId, boreholes } = get();
      const ids = scope === 'hole' ? (boreholeId == null ? [] : [boreholeId]) : boreholes.map((b) => b.id);
      if (ids.length === 0) {
        toast('info', scope === 'hole' ? '当前没有选中钻孔。' : '这个项目还没有钻孔。');
        return null;
      }
      const taskId = progressStart(`重算分段判级（${ids.length} 个孔）`, ids.length, false);
      try {
        const re = await regradeAutoIntegrity(db, ids, get().config, (done, total, label) => {
          progressStep(taskId, { phase: `正在重算第 ${done}/${total} 个孔：${label}`, step: 1 });
        });
        await get().refreshBoreholeData();
        toast(
          'success',
          `已重算 ${re.updated} 段：完整性变化 ${re.levelChanged} 段、围岩类别变化 ${re.classChanged} 段；${re.keptOverride} 段有人工覆盖未参与。`,
        );
        await afterWrite();
        return re;
      } catch (ex) {
        toast('error', `重算没完成：${ex instanceof Error ? ex.message : String(ex)}`);
        return null;
      } finally {
        progressEnd(taskId);
      }
    },

    async regradeImpact() {
      const db = get().db;
      if (db == null) return null;
      const { boreholeId, boreholes } = get();
      const hole =
        boreholeId == null ? { total: 0, auto: 0, override: 0 } : await countRegradeTargets(db, [boreholeId]);
      const project = await countRegradeTargets(
        db,
        boreholes.map((b) => b.id),
      );
      return { hole, project };
    },
  };
});
export type { TabKey, Toast, DbStatus, RegradeTargets, RegradeImpact } from './types';
