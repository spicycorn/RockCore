/**
 * 控制类 MCP 的类型：规格（给 agent 看的）与执行契约（软件内部用的）。
 */
export type ControlMode = 'read' | 'data' | 'code';

/** 分发处只保证「交进来一个 JSON 对象」；每个工具按自己的 inputSchema 声明具体入参类型。 */
export type Args = Record<string, unknown>;

export type ControlSpec = {
  name: string;
  description: string;
  inputSchema: object;
  requiredMode: ControlMode;
  requiresBackup?: boolean;
};

export type ControlOp = ControlSpec & {
  run(args: Args): Promise<unknown>;
};
