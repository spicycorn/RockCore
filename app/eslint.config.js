// ESLint 扁平配置（计划 9·S1）。
//
// 三条立场，改这个文件前先读：
// ① 类型感知（projectService）：本项目的命门是「异步写库忘了 await」「拿 unknown 直接拼字符串」
//    这类只有拿到类型才看得见的问题，所以宁可慢一点也要开类型检查；
// ② 只加与本仓库风险对得上的规则，不追求把社区规则全开一遍——规则一多，
//    真正的报错会被淹没，结果就是没人再看 lint 输出；
// ③ 判定口径（engine 里的数值与分支）不由 lint 改动：本文件不许成为"顺手改逻辑"的理由。
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'src-tauri/**',
      // 启动期错误捕获脚本：在应用包之前以普通 <script> 加载，刻意不走模块口径
      'public/error-trap.js',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    // 本配置文件自己不在任何 tsconfig 里（它是工具入口，不参与构建），
    // 因此对它关掉类型感知——否则 projectService 会因"文件不属于任何项目"直接报错。
    files: ['eslint.config.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // HMR 提示只在"视图"这一层有意义：components/ 下是共享原语（ui.tsx 里一组组件与配套常量、
      // icons.tsx 的图标表、VirtualTable 的辅助导出），按本仓库现有约定就与组件同文件存放；
      // 为消掉这条提示把它们拆成五六个文件，收益只有开发时热更新更干净，风险却是碰一堆在用的导入路径。
      // 真正的要求放在下面单独的块里：src/views/** 只许导出组件。
      'react-refresh/only-export-components': 'off',

      // 中文界面里用全角空格（U+3000）给工具提示、图例做视觉分隔是刻意的排版（三维悬停、平面悬停都在用），
      // 不是笔误；代码区（非字符串、非模板）里的异常空白照抓不误
      'no-irregular-whitespace': ['error', { skipTemplates: true }],

      // 关掉三条类型规则，原因写死在这里，别当成"嫌麻烦就关了"：
      // · no-unnecessary-type-assertion（本次实测 100 处）：这些 as 断言绝大多数挨着判定口径
      //   （round、分段边界、等级映射），批量删断言的回归风险远大于收益，而类型本身已由
      //   tsc 把关（npm run build 的第一步就是 tsc -b）；
      // · unbound-method（实测 77 处）：本仓库取 action 一律走 useApp((s) => s.xxx)，
      //   那些是 store 里的普通闭包而不是类方法，不存在丢 this 的问题；
      // · require-await（实测 18 处）：db 层与测试里的假 Sql 按接口签名必须是 async，
      //   函数体里没有 await 是接口对齐，不是忘了等。
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/require-await': 'off',

      // 未用变量按 error：本仓库历史上多次出现"改了签名忘了改调用"，这类残留最该当场响
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
      // 本仓库约定显式 void 掉不等待的 Promise（void (async () => …)()），所以这条必须开着
      '@typescript-eslint/no-floating-promises': 'error',
      // 双等号只允许 == null 这类简写（smart）：数值口径不许被"顺手统一"，但空值判断别写得啰嗦
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  {
    // 视图层额外收紧：一个视图文件只导出组件本身（辅助常量请放 lib/ 或同文件内不导出），
    // 这样改视图时 HMR 才真的生效；本次实测这条在 src/views 下是零违例，写成守卫防回潮。
    files: ['src/views/**/*.tsx'],
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  {
    // TS 配置层（vite 配置）：跑在 node 里，按 node 的 tsconfig 做类型感知
    files: ['vite.config.ts'],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { project: ['./tsconfig.node.json'], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  {
    // 脚本层（模板生成 / 校验、账实门禁、性能基线）：纯 JS 的 .mjs，不在任何 tsconfig 里。
    // 硬给它配 project 只会变成 5 条 parsing error（"文件不属于任何项目"），
    // 所以这里明确关掉类型感知，只跑非类型规则 + node 全局。
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
    extends: [tseslint.configs.disableTypeChecked],
    rules: { 'no-console': 'off' },
  },

  {
    files: ['src/**/__tests__/**/*.test.ts', 'src/**/*.test.ts'],
    rules: {
      // 用例里"故意写坏"是被允许的（反例验证就靠这个），但依然不许拿 any 绕过断言
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      // 用例里读 exceljs 的 Cell.value（联合类型）再拼进断言消息是刻意写法，
      // 不是"把对象静默变字符串"的 bug；真出现 [object Object] 断言本身会失败
      '@typescript-eslint/no-base-to-string': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
);
