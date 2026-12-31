// 按需加载：项目/钻孔/剖面线/回次的读取与「进来才补数据」的加载编排，SQL 都在 db 层。

import type { StateCreator } from 'zustand';
import {
  countRunStats,
  listBatches,
  listBoreholes,
  listProjects,
  listRunStats,
  listSegments,
  type RunStatRow,
  listProfileBoundaries,
  listProfileLines,
} from '../db';
import type { AppState } from './types';

/** 同一钻孔的回次明细并发请求只跑一次（切页与刷新可能同时触发） */
export let runStatsInFlight: number | null = null;
export const loadsSlice: StateCreator<
  AppState,
  [],
  [],
  Pick<
    AppState,
    | 'refreshProjects'
    | 'refreshBoreholes'
    | 'refreshBoreholeData'
    | 'refreshProfileLines'
    | 'refreshProfileBoundaries'
    | 'ensureRunStats'
  >
> = (set, get, _store) => ({
  async refreshProjects() {
    const db = get().db;
    if (!db) return;
    const projects = await listProjects(db);
    set({ projects });
    const { projectId } = get();
    if (projectId != null && !projects.some((p) => p.id === projectId)) {
      await get().selectProject(projects[0]?.id ?? null);
    } else if (projectId == null && projects.length > 0) {
      await get().selectProject(projects[0].id);
    }
  },

  async refreshBoreholes() {
    const db = get().db;
    const { projectId } = get();
    if (!db || projectId == null) {
      set({ boreholes: [], boreholeId: null, batches: [], runStats: [], segments: [] });
      return;
    }
    const boreholes = await listBoreholes(db, projectId);
    set({ boreholes });
    const { boreholeId } = get();
    if (boreholeId != null && !boreholes.some((b) => b.id === boreholeId)) {
      await get().selectBorehole(boreholes[0]?.id ?? null);
    } else if (boreholeId == null) {
      await get().selectBorehole(boreholes[0]?.id ?? null);
    } else {
      await get().refreshBoreholeData();
    }
  },

  async refreshBoreholeData() {
    const db = get().db;
    const { boreholeId, runStatsLoaded, activeTab } = get();
    if (!db || boreholeId == null) {
      set({ batches: [], runStats: [], segments: [], runStatsLoaded: false, runStatsCount: 0, dataLoading: false });
      return;
    }
    // 需要回次明细的两种情形：这一页已经打开过，或者此刻就停在这一页上（切孔也要跟着换）
    const needRuns = runStatsLoaded || activeTab === 'runs';
    set({ dataLoading: true });
    const taskId = get().progressStart('读取钻孔数据', 4, false);
    const bump = (phase: string): void => get().progressStep(taskId, { phase, step: 1 });
    try {
      const [batches, segments, runStatsCount, runStats] = await Promise.all([
        listBatches(db, boreholeId).then((v) => {
          bump('读取导入批次');
          return v;
        }),
        listSegments(db, boreholeId).then((v) => {
          bump('读取完整性分段');
          return v;
        }),
        countRunStats(db, boreholeId).then((v) => {
          bump('统计记录段');
          return v;
        }),
        needRuns
          ? listRunStats(db, boreholeId).then((v) => {
              bump('读取回次明细');
              return v;
            })
          : Promise.resolve<RunStatRow[]>(get().runStats).then((v) => {
              bump('回次明细暂未需要');
              return v;
            }),
      ]);
      // 期间可能又切了孔：只有还是同一个孔才写回，避免把上一个孔的结果贴到新孔上
      if (get().boreholeId !== boreholeId) return;
      set({ batches, segments, runStatsCount, runStats, runStatsLoaded: needRuns || runStatsLoaded });
    } finally {
      set({ dataLoading: false });
      get().progressEnd(taskId);
    }
  },

  async refreshProfileLines() {
    const db = get().db;
    const { projectId } = get();
    if (!db || projectId == null) {
      set({ profileLines: [], profileLineId: null, profileBoundaries: [] });
      return;
    }
    const profileLines = await listProfileLines(db, projectId);
    // 选中的线如果已经不在了（别处删的），退到第一条：界面不该对着一条不存在的线画东西
    const { profileLineId } = get();
    const keep =
      profileLineId != null && profileLines.some((l) => l.id === profileLineId)
        ? profileLineId
        : (profileLines[0]?.id ?? null);
    set({ profileLines, profileLineId: keep });
    await get().refreshProfileBoundaries();
  },

  async refreshProfileBoundaries() {
    const db = get().db;
    const { profileLineId } = get();
    if (!db || profileLineId == null) {
      set({ profileBoundaries: [] });
      return;
    }
    set({ profileBoundaries: await listProfileBoundaries(db, profileLineId) });
  },

  async ensureRunStats() {
    const db = get().db;
    const { boreholeId, runStatsLoaded } = get();
    if (!db || boreholeId == null || runStatsLoaded) return;
    if (runStatsInFlight === boreholeId) return; // 同一孔的并发请求只跑一次
    runStatsInFlight = boreholeId;
    try {
      const taskId = get().progressStart('读取回次明细', 1, false);
      const runStats = await listRunStats(db, boreholeId);
      get().progressEnd(taskId);
      if (get().boreholeId !== boreholeId) return; // 期间切孔，结果作废
      set({ runStats, runStatsLoaded: true });
    } finally {
      if (runStatsInFlight === boreholeId) runStatsInFlight = null;
    }
  },
});
