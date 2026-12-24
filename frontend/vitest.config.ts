import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import path from 'path';

// Separate vitest config — does NOT load mkcert (which tries to phone home
// to GitHub on every start and breaks in CI/sandboxed environments).
// No vite-plugin-top-level-await here either: Node runs ESM natively and
// supports top-level await without the plugin's chunk emulation (which
// broke cross-chunk init order in the browser build — see 1.1.1 notes).
export default defineConfig({
  plugins: [react(), wasm()],
  // Герметичность тестов: локальный frontend/.env (dev-прокси
  // VITE_API_URL=/api, VITE_WS_URL=/ws) НЕ должен течь в import.meta.env —
  // тесты url-config требуют dev-дефолтов при «нет build-time env».
  // envPrefix:[] отключает экспозицию VITE_* полностью; vi.stubEnv
  // в тестах работает независимо от этого флага.
  envPrefix: [],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      zod: path.resolve(__dirname, './node_modules/zod'),
    },
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/__tests__/**/*.test.ts', 'src/**/__tests__/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
    },
  },
});
