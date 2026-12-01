import js from '@eslint/js'
import stylistic from '@stylistic/eslint-plugin'
import eslintConfigPrettier from 'eslint-config-prettier'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  // 1. 全局忽略文件
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      // Astro 自动生成的类型和内容索引，不属于项目源码。
      '**/.astro/**',
      // output 是本地导出目录，不属于当前工作区源码。
      'output/**',
      // VitePress 开发缓存是自动生成的编译结果。
      'docs/.vitepress/cache/**',
      '**/coverage/**',
      '**/.output/**',
      '**/.generated/**',
      '**/*.min.js',
      '**/*.d.ts',
      '**/drizzle/meta/**',
      '**/pnpm-lock.yaml',
    ],
  },

  // 2. TypeScript / JavaScript
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-console': 'off',
    },
  },

  // 3. Vue SFC
  ...pluginVue.configs['flat/recommended'],

  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
      },
      globals: {
        ...globals.browser,
      },
    },
    rules: {
      'vue/multi-word-component-names': 'off',
      'vue/html-self-closing': 'off',
    },
  },

  // 4. 浏览器环境
  {
    files: [
      'apps/console/**/*.{ts,js}',
      'apps/runtime/web/**/*.{ts,js}',
      'packages/ui/**/*.{ts,js}',
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },

  // 5. Jest
  {
    files: ['**/*.spec.ts', '**/*.test.ts', '**/test/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.jest,
      },
    },
  },

  // 6. 导入顺序：副作用、系统库、框架、第三方、项目公共包、别名、相对路径、样式。
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx,vue}'],
    plugins: {
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'simple-import-sort/imports': [
        'error',
        {
          groups: [
            // 副作用导入保留原始相对顺序，包括全局样式的级联顺序。
            ['^\\u0000'],
            ['^node:'],
            [
              '^@nestjs/',
              '^vue(?:/|$|\\u0000)',
              '^vue-router(?:/|$|\\u0000)',
              '^pinia(?:/|$|\\u0000)',
            ],
            ['^@?\\w'],
            ['^@rcm/'],
            ['^@/'],
            ['^'],
            ['^\\.\\.(?:/|$)'],
            ['^\\.(?:/|$)'],
            // 有绑定的样式模块放在最后；无绑定的样式仍留在副作用组。
            ['^(?!\\u0000).+\\.(?:css|scss|sass|less)(?:\\u0000)?$'],
          ],
        },
      ],
    },
  },

  // 7. Prettier 兼容配置，关闭冲突的格式规则。
  eslintConfigPrettier,

  // 8. 导入结束后留空行；在 Prettier 兼容配置之后显式启用。
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx,vue}'],
    plugins: {
      '@stylistic': stylistic,
    },
    rules: {
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: 'import', next: '*' },
        { blankLine: 'any', prev: 'import', next: 'import' },
      ],
    },
  },
)
