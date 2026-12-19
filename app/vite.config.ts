/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Tauri expects a fixed port in dev; clearScreen false keeps Rust messages visible.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
    fs: {
      // evolve/ 是仓库根的通用核心（在 app 之外）：dev 时也要能读到它
      allow: ['..'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    /**
     * 分块体积警告阈值。提到 1000 kB 只为了让构建输出保持干净，**不是放松要求**：
     * 超 500 kB 的三个块是 three(554) / echarts(512) / exceljs(940) 这三个库本身，
     * 单个库没法再拆，而且它们都是**按需加载**——不在首屏路径上。
     * 真正该盯的是首屏那个 index 块（计划 14·S3 之后 462.65 kB / gzip 145.74 kB），
     * 它的数字写在 README 与 docs/最终测试说明.md 里，验收时按文档核对，别只看有没有警告。
     */
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // 把几个真正的大依赖各自切成独立 chunk（计划 14·S3）。两个目的：
        // ① 首屏不再下载用不到的东西——配合 App.tsx 的视图懒加载与 excelImport 的按需取表，
        //    three / echarts / exceljs 只在真要用到时才拉；
        // ② 这些包名与内容很少变，切开后改业务代码不会让用户（和 Tauri 本地缓存）重下一遍。
        // 匹配的是 node_modules 里的包名本身；Windows 路径先归一成正斜杠再比。
        manualChunks: (id) => {
          if (!id.includes('node_modules')) return;
          const norm = id.split('\\').join('/');
          const pkg = /\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(norm)?.[1] ?? '';
          if (pkg === 'three') return 'vendor-three';
          if (pkg === 'echarts' || pkg === 'zrender') return 'vendor-echarts';
          if (pkg === 'exceljs') return 'vendor-exceljs';
          if (pkg === 'dxf-writer') return 'vendor-dxf';
          return;
        },
      },
    },
  },
  test: {
    // 默认 node：引擎与数据层的用例都在 node 里跑（快、不依赖浏览器）；
    // 需要真实 DOM 的界面交互用例在文件头写 `// @vitest-environment jsdom` 单独切环境
    environment: 'node',
    // .tsx 必须在采集范围内：只写 *.test.ts 的话，界面交互用例会被静默跳过——
    // 测试全绿、数字好看，实际一条都没跑，这是最坏的一种"通过"
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', '../evolve/src/**/*.test.ts'],
    // jsdom 缺 ResizeObserver / scrollIntoView，虚拟表格要靠它们量尺寸；垫片见 src/test/domSetup.ts。
    // 注意键名是 setupFiles（写成 setup 会被静默忽略——踩过一次，症状是"环境少 API"的假失败）
    setupFiles: ['src/test/domSetup.ts'],
    // **故意不设 testTimeout，保持 vitest 默认的 5s**：真挂死（fetch 桩不 resolve、死循环）要能快失败，
    // 而不是每条拖满几十秒才红。代价是走完整 ExcelJS 整表往返的 3 条重用例（写回 337 kB 的 v14 模板
    // 再用 previewWorkbook 读回来）在 coverage 的 v8 插桩下要 2.4~3.5s、机器满载实测 5.8s，会顶到这条线，
    // 所以由它们在自己那行声明 `{ timeout: 30000 }`：aiVisionImport.test.ts 两条 + aiDrawer.test.tsx 一条。
    // 别把 30s 挪成全局值；也别因为"某条突然变慢"就上调这个默认——先量一遍全量耗时分布（最慢的和第
    // 四名差多少倍）再决定，多数时候慢的是个例，不是闸配错了。
    coverage: {
      provider: 'v8',
      // 分母只算 src 下的源码：测试自己、DOM 垫片、public 里那段跑在壳启动前的浏览器脚本
      // 都不该拉低或垫高覆盖率，否则这个数字就没有可比性
      include: ['src/**'],
      exclude: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/**/__tests__/**', 'src/test/**', 'src/types/**'],
      reporter: ['text-summary', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      // 阈值的作用只有一个：挡住"删测试 / 覆盖被改小"这类倒退，不代表覆盖率已经够高——
      // 视图里大量桌面壳才跑得起来的分支（打印、DXF、三维）至今没有真实运行覆盖，别把这个数字读成质量达标。
      // 注意：v8 的计数会随并行度/运行方差浮动（本机默认多 worker 实测 74.08 / 84.87 / 64.49；
      // 单 worker 曾测出函数 55.77~60.64；GitHub Actions 4 核 runner 实测语句 70.39 / 分支 83.15 / 函数 56.56）。
      // 阈值按"观察到的最低值"再留一点余量定：语句/行 68（最低 70.39）、分支 82（最低 83.15）、函数 55（最低 55.77）。
      // 函数阈值 62 曾把 CI 卡红过（2026-12-19），原因是计数浮动而不是用例变少——别再按某台机器的数字上调。
      thresholds: {
        lines: 68,
        statements: 68,
        branches: 82,
        functions: 55,
      },
    },
  },
});
