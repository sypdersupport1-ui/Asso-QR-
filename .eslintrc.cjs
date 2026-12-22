// @ts-check
// Root ESLint configuration — applies to the entire monorepo.
// Individual packages may extend or override rules in their own .eslintrc.cjs.

'use strict';

/** @type {import('eslint').Linter.Config} */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    project: [
      './tsconfig.base.json',
      './apps/*/tsconfig.json',
      './services/*/tsconfig.json',
      './packages/*/tsconfig.json',
    ],
    tsconfigRootDir: __dirname,
  },
  plugins: ['@typescript-eslint', 'import'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/strict-type-checked',
    'plugin:@typescript-eslint/stylistic-type-checked',
    'plugin:import/recommended',
    'plugin:import/typescript',
  ],
  settings: {
    'import/resolver': {
      typescript: {
        alwaysTryTypes: true,
        project: [
          './apps/*/tsconfig.json',
          './services/*/tsconfig.json',
          './packages/*/tsconfig.json',
        ],
      },
      node: true,
    },
  },
  rules: {
    // ── Architecture boundary rules ──────────────────────────────────────
    // Next.js (apps/web) must not import from services/api.
    // Enforced at lint time in addition to the directory structure.
    'import/no-restricted-paths': [
      'error',
      {
        zones: [
          {
            target: './apps/web',
            from: './services',
            message:
              'Next.js must not import from backend services. ' +
              'Use packages/api-client to call the backend API over HTTP. ' +
              'See AGENTS.md §Architecture Boundaries.',
          },
          {
            target: './apps/web',
            from: './apps/worker',
            message:
              'Next.js must not import from the worker process. ' +
              'See AGENTS.md §Architecture Boundaries.',
          },
          {
            target: './apps/worker',
            from: './apps/web',
            message:
              'Worker must not import from the Next.js application. ' +
              'See AGENTS.md §Architecture Boundaries.',
          },
        ],
      },
    ],

    // ── TypeScript strictness ────────────────────────────────────────────
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unsafe-assignment': 'error',
    '@typescript-eslint/no-unsafe-call': 'error',
    '@typescript-eslint/no-unsafe-member-access': 'error',
    '@typescript-eslint/no-unsafe-return': 'error',
    '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
    '@typescript-eslint/no-import-type-side-effects': 'error',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/await-thenable': 'error',
    '@typescript-eslint/require-await': 'error',

    // ── Import discipline ────────────────────────────────────────────────
    'import/order': [
      'warn',
      {
        groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
        'newlines-between': 'always',
        alphabetize: { order: 'asc', caseInsensitive: true },
      },
    ],
    'import/no-cycle': 'error',
    'import/no-default-export': 'warn', // Prefer named exports; Next.js pages override this

    // ── General ──────────────────────────────────────────────────────────
    'no-console': 'warn', // Use structured logger, not console.log
    eqeqeq: ['error', 'always'],
  },
  overrides: [
    // Next.js pages and app router require default exports
    {
      files: [
        'apps/web/src/app/**/{page,layout,loading,error,not-found,route,template,default}.{ts,tsx}',
        'src/app/**/{page,layout,loading,error,not-found,route,template,default}.{ts,tsx}',
        'apps/web/next.config.*',
        'next.config.*',
      ],
      rules: {
        'import/no-default-export': 'off',
      },
    },
    // Test files — relaxed rules
    {
      files: [
        '**/*.test.{ts,tsx,js,mjs}',
        '**/*.spec.{ts,tsx,js,mjs}',
        'tests/**/*.{ts,tsx,js,mjs}',
        '**/tests/**/*.{ts,tsx,js,mjs}',
      ],
      rules: {
        '@typescript-eslint/no-unsafe-assignment': 'off',
        '@typescript-eslint/no-unsafe-member-access': 'off',
        '@typescript-eslint/no-unsafe-call': 'off',
        '@typescript-eslint/no-unsafe-argument': 'off',
        '@typescript-eslint/no-unsafe-return': 'off',
        '@typescript-eslint/no-explicit-any': 'off',
        'no-console': 'off',
      },
    },
    // Config files at root level are CommonJS
    {
      files: ['.eslintrc.cjs', 'turbo.json'],
      env: { node: true },
      rules: {
        '@typescript-eslint/no-var-requires': 'off',
      },
    },
  ],
  ignorePatterns: ['node_modules/', 'dist/', 'build/', '.next/', '.turbo/', 'coverage/', '*.d.ts'],
};
