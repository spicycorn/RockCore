/**
 * 项目与钻孔实体、数据库备份（写库的入口都在这里）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import { type TemplateHoleParams } from '../../engine/excelImport';
import { isTauri, listFilesInDir, stageRestore, verifyBackup } from '../tauri';
import { backupStamp, healthBlocker, healthSummary } from '../backup';
import { normalizeBoreholeInput, normalizeProjectInput } from './input';
import { currentDbPath, int, num, obj, str } from './support';
import type { ControlOp } from './types';

/** MCP 侧备份目录口径：与 Rust `backup_now` 的默认落点一致（库文件同级的 mcp-backups/） */
export async function mcpBackupDir(): Promise<string> {
  const p = await currentDbPath();
  if (p === '') throw new Error('数据库路径未知，无法定位备份目录');
  const dir = p.replace(/[\\/][^\\/]+$/, '');
  return `${dir}/mcp-backups`;
}

export const DATA_OPS: ControlOp[] = [
  {
    name: 'project_refresh',
    description: '重新读取项目列表。说法：「项目列表刷新一下」',
    inputSchema: obj({}),
    run: async () => {
      await useApp.getState().refreshProjects();
      return { projects: useApp.getState().projects.map((p) => ({ id: p.id, name: p.name })) };
    },
  },

  {
    name: 'project_select',
    description:
      '切换当前项目（后续页面都以它为目标）。id 必须是库里真实存在的：查不到就返回 E_NOT_FOUND，界面当前选择一字不动。' +
      '说法：「切项目到 K12+300」',
    inputSchema: obj({ projectId: int('项目 id') }, ['projectId']),
    run: async ({ projectId }: { projectId: number }) => {
      const s = useApp.getState();
      const found = s.projects.find((p) => p.id === Number(projectId));
      // 先查再选（报告 I-02）：不查就会把界面停在一个不存在的 id 上，之后每个页面都显示空数据，
      // 而且调用方看到的还是"成功"——错到下一句才被发现。
      if (found == null) {
        throw new Error(
          `E_NOT_FOUND｜没有 id=${projectId} 这个项目，界面选择没有改动。` +
            `当前库里共 ${s.projects.length} 个项目（要最新清单用 project_refresh）`,
        );
      }
      await s.selectProject(found.id);
      return { projectId: found.id, name: found.name };
    },
  },

  {
    name: 'project_save',
    description:
      '新建或修改项目。projectId 省略＝新建。说法：「新建一个叫某某工点的项目」。未知字段会报错，不会静默忽略',
    inputSchema: obj(
      {
        projectId: int('省略＝新建'),
        input: {
          type: 'object',
          properties: {
            name: str('项目名称（必填，非空）'),
            project_number: str('项目编号（选填，默认空串）'),
            phase: str('设计阶段（选填，默认空串）'),
            survey_unit: str('勘测单位（选填，默认空串）'),
            compiler: str('编制人（选填，默认空串）'),
            reviewer: str('审核人（选填，默认空串）'),
            cave_axis_azimuth: num('洞轴线方位角 °（选填，0-360，缺省 null）'),
          },
          required: ['name'],
          additionalProperties: false,
        },
      },
      ['input'],
    ),
    requiresBackup: true,
    run: async ({ projectId, input }: { projectId?: number; input: unknown }) => {
      const id = await useApp.getState().saveProject(projectId ?? null, normalizeProjectInput(input));
      await useApp.getState().refreshProjects();
      return { projectId: id };
    },
  },

  {
    name: 'borehole_refresh',
    description: '重新读取当前项目的钻孔列表。说法：「钻孔列表刷新」',
    inputSchema: obj({}),
    run: async () => {
      await useApp.getState().refreshBoreholes();
      return { boreholes: useApp.getState().boreholes.map((b) => ({ id: b.id, number: b.number })) };
    },
  },

  {
    name: 'borehole_select',
    description:
      '把当前工作钻孔切到指定孔。id 必须是**当前项目**里真实存在的：查不到就返回 E_NOT_FOUND，界面当前选择一字不动。' +
      '说法：「切到 ZK5」',
    inputSchema: obj({ boreholeId: int('钻孔 id') }, ['boreholeId']),
    run: async ({ boreholeId }: { boreholeId: number }) => {
      const s = useApp.getState();
      const found = s.boreholes.find((b) => b.id === Number(boreholeId));
      if (found == null) {
        const proj = s.projects.find((p) => p.id === s.projectId) ?? null;
        throw new Error(
          `E_NOT_FOUND｜${proj == null ? '还没选项目' : `项目「${proj.name}」`}里没有 id=${boreholeId} 的钻孔，` +
            `界面选择没有改动（当前共 ${s.boreholes.length} 个孔；换项目要先 project_select，要最新清单用 borehole_refresh）`,
        );
      }
      await s.selectBorehole(found.id);
      return { boreholeId: found.id, number: found.number };
    },
  },

  {
    name: 'borehole_save',
    description:
      '新建或修改钻孔。boreholeId 省略＝新建。说法：「新建孔号 ZK12，孔口高程 358.6」。' +
      '角度口径：inclination_angle＝倾角（与水平方向夹角，库与计算用它）；zenith_angle＝顶角（与垂直方向夹角，钻井报表常用），传顶角自动换算 90°−顶角；两者只许传一个。未知字段会报错，不会静默忽略',
    inputSchema: obj(
      {
        boreholeId: int('省略＝新建'),
        input: {
          type: 'object',
          properties: {
            number: str('孔号（必填）'),
            inclination_angle: num('倾角 °（与水平方向夹角；与 zenith_angle 二选一）'),
            zenith_angle: num('顶角 °（与垂直方向夹角＝90−倾角；与 inclination_angle 二选一）'),
            orifice_elevation: num('孔口高程 m'),
            total_depth: num('设计孔深 m'),
            measured_depth: num('测量孔深 m'),
            groundwater_depth: num('地下水埋深 m'),
            azimuth: num('方位角 °'),
            orifice_x: num('孔口 X 坐标'),
            orifice_y: num('孔口 Y 坐标'),
            orifice_z: num('孔口 Z 坐标'),
          },
          required: ['number'],
          additionalProperties: false,
        },
      },
      ['input'],
    ),
    requiresBackup: true,
    run: async ({ boreholeId, input }: { boreholeId?: number; input: unknown }) => {
      const id = await useApp.getState().saveBorehole(boreholeId ?? null, normalizeBoreholeInput(input));
      await useApp.getState().refreshBoreholes();
      return { boreholeId: id };
    },
  },

  {
    name: 'borehole_create_from_template',
    description:
      '按导入模板里的孔号与孔参数新建钻孔（陌生孔号在导入流程里就是这么建的）。说法：「照表里的孔号先把孔建出来」',
    inputSchema: obj({ number: str('孔号'), params: { type: 'object', description: '模板孔参数（与界面同一结构）' } }, [
      'number',
      'params',
    ]),
    requiresBackup: true,
    run: async ({ number, params }: { number: string; params: TemplateHoleParams }) => ({
      boreholeId: await useApp.getState().createBoreholeFromTemplate(number, params),
    }),
  },

  {
    name: 'borehole_apply_template_params',
    description:
      '把模板里的孔参数写入已有钻孔；模板空着的项不覆盖库里已有值（与界面「随表写入孔参数」同一条规则）。说法：「按表把这个孔的参数补上」',
    inputSchema: obj({ boreholeId: int('钻孔 id'), params: { type: 'object' } }, ['boreholeId', 'params']),
    requiresBackup: true,
    run: async ({ boreholeId, params }: { boreholeId: number; params: TemplateHoleParams }) => ({
      written: await useApp.getState().applyTemplateParams(boreholeId, params),
    }),
  },

  {
    name: 'backup_list',
    description:
      '列出自动备份文件（默认看 MCP 备份目录：<库文件同级>/mcp-backups，与 backup_now 的默认落点一致）。返回文件名与大小，供恢复前挑对文件。说法：「看看现在有哪些备份」',
    inputSchema: obj({
      dir: str('备份目录绝对路径；省略＝mcp-backups'),
      maxFiles: num('最多列多少个文件，默认 200'),
    }),
    run: async ({ dir, maxFiles }: { dir?: string; maxFiles?: number }) => {
      if (!isTauri()) throw new Error('列出备份要桌面版：浏览器开发模式访问不了本机文件');
      const d = dir == null ? await mcpBackupDir() : String(dir);
      const n = Math.max(1, Math.min(2000, Math.round(Number(maxFiles) || 200)));
      let listing: Awaited<ReturnType<typeof listFilesInDir>>;
      try {
        listing = await listFilesInDir(d, 0, n);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 默认目录在首次备份前本就不存在：列空不算错。
        // 显式传的目录、以及「不可读」类错误照抛——静默吞权限错误更误导
        if (dir == null && msg.includes('目录不存在')) {
          return { dir: d, count: 0, files: [], note: '尚无备份：backup_now 成功后这里才会有文件' };
        }
        throw e;
      }
      const files = (listing as unknown as { files?: unknown[] }).files;
      return { dir: d, count: Array.isArray(files) ? files.length : null, listing };
    },
  },

  {
    name: 'backup_restore',
    description:
      '把一个备份文件排队为**下次启动时生效**的恢复（与界面「从备份恢复」同一条路径：先只读校验、不合格直接拒绝，再自动给当前库留底）。**不会立即覆盖当前数据**，返回里会说明需重启。说法：「用最早那个备份恢复，下次启动生效」',
    inputSchema: obj({ srcPath: str('备份文件绝对路径（必须是 .db 且能通过完整性校验）') }, ['srcPath']),
    requiresBackup: true,
    run: async ({ srcPath }: { srcPath: string }) => {
      if (!isTauri()) throw new Error('恢复要桌面版：浏览器开发模式访问不了本机文件');
      const src = String(srcPath);
      if (!src.toLowerCase().endsWith('.db')) throw new Error('srcPath 必须是 .db 备份文件');
      // 与界面同款的硬校验：先只读校验 + 健康门槛，不合格绝不排队（不留后患）
      const info = await verifyBackup(src);
      const blocker = healthBlocker(info);
      if (blocker != null) throw new Error(`不能用于恢复：${blocker}`);
      const plan = await stageRestore(src, backupStamp(Date.now()));
      return {
        staged: true,
        restartRequired: true,
        srcPath: src,
        safetyPath: plan.safetyPath,
        health: healthSummary(info),
        提示: '恢复还没生效：必须重启 RockCore 才会在启动最开始换身；换身前还会再自检一次，不合格自动回滚',
      };
    },
  },

  {
    name: 'project_delete',
    description:
      '删除整个项目（其钻孔、回次、分段、附件引用随之失效）。高危动作：必须回传与库里一致的项目名 expectName 做二次核对，防止 id 记错删错；需 data 档且本轮已有成功备份。说法：「把那个测试工点删掉」',
    inputSchema: obj({ projectId: int('项目 id'), expectName: str('与库里完全一致的项目名（防误删）') }, [
      'projectId',
      'expectName',
    ]),
    requiresBackup: true,
    run: async ({ projectId, expectName }: { projectId: number; expectName: string }) => {
      const s = useApp.getState();
      const p = s.projects.find((x) => x.id === Number(projectId));
      if (p == null) throw new Error(`找不到项目 id=${projectId}（可能已被删除），请先 project_refresh 再试`);
      if (String(expectName) !== p.name) {
        throw new Error(`名称核对不一致，已中止：你要删「${expectName}」，但 id=${projectId} 在库里是「${p.name}」`);
      }
      await s.removeProject(p.id);
      await s.refreshProjects();
      return { deleted: 'project', id: p.id, name: p.name };
    },
  },

  {
    name: 'borehole_delete',
    description:
      '删除一个钻孔及其回次与分段。高危：必须回传与库里一致的孔号 expectNumber 做二次核对；需 data 档 + 已成功备份。说法：「ZK7 是重复录的，删掉」',
    inputSchema: obj({ boreholeId: int('钻孔 id'), expectNumber: str('与库里完全一致的孔号（防误删）') }, [
      'boreholeId',
      'expectNumber',
    ]),
    requiresBackup: true,
    run: async ({ boreholeId, expectNumber }: { boreholeId: number; expectNumber: string }) => {
      const s = useApp.getState();
      const b = s.boreholes.find((x) => x.id === Number(boreholeId));
      if (b == null) throw new Error(`找不到钻孔 id=${boreholeId}（可能已被删除），请先 borehole_refresh 再试`);
      if (String(expectNumber) !== b.number) {
        throw new Error(
          `孔号核对不一致，已中止：你要删「${expectNumber}」，但 id=${boreholeId} 在库里是「${b.number}」`,
        );
      }
      await s.removeBorehole(b.id);
      await s.refreshBoreholes();
      return { deleted: 'borehole', id: b.id, number: b.number };
    },
  },
];
