import './index.css';

import { createRouter,RouterProvider } from '@tanstack/react-router';
import React from 'react';
import ReactDOM from 'react-dom/client';

import { ToastContainer } from '@/components/ui/toast';
import { BASE_PATH } from '@/lib/config/urls';
import { requestPersistentStorage } from '@/lib/media/device-storage';

import { routeTree } from './routeTree.gen';

// Register the Service Worker for PWA installability + offline app shell.
// The worker is base-path aware (derives its scope from the registration),
// never caches /api traffic, and falls back to the cached shell offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${BASE_PATH}sw.js`).catch((error) => {
      console.warn('Service Worker registration failed:', error);
    });
  });
}

// Device = «бессрочный склад» медиа (директива владельца 2026-09-19):
// просим у браузера persistent storage, чтобы IndexedDB-кэш вложений не
// выселялся под давлением диска. Best-effort, без промпта в новых браузерах.
void requestPersistentStorage();

// Create a new router instance with scroll restoration.
// basepath: sub-path deployments (VITE_BASE_PATH=/zerochat/) get their
// prefix wired into the router so SPA routes resolve under it.
const router = createRouter({
  routeTree,
  basepath: BASE_PATH,
  scrollRestoration: true,
});

// Register the router instance for type safety
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
    <ToastContainer />
  </React.StrictMode>
);
