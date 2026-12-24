import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import path from 'path';

// Отдельная конфигурация vitest для мутационного прогона крипто-ядра
// Signal (RULES.md, Прил. Д — mutator). Отличия от боевой конфигурации:
//   1. Включаются ТОЛЬКО тесты lib/signal (jsdom + WASM) — сухой прогон
//      Stryker не платит за остальные 40+ файлов.
//   2. envPrefix:[] и алиасы сохранены как в бою — тесты url-config и
//      импорты '@/…' работают одинаково.
export default defineConfig({
  plugins: [react(), wasm()],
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
    include: [
      'src/lib/__tests__/signal-*.test.ts',
      'src/lib/signal/storage/__tests__/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
    },
  },
});
