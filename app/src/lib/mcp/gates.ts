/**
 * 热更闸门的**状态**：门禁与构建是两个独立工具，闸门必须记得"本会话最后一次真实读数"。
 * 单独成文件是因为它跨多个工具共享——谁都不能直接持有变量，只能走函数读写。
 */
/**
 * 热更闸门：`web_apply` 只允许在本会话内 `guard_run` 全绿 **且** `build_frontend` 成功之后执行。
 * 为什么要有状态：门禁与构建是两个独立工具，agent 完全可能跳过它们直接换前端；
 * 一旦把坏 dist 换上去，现场就只剩重装这一条路。这里记的是"本会话最后一次真实读数"，
 * 任何一次 source_write / source_patch 都会把它清成未验证，防止"改完不重跑门禁直接上线"。
 */

let lastGuardGreen = false;
let lastBuildOk = false;

export function invalidateHotupdateGates(): void {
  lastGuardGreen = false;
  lastBuildOk = false;
}

/** `guard_run` 跑完把真实结果记进来 */
export function recordGuardResult(ok: boolean): void {
  lastGuardGreen = ok;
}

/** `build_frontend` 跑完把真实结果记进来 */
export function recordBuildResult(ok: boolean): void {
  lastBuildOk = ok;
}

/** 拦截判断读的当前读数：状态本身不出这个文件 */
export function hotupdateGates(): { guard: boolean; build: boolean } {
  return { guard: lastGuardGreen, build: lastBuildOk };
}
