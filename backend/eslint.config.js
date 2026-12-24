// backend/eslint.config.js — flat config for ESLint 10 + typescript-eslint 8.
// The `lint` script previously failed because ESLint 10 requires a flat
// config and none existed in this package.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettierConfig,

  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        sourceType: 'module',
        ecmaVersion: 2022,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // `info` is allowed: operational/diagnostic messages (server boot,
      // Redis lifecycle, WS relay traces) print to stdout like console.log
      // but carry an explicit level. Plain console.log is still forbidden.
      'no-console': [
        'warn',
        { allow: ['info', 'warn', 'error'] },
      ],
    },
  },

  // Operational .mjs tooling (scripts/dast/**, future one-off runners):
  // plain Node ESM scripts without TS. Declared as an explicit allowlist of
  // Node/browser globals actually used by the DAST suite instead of pulling
  // the `globals` npm package as a new dependency.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        Buffer: 'readonly',
        WebSocket: 'readonly',
        performance: 'readonly',
        queueMicrotask: 'readonly',
        structuredClone: 'readonly',
      },
      ecmaVersion: 2024,
      sourceType: 'module',
    },
    rules: {
      // DAST probes intentionally swallow send/parse errors to keep probing.
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    files: ['src/**/__tests__/**/*.ts', 'tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-console': 'off',
    },
  },

  { ignores: ['dist/', 'node_modules/', 'coverage/', 'uploads/'] },
);
