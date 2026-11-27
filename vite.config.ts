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
      globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
      navigateFallback: 'index.html',
      skipWaiting: true,
      clientsClaim: true,
    },
  })],
  build: { target: ['es2020', 'safari15'] },
  preview: { host: true, allowedHosts: true },
  server: { host: true, allowedHosts: true },
});
