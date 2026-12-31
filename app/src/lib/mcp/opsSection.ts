/**
 * 剖面线与地层界线（画布上的矢量数据）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import { type ProfilePoint } from '../../db/repos';
import { int, obj, str } from './support';
import type { ControlOp } from './types';

export const SECTION_OPS: ControlOp[] = [
  {
    name: 'section_lines_refresh',
    description: '重新读取当前项目的剖面线列表。说法：「剖面线列表刷新」',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshProfileLines();
      return { lines: useApp.getState().profileLines.map((l) => ({ id: l.id, name: l.name })) };
    },
  },

  {
    name: 'section_boundaries_refresh',
    description:
      '重新读取当前剖面线上的人工地层界线。说法：「把这条剖面的界线重新读一遍」。section_boundary_delete 之后也要用它回读确认',
    inputSchema: obj({}),
    requiredMode: 'read',
    run: async () => {
      await useApp.getState().refreshProfileBoundaries();
      return { profileBoundaries: (useApp.getState().profileBoundaries ?? []).length };
    },
  },

  {
    name: 'section_select',
    description: '把当前剖面切换为指定剖面线。说法：「看第二条剖面」',
    inputSchema: obj({ lineId: int('剖面线 id') }, ['lineId']),
    requiredMode: 'read',
    run: async ({ lineId }: { lineId: number }) => {
      await useApp.getState().selectProfileLine(lineId);
      return { profileLineId: useApp.getState().profileLineId };
    },
  },

  {
    name: 'section_save',
    description:
      '保存剖面线或地质界线（kind：line＝剖面线，boundary＝人工圈定界线；points 为折点序列，剖面线≥2 点）。说法：「把这条剖面线存下来，折点是这些坐标」',
    inputSchema: obj(
      {
        kind: { type: 'string', enum: ['line', 'boundary'] },
        id: int('省略＝新建'),
        name: str('剖面线名（kind=line 用）'),
        boundaryKind: {
          type: 'string',
          enum: ['polyline', 'polygon'],
          description: '界线形状（kind=boundary 用，与外层 kind 无关）：polyline 折线 / polygon 闭合多边形',
        },
        points: { type: 'array', items: { type: 'object' }, description: '折点序列 [{x,y}…]' },
        note: str('备注'),
      },
      ['kind', 'points'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      kind,
      id,
      name,
      boundaryKind,
      points,
      note,
    }: {
      kind: 'line' | 'boundary';
      id?: number;
      name?: string;
      boundaryKind: 'polyline' | 'polygon';
      points: readonly ProfilePoint[];
      note?: string;
    }) => {
      const s = useApp.getState();
      if (kind === 'line') {
        const savedId = await s.saveProfileLine(id ?? null, name ?? '', points, note ?? '');
        if (savedId == null) throw new Error('剖面线没存进去：折点少于 2 个或写库失败（返回里没拿到新 id 就是没落库）');
        await s.refreshProfileLines();
        return { kind, profileLineId: savedId };
      }
      const savedId = await s.saveProfileBoundary(id ?? null, boundaryKind, points, note ?? '');
      if (savedId == null) throw new Error('界线没存进去：形状类型只认 polyline/polygon，或折点不足、写库失败');
      await s.refreshProfileBoundaries();
      return { kind, profileBoundaryId: savedId };
    },
  },

  {
    name: 'section_line_delete',
    description:
      '删除一条剖面线（其上人工圈定的地层界线一起删；不动任何钻孔、分段与回次数据）。需 data 档 + 已成功备份；必须回传与库里一致的剖面线名 expectName。说法：「第二条剖面是画错的，删了」',
    inputSchema: obj({ lineId: int('剖面线 id'), expectName: str('与库里完全一致的剖面线名（防误删）') }, [
      'lineId',
      'expectName',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ lineId, expectName }: { lineId: number; expectName: string }) => {
      const s = useApp.getState();
      const l = s.profileLines.find((x) => x.id === Number(lineId));
      if (l == null) throw new Error(`找不到剖面线 id=${lineId}（可能已被删除），请先 section_lines_refresh 再试`);
      if (String(expectName) !== l.name) {
        throw new Error(`名称核对不一致，已中止：你要删「${expectName}」，但 id=${lineId} 在库里是「${l.name}」`);
      }
      // 免掉界面上的确认框（agent 面前没有对话框），但门槛一项没减：权限档、备份前置、审计、名称核对都在
      await s.removeProfileLine(l.id, true);
      await s.refreshProfileLines();
      return { deleted: 'section_line', id: l.id, name: l.name };
    },
  },

  {
    name: 'section_boundary_delete',
    description:
      '删除一条人工圈定的地层界线（只删这一条界线，不动剖面线与任何钻孔数据）。需 data 档 + 已成功备份；必须回传与库里一致的界线类型 expectKind 做核对。说法：「那条人工界线画歪了，删掉」',
    inputSchema: obj(
      { boundaryId: int('界线 id'), expectKind: { type: 'string', description: '与库里一致的界线类型（防误删）' } },
      ['boundaryId', 'expectKind'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ boundaryId, expectKind }: { boundaryId: number; expectKind: string }) => {
      const s = useApp.getState();
      const b = (s.profileBoundaries ?? []).find((x) => x.id === Number(boundaryId));
      if (b == null)
        throw new Error(`找不到地层界线 id=${boundaryId}（可能已被删除），请先 section_boundaries_refresh 再试`);
      if (String(expectKind) !== b.kind) {
        throw new Error(
          `类型核对不一致，已中止：你要删 kind=${expectKind}，但 id=${boundaryId} 在库里是 kind=${b.kind}`,
        );
      }
      await s.removeProfileBoundary(b.id);
      await s.refreshProfileBoundaries();
      return { deleted: 'section_boundary', id: b.id, kind: b.kind };
    },
  },
];
