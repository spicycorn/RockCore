/**
 * 仓库文本守卫（计划 14 验收后补挂，用户 2026-12-18 指定）。
 *
 * 这三条断言原本登记为计划里的 pwsh grep 判据（C8/C9/C10），但插件的检跑环境起不了
 * 嵌套 pwsh——审计日志里三条都在 27~39 ms 内以退出码 1 结束，而 pwsh 真启动要 600 ms
 * 以上，所以是 spawn 被挡，不是代码退步。判据本身没法在插件里改（没有这个动作，
 * 也不该去手改插件账本），于是把同样的断言搬进测试：跑在 `npm test` 与 CI 里，
 * 比一次性 grep 更长期。
 *
 * 读文件优先走 Vite 的 `?raw`：本项目 tsconfig 的 types 只开了 `vite/client`
 * （没装 @types/node），写 `import 'node:fs'` 会直接把 `tsc -b` 弄红。
 * 只有 CI workflow 那份例外——它在 Vite root（app/）之外，`?raw` 会被 vite 以
 * "Denied ID" 拒掉，所以那条改用运行时动态 import 取 node 的 fs（计算式说明符
 * 绕开 TS 的模块解析，跑在 vitest 的 node 环境里），并自己声明最小形状，不引 any。
 *
 * 每条都对应一个"改坏了必须有人知道"的约定，不是装饰性断言。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import view3d from '../../views/Borehole3DView.tsx?raw';
import dxfEngine from '../dxfExport.ts?raw';

/** 只声明用到的两个函数，避免把 any 带进断言 */
type NodeFsLike = { readFileSync(path: string, encoding: string): string };
type NodeUrlLike = { fileURLToPath(url: string | URL): string };

describe('DXF 类别层名只有一份映射（台账 E12 的收口成果）', () => {
  it('三维页不再自己定义 segLayer', () => {
    expect(view3d).not.toMatch(/function\s+segLayer/);
    expect(view3d).not.toMatch(/const\s+segLayer\s*=/);
  });

  it('三维页用的是引擎那份 sectionBandLayer（import 与调用点都在）', () => {
    expect(view3d).toMatch(/import\s*\{[^}]*sectionBandLayer[^}]*\}\s*from\s*'\.\.\/engine\/dxfExport'/s);
    expect(view3d).toMatch(/sectionBandLayer\(/);
  });

  it('引擎那一份确实导出 sectionBandLayer（唯一真源不许消失）', () => {
    expect(dxfEngine).toMatch(/export function sectionBandLayer/);
  });

  it('不许再出现「rock_class - 1」这种 1 基写法（S1 修掉的错一档 bug）', () => {
    // RockClass 是 0 基（Ⅰ=0…Ⅴ=4）。旧副本写成 [...][rock_class-1]，
    // 让三维导出的类别图层整体低一档、Ⅰ类掉进 SEG_UNK，剖面导出却一直是对的。
    expect(dxfEngine).toMatch(/SEG_UNK/);
    expect(dxfEngine).not.toMatch(/rock_class\s*-\s*1/);
    expect(view3d).not.toMatch(/rock_class\s*-\s*1/);
  });
});

describe('打包与发布：手动出单个安装包，标签与 Release 由人操作（2026-12-19 定的新流程）', () => {
  let workflow = '';

  beforeAll(async () => {
    const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as NodeFsLike;
    const url = (await import(/* @vite-ignore */ 'node:' + 'url')) as NodeUrlLike;
    workflow = fs.readFileSync(
      url.fileURLToPath(new URL('../../../../.github/workflows/build.yml', import.meta.url)),
      'utf8',
    );
  });

  it('手动触发出包：workflow_dispatch 带 build_installer 输入项与 upload-artifact', () => {
    expect(workflow).toMatch(/^\s*workflow_dispatch:\s*$/m);
    expect(workflow).toMatch(/build_installer/);
    expect(workflow).toMatch(/actions\/upload-artifact@v\d+/);
  });

  it('工作流不再碰标签与 Release：没有 tags 触发、没有 gh release、步骤名里也没有 Release', () => {
    expect(workflow).not.toMatch(/tags:\s*\[/);
    expect(workflow).not.toMatch(/gh release/);
    const lines = workflow.split(/\r?\n/);
    const stepNames = lines.filter((l) => /^\s*-\s+name:/.test(l)).join('\n');
    expect(stepNames).not.toMatch(/Release/);
  });

  it('打包步骤在推 main（push）与手动勾选时跑，PR 与标签不打包', () => {
    const lines = workflow.split(/\r?\n/);
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*Tauri 打包/.test(l));
    expect(nameIdx).toBeGreaterThan(-1);
    const condIdx = lines.findIndex((l, i) => i > nameIdx && /^\s*if:\s*/.test(l));
    expect(condIdx).toBeGreaterThan(nameIdx);
    expect(lines[condIdx]).toContain("github.event_name == 'push'");
    expect(lines[condIdx]).toContain('workflow_dispatch');
    expect(lines[condIdx]).not.toContain('pull_request');
    expect(lines[condIdx]).not.toContain('refs/tags');
  });

  it('上传安装包的步骤与打包步骤同一条件（不打包就不传空产物）', () => {
    const lines = workflow.split(/\r?\n/);
    const nameIdx = lines.findIndex((l) => /^\s*-\s+name:.*上传安装包/.test(l));
    expect(nameIdx).toBeGreaterThan(-1);
    const condIdx = lines.findIndex((l, i) => i > nameIdx && /^\s*if:\s*/.test(l));
    expect(condIdx).toBeGreaterThan(nameIdx);
    expect(lines[condIdx]).toContain("github.event_name == 'push'");
    expect(lines[condIdx]).toContain('workflow_dispatch');
  });

  it('artifact 只上传安装包 exe 一个文件（不混模板与使用说明，避免目录嵌套）', () => {
    const at = workflow.indexOf('actions/upload-artifact');
    expect(at).toBeGreaterThan(-1);
    const block = workflow.slice(at, at + 700);
    expect(block).toMatch(/path:\s*app\/src-tauri\/target\/release\/bundle\/nsis\/\*\.exe/);
    expect(block).not.toMatch(/xlsx/);
    expect(block).not.toMatch(/使用说明/);
  });
});
