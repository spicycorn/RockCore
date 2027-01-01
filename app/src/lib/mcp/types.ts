/**
 * 控制类 MCP 的类型：规格（给 agent 看的）与执行契约（软件内部用的）。
 */
/** 分发处只保证「交进来一个 JSON 对象」；每个工具按自己的 inputSchema 声明具体入参类型。 */
export type Args = Record<string, unknown>;

export type ControlSpec = {
  name: string;
  description: string;
  inputSchema: object;
  /** 唯一的硬前置：会改数据的工具要求本次会话内已成功备份过（由 Rust 侧把关，不信前端）。 */
  requiresBackup?: boolean;
};

export type ControlOp = ControlSpec & {
  run(args: Args): Promise<unknown>;
};
