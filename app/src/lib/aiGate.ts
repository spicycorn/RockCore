/**
 * AI 工作台的模式闸门——**唯一的权限判定处**。
 *
 * 为什么只有一处：闸门如果散在各个 handler 或按钮里，迟早出现"这个入口忘了加"的空门。
 * 生产装配在 evolveAdapter 里把每个工具包一层（见 withAiGate），所以无论调用方是 AI 工具循环、
 * 界面按钮还是以后的快捷键，都要过同一张表。
 *
 * 表的内容来自用户确认过的能力×模式矩阵（.pairforge/ai-modes-spec.md，档级=用户选的"全按默认"）：
 *  - plan（计划模式）：只读与出计划；唯一放开的写动作是 backup_now（只增不改的安全动作）。
 *  - operate（操作软件）：允许改数据，但**本会话没有成功备份就不许写**；不许碰源码、不许跑门禁、不许应用热更。
 *  - modify（修改软件）：改工作副本源码、跑门禁、应用热更、回滚；写插件也归这档。
 * 未登记的工具有名一律拒绝——新增加的工具必须显式登记，不能"默认允许"。
 */
import { aiModeLabel, getAiMode, type AiMode } from './aiMode';

/** 会真正改数据或改软件的动作；计划模式一条都不许过。 */
const WRITE_TOOLS = new Set([
  'create_project',
  'create_borehole',
  'preview_import',
  'commit_import',
  'update_segment',
  'batch_apply',
  'recompute_project',
  'export_report_excel',
  'backup_now',
  'write_source',
  'run_guard',
  'apply_evolution',
  'rollback_evolution',
  'write_plugin',
]);

/** 只允许在「修改软件」档做的事。 */
const MODIFY_ONLY = new Set(['write_source', 'run_guard', 'apply_evolution', 'write_plugin']);

/** 需要"本会话先有一次成功备份"才放行的数据写（矩阵里的 ✓B）。 */
const NEEDS_BACKUP = new Set(['create_project', 'create_borehole', 'commit_import', 'update_segment', 'batch_apply']);

/** 明确允许在任何档使用的只读工具（按真实注册名逐条列，不靠前缀猜——曾差点把 switch_view 误拒）。 */
const READ_ALLOWED = new Set([
  'get_context',
  'list_projects',
  'list_boreholes',
  'get_borehole',
  'list_segments',
  'get_stats',
  'list_views',
  'get_settings_public',
  'read_source',
  'switch_view',
]);

/** 计划模式唯一放开的写动作：备份只增不改，属安全动作。 */
const ALWAYS_ALLOWED = new Set(['backup_now']);

/** 供无头取证与测试复用：写工具名单只在这里有一份，避免各处清单走味。 */
export const AI_WRITE_TOOL_NAMES: string[] = [...WRITE_TOOLS];

export type GateDecision = { ok: true } | { ok: false; reason: string };

let backupTakenThisSession = false;

/** 备份成功后由包装层调用；只影响本会话，重启后重新要求备份。 */
export function markBackupTaken(): void {
  backupTakenThisSession = true;
}

export function hasFreshBackupThisSession(): boolean {
  return backupTakenThisSession;
}

/** 测试用：回到"本会话还没备份"的初始状态。 */
export function resetBackupFlag(): void {
  backupTakenThisSession = false;
}

/** 纯判定，不碰运行时状态——便于单测逐条核对矩阵。 */
export function gateDecision(toolName: string, mode: AiMode = getAiMode()): GateDecision {
  const label = aiModeLabel(mode);

  if (!WRITE_TOOLS.has(toolName)) {
    // 只读工具按注册名逐条放行；未登记的名字一律拒绝，杜绝"新增动作悄悄拿到权限"
    if (READ_ALLOWED.has(toolName)) return { ok: true };
    return {
      ok: false,
      reason: `闸门未登记工具「${toolName}」：为避免新动作悄悄获得权限，请先在 aiGate.ts 的表里显式登记它在哪一档允许。`,
    };
  }

  if (mode === 'plan') {
    if (ALWAYS_ALLOWED.has(toolName)) return { ok: true };
    return {
      ok: false,
      reason: `当前是「${label}」：只能读取信息、出计划，不能改数据或改代码。要执行这一步，请手动切到「操作软件」（改数据）或「修改软件」（改代码）。`,
    };
  }

  if (mode === 'operate' && MODIFY_ONLY.has(toolName)) {
    return {
      ok: false,
      reason: `当前是「${label}」：这一档只操作软件与数据，不改软件自身。要做「${toolName}」请手动切到「修改软件」。`,
    };
  }

  if (NEEDS_BACKUP.has(toolName) && !backupTakenThisSession) {
    return {
      ok: false,
      reason: `「${toolName}」会改动工程数据，但本次会话还没有成功备份。请先点「立即备份」（或让 AI 执行 backup_now），成功后这一步才会放行——目的是改坏了能退回。`,
    };
  }

  return { ok: true };
}

type GateAwareHandler = (...args: never[]) => Promise<unknown>;

/**
 * 把一个工具包成"先判定、再执行"。判定不过就返回 { error: 原因 }——
 * 沿用工具既有的错误返回形状，界面与 AI 都能看到可读原因，不会静默无反应。
 * 参数原样透传给原 handler，所以包装层不关心里面是什么工具签名。
 */
export function withAiGate<T extends { name: string; handler: GateAwareHandler }>(tool: T): T {
  const original = tool.handler as unknown as (...callArgs: unknown[]) => Promise<unknown>;
  return {
    ...tool,
    handler: ((...callArgs: unknown[]) => {
      const decision = gateDecision(tool.name);
      if (!decision.ok) return Promise.resolve({ error: decision.reason });
      return (async () => {
        const result = await original(...callArgs);
        // 备份成功才记账；失败不算（否则"点了备份但没成"也会解锁后续写）
        if (tool.name === 'backup_now' && (result == null || typeof result !== 'object' || !('error' in result))) {
          markBackupTaken();
        }
        return result;
      })();
    }) as unknown as T['handler'],
  };
}
