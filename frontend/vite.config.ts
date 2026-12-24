import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { TanStackRouterVite } from '@tanstack/router-vite-plugin'
import path from 'path'
import wasm from 'vite-plugin-wasm'
import type { IncomingMessage, ServerResponse } from 'node:http'
// mkcert is disabled in this sandbox (no sudo available). Re-enable in
// your local dev environment to get HTTPS. NOTE (iter66): refresh-cookie is
// SameSite=Lax now — cross-site HTTPS dev setups are no longer a requirement.
// import mkcert from 'vite-plugin-mkcert'

// ============================================================================
// Security headers (iter66/ZAP hardening).
// Applied to BOTH `vite dev` and `vite preview`. The production nginx
// container carries the same set — keep frontend/nginx.conf(.template)
// in sync with this list.
// ============================================================================
const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'", // signal-wasm (WASM instantiate)
  "style-src 'self' 'unsafe-inline'", // Tailwind/shadcn runtime styles; принятый риск — см. qa/zap триаж iter66 (script-src остаётся строгим)
  "img-src 'self' data: blob:", // аватары и вложения (blob: object-URL)
  "media-src 'self' blob:", // голосовые/видео-сообщения
  "font-src 'self' data:",
  "connect-src 'self' blob:", // same-origin /api и /ws (vite/nginx проксируют; без схемных ws:/wss:)
  "worker-src 'self' blob:", // signal/ffmpeg workers
  "frame-ancestors 'none'", // кликджекинг
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

const SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ['Content-Security-Policy', CSP_DIRECTIVES],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
  ['Referrer-Policy', 'no-referrer'],
  // Мессенджер: камера/микрофон/шеринг экрана/автоплей звонков — свои,
  // всё остальное — запрещено явно.
  [
    'Permissions-Policy',
    'camera=(self), microphone=(self), autoplay=(self), display-capture=(self), geolocation=(), payment=(), usb=(), bluetooth=()',
  ],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Resource-Policy', 'same-origin'],
]

// iter66/ZAP: расширения, которые ни при каких условиях не являются SPA-роутом
// (последний сегмент реального роута точки не содержит). Для них НЕ отдаём
// index.html — иначе сканеры (и ELMAH-проба ZAP на /elmah.axd) получают
// 200 text/html. Настоящие статические расширения (js/css/png/svg/wasm…)
// здесь не перечислены и обслуживаются как раньше.
const NON_SPA_EXTENSION = /\.(axd|aspx?|asmx|ashx|php\d?|jsp|cgi|pl|py|sh|env|ini|conf|bak|sql|ya?ml|xml|log)$/i

function zerochatSecurityHeaders(req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void): void {
  for (const [name, value] of SECURITY_HEADERS) {
    res.setHeader(name, value)
  }
  const pathname = (req.url ?? '').split('?')[0] ?? ''
  if ((req.method === 'GET' || req.method === 'HEAD') && NON_SPA_EXTENSION.test(pathname)) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end('Not Found')
    return
  }
  next()
}

function securityHeadersPlugin(): Plugin {
  return {
    name: 'zerochat-security-headers',
    // Мидлварь ставится ПЕРВОЙ — заголовки ложатся и на статику,
    // и на SPA-fallback, и на проксированные /api и /ws.
    configureServer(server) {
      server.middlewares.use(zerochatSecurityHeaders)
    },
    configurePreviewServer(server) {
      server.middlewares.use(zerochatSecurityHeaders)
    },
  }
}
export default defineConfig({
  // TanStack Router plugin must be before react plugin
  // Sub-path deployments: set VITE_BASE_PATH=/zerochat/ at build time —
  // asset URLs and the SPA fallback then carry the prefix (see
  // README-DEPLOY.md). Default '/' for root deployments.
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [
    // mkcert(), // HTTPS для локальной разработки
    securityHeadersPlugin(),
    TanStackRouterVite({
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
    wasm(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Fix for @tanstack/router-plugin importing nested zod without index.js
      "zod": path.resolve(__dirname, "./node_modules/zod"),
    },
    // Важно для работы на сетевых дисках (SMB/WebDAV)
    // Предотвращает ошибки резолвинга пакетов
    preserveSymlinks: true,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    // terser (not esbuild): RULES.md §10.2 initial-JS budget — the extra
    // compression pass (~5-7% gzip on this codebase) is what keeps the
    // messenger core under the 200 KB line. Slower builds are acceptable.
    minify: 'terser',
    terserOptions: {
      compress: {
        passes: 2,
        // Keep console.* — the file logger and WS diagnostics are product
        // features (§6.5: no dead UI text, but runtime logs are by design).
      },
      mangle: true,
      format: { comments: false },
    },
    // The livekit-client SDK chunk (~583 KB min) exceeds the default 500 KB
    // rollup warning — it is a LAZY chunk loaded only when a call starts
    // (see lib/webrtc/CallManager.ts / lib/livekit/GroupCallManager.ts),
    // never part of the initial payload. Raising the limit keeps the build
    // log meaningful instead of muting real regressions elsewhere.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // #63 (инвайт-роут): четвёртый ленивый роут заставил rolldown
        // выносить клей роутера (lazyRouteComponent / useNavigate /
        // jsx-runtime) из entry в отдельные preloaded-чанки — +2 КБ к
        // initial JS без единого байта новой функциональности (сам экран
        // инвайта ленив). Держим клей в entry-чанке (RULES.md §10.2).
        manualChunks(id: string) {
          if (
            /node_modules[\\/]@tanstack[\\/]react-router[\\/]/.test(id) ||
            /node_modules[\\/]@tanstack[\\/]router-vite-plugin[\\/]/.test(id) ||
            /node_modules[\\/]react[\\/]jsx-runtime/.test(id)
          ) {
            return 'index';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 3000,
    host: true,
    // Добавлено для работы на сетевых дисках (SMB)
    watch: {
      usePolling: true,      // Включает опрос файловой системы
      interval: 1000,        // Интервал опроса в миллисекундах (можно уменьшить до 300 для большей отзывчивости)
    },
    // Proxy API requests to backend to avoid CORS issues with cookies.
    // VITE_PROXY_TARGET переопределяет адрес бэкенда (по умолчанию :3001) —
    // например, для DAST-прогонов ZAP, где бэкенд поднят на :3101.
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
        // Rewrite cookie domain from backend to frontend
        cookieDomainRewrite: {
          '*': '',
        },
        // Forward cookies from backend response
        cookiePathRewrite: {
          '*': '/',
        },
      },
      '/ws': {
        target: process.env.VITE_PROXY_TARGET_WS || process.env.VITE_PROXY_TARGET?.replace(/^http/, 'ws') || 'ws://localhost:3001',
        ws: true,
      },
    },
  },
  // `vite preview` serves the production build locally; without this proxy
  // block the SPA on :4173 cannot reach the API (VITE_API_URL=/api) —
  // the server.proxy below only applies to the dev server.
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
        cookiePathRewrite: { '*': '/' },
      },
      '/ws': {
        target: process.env.VITE_PROXY_TARGET_WS || process.env.VITE_PROXY_TARGET?.replace(/^http/, 'ws') || 'ws://localhost:3001',
        ws: true,
      },
    },
  },
  optimizeDeps: {
    // Exclude @getmaapp/signal-wasm from optimization
    // WASM modules need special handling and should not be pre-bundled
    exclude: ['@getmaapp/signal-wasm'],
  },
  // WASM files need to be served correctly
  assetsInclude: ['**/*.wasm'],
})