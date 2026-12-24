// frontend/eslint.config.js
import js from '@eslint/js';
import tsEslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import jsxA11yPlugin from 'eslint-plugin-jsx-a11y';
import importSortPlugin from 'eslint-plugin-simple-import-sort';
import prettierConfig from 'eslint-config-prettier';

import { noCyrillicOutsideDictionary } from './eslint-local-rules.js';

export default tsEslint.config(
  // 0. Глобальные settings: версия React для eslint-plugin-react
  //    (новые версии плагина требуют settings до резолва правил).
  {
    settings: {
      react: {
        // Pin explicitly: 'detect' crashes on ESLint 10 (plugin uses the
        // removed context.getFilename signature during version resolution).
        version: '19.3',
      },
    },
  },

  // 1. Базовая конфигурация JS/TS
  js.configs.recommended,
  ...tsEslint.configs.recommended,
  ...tsEslint.configs.stylistic,

  // 2. React (используем встроенные flat configs)
  reactPlugin.configs.flat.recommended,
  reactPlugin.configs.flat['jsx-runtime'], // для React 17+

  // 3. React Hooks (вручную, т.к. нет flatConfigs)
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    plugins: {
      'react-hooks': reactHooksPlugin,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // TypeScript already validates props via the component's prop types;
      // runtime propTypes validation is redundant in this codebase.
      'react/prop-types': 'off',
    },
  },

  // 4. Accessibility (план 005 фаза C4: recommended + strict-надстройки
  //    в error-режиме — интерактивная семантика без исключений)
  jsxA11yPlugin.flatConfigs.recommended,
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    rules: {
      'jsx-a11y/interactive-supports-focus': 'error',
      'jsx-a11y/no-interactive-element-to-noninteractive-role': 'error',
      'jsx-a11y/no-noninteractive-element-interactions': 'error',
      'jsx-a11y/no-noninteractive-tabindex': 'error',
    },
  },

  // 5. Настройки TypeScript для правил с типами
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      // The Signal/WASM interop layer (lib/signal/**) is authored with
      // @ts-nocheck: the library ships loose types for its
      // WASM bindings and the code relies on runtime duck-typing against them.
      // The comment is intentional there — only ban @ts-ignore/@ts-check.
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-expect-error': 'allow-with-description', 'ts-nocheck': false }],
    },
  },

  // 6. Сортировка импортов
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    plugins: {
      'simple-import-sort': importSortPlugin,
    },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
    },
  },

  // 6a. WASM/Signal-интероп: тот слой уже помечен @ts-nocheck на уровне tsc —
  // библиотека signal-wasm поставляет слабые типы, и код сознательно работает
  // с duck-typing. `any` там — часть архитектуры слоя, а не долг.
  // (Мёртвый каркас workers/signal.worker.ts удалён — план 006 фаза C, #60.)
  {
    files: [
      'src/lib/signal/**/*.{ts,tsx}',
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },

  // 6b. i18n-гард (план 004→005, RULES.md §6.4): кириллические строки
  // интерфейса — только в словаре src/i18n/**. Правило AST-based: ловит
  // \u-эскейпы, шаблонные литералы и JSX-текст; комментарии не трогает.
  //
  // Прод-код — БЕЗ исключений (ретеншн-allowlist удалён при закрытии
  // батча 7, план 005 E3). Тесты исключены паттерном, а не списком
  // (батч 7): RULES.md §6.4 регулирует строки ИНТЕРФЕЙСА, а тесты
  // легитимно ассертят русские значения — словарные (t('key')),
  // Intl-вывод CLDR («19 сентября», «кБ») и русские тестовые данные;
  // переносить их в словарь бессмысленно, а запрещать — вредно.
  {
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/i18n/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*'],
    plugins: {
      local: {
        rules: {
          'no-cyrillic-outside-dictionary': noCyrillicOutsideDictionary,
        },
      },
    },
    rules: {
      'local/no-cyrillic-outside-dictionary': 'error',
    },
  },

  // 7a. Node-скрипты подготовки ассетов (scripts/*.mjs): это Node-код, а не
  //     браузерный — объявляем Node-глобалы, которые там используются
  //     (Buffer/console/process/fetch — fetch глобален с Node 18). Пакет
  //     `globals` не тащим: нужен ровно этот набор, без новой зависимости.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        Buffer: 'readonly',
        console: 'readonly',
        process: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
      },
    },
  },

  // 7. Игнорируемые папки
  {
    // public/ — статика сборки: vendored ffmpeg.wasm core (32MB минифицированного
    // стороннего кода — линтить нельзя), PWA-иконки, manifest.json.
    ignores: ['dist/', 'node_modules/', 'coverage/', 'public/', '*.config.js', '*.config.ts', 'src/routeTree.gen.ts', 'vite.config.ts'],
  },

  // 8. Prettier (всегда последним)
  prettierConfig,
);