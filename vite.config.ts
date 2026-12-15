import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/icu-chart/',
  plugins: [react(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icon-180.png', 'favicon.ico', 'favicon.svg', 'favicon-32.png', 'icon-maskable-512.png'],
    manifest: { name: 'Лист ОРИТ', short_name: 'ОРИТ', lang: 'ru', display: 'standalone',
      background_color: '#f5f5f7', theme_color: '#f5f5f7', start_url: './', scope: './',
      icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] },
    workbox: {
      importScripts: ['push-sw.js'],
      globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
      // Модели распознавания анализов (~35 МБ) не в precache: кэшируются при первом использовании.
      globIgnores: ['**/ocr-paddle/**'],
      navigateFallback: 'index.html',
      navigateFallbackDenylist: [/\/ocr-paddle\//],
      runtimeCaching: [{
        urlPattern: ({ url }) => url.pathname.includes('/ocr-paddle/'),
        handler: 'CacheFirst',
        options: { cacheName: 'ocr-paddle', expiration: { maxEntries: 8, maxAgeSeconds: 60 * 60 * 24 * 30 }, cacheableResponse: { statuses: [0, 200] } },
      }],
      skipWaiting: true,
      clientsClaim: true,
    },
  })],
  // onnxruntime-web: не вшивать 29 MB jsep.wasm в бандл, wasm берём из /ocr-paddle/.
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm'] },
  build: { target: ['es2020', 'safari15'] },
  preview: { host: true, allowedHosts: true },
  server: { host: true, allowedHosts: true },
});
