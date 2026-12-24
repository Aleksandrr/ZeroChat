# Совместимость toolchain: ESLint 10 / TS 7 / typescript-eslint / jsx-a11y

Источники:
- https://github.com/typescript-eslint/typescript-eslint/issues/12518 —
  «TypeScript 7.0.2 Support» (июль 2026)
- https://www.reddit.com/r/typescript/comments/1uqx3nx/announcing_typescript_70 —
  ESLint не поддерживает v7.0 на момент релиза
- https://devblogs.microsoft.com/typescript/announcing-typescript-7-0
- https://github.com/Outfitte/frontend/issues/338 — override для
  eslint-plugin-jsx-a11y peer conflict
- Локальная проверка: `npx eslint .` в обоих пакетах

## Матрица текущих версий

Обновлено в #68 (итерация обновления зависимостей):

| Пакет | frontend | backend | Примечание |
|---|---|---|---|
| typescript | 6.0.3 | 6.0.3 | typescript-eslint@8 до сих пор не поддерживает TS 7 (issue #12518 открыт); 7.0.2 — мажор без экосистемы |
| eslint | 10.14.0 | 10.14.0 | flat config обе стороны |
| typescript-eslint | 8.72.1 | 8.72.1 | — |
| eslint-plugin-jsx-a11y | 6.10.2 | — | peer-override `"$eslint"` жив; **minimatch-грабля**: см. R-12 в security.md (плагин пинит minimatch ^3, глобальный override на ^11 ломает его callable-CJS-вызовы) |

Историческая матрица (на момент заведения документа, #3–#4):

| Пакет | frontend | backend | Проблема |
|---|---|---|---|
| typescript | **7.0.2** (tsgo) | 5.8.3 | typescript-eslint@8 не поддерживает TS 7 |
| eslint | 10.8.1 | 10.8.1 | — |
| typescript-eslint | 8.67.0 | 8.67.0 | см. выше |
| eslint-plugin-jsx-a11y | 6.10.2 | — | peer: `eslint <=9`? — конфликт с eslint 10 при `npm ci` |

Симптомы (история):
- frontend: `npm ci` падает с ERESOLVE (jsx-a11y vs eslint 10);
  `npm ci --legacy-peer-deps` проходит, но `npx eslint .` падает:
  `typescript-eslint does not support TS 7.0`.
- backend: eslint-конфиг отсутствует (eslint 10 требует flat config
  `eslint.config.js`), `npx eslint .` → «If you are using a .eslintrc.* file,
  please follow the migration guide».

## Решение

### 1. TypeScript: выравниваем фронтенд на 5.8.3 (как backend)

TS 7 (tsgo) — новый компилятор, экосистема (typescript-eslint, API некоторых
плагинов) догоняет. typescript-eslint issue #12518 держит поддержку в плане,
но на сегодня стабильной работы нет. Даунгрейд — наименее рискованный путь:
код компилируется tsc 5.8 (34 ошибки — реальные баги кода, не версии TS).

```json
"typescript": "5.8.3"
```

### 2. eslint-plugin-jsx-a11y: override peer-диапазона

jsx-a11y 6.10.x декларирует peer `eslint ^6 || ^7 || ^8 || ^9`; с eslint 10
npm блокирует установку. Плагин фактически работает на eslint 10 (API
flat-config не менялся критично — подтверждено issue Outfitte/frontend#338,
где override применён как временное решение). Варианты:

a) `overrides` в корневом package.json:

```json
"overrides": {
  "eslint-plugin-jsx-a11y": { "eslint": "$eslint" }
}
```

b) обновить сам плагин, если вышел релиз с поддержкой eslint 10
(проверить `npm view eslint-plugin-jsx-a11y@latest peerDependencies`).

Итог для проекта: используем (a) + фиксируем точные версии.

### 3. Backend: добавить flat config

eslint 10 — только flat config. Минимальный `eslint.config.js` для backend
(typescript-eslint + node):

```js
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: { sourceType: 'module', ecmaVersion: 2022 },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  { ignores: ['dist/', 'node_modules/', 'coverage/'] },
);
```

### 4. Frontend: проверить существующий flat-config после даунгрейда TS

`frontend/eslint.config.js` уже существует; после отката TS на 5.8.3
`typescript-eslint` поднимется и `npx eslint src` заработает.

## Проверка после правок

```bash
# backend
cd backend && npx tsc --noEmit && npx eslint src
# frontend
cd frontend && npm ci && npx tsc --noEmit && npx eslint . && npx vitest run
```

## Дополнение: vite build падал на vite-plugin-top-level-await × @swc/core

Симптом: `npm run build` → `[vite-plugin-top-level-await] missing field type`
из `@swc/core` `printSync`.

Причина (upstream, не связана с кодом проекта): GitHub issue
[Menci/vite-plugin-top-level-await#79](https://github.com/Menci/vite-plugin-top-level-await/issues/79)
«Build fails with @swc/core >= 1.16.0» (2026-08-20): SWC 1.16 переименовал
node типа function body; фикс — PR #80, на момент ревью не релизнут.

Правка: override `"@swc/core": "1.15.47"` в `frontend/package.json` +
явный devDependency. После релиза фикса override можно снять.

## Итоговое состояние toolchain после правок

| Проверка | До | После |
|---|---|---|
| frontend `npm ci` | ❌ ERESOLVE (jsx-a11y × eslint 10) | ✅ (override peer) |
| frontend `tsc --noEmit` | ❌ 34 ошибки | ✅ 0 |
| frontend `vitest run` | ❌ 313/323 (10 E2EE) | ✅ 324/324 |
| frontend `eslint .` | ❌ не запускался (TS 7) | ✅ работает (сток-варнинги) |
| frontend `npm run build` | ❌ swc-крэш | ✅ 10.4s |
| backend `npm run build` | ✅ | ✅ |
| backend `eslint .` | ❌ нет конфига | ✅ 0 ошибок (222 warn) |
| backend unit-тесты | ❌ 8 падений (моки) | ✅ 25/25 (+ flake устранён) |
