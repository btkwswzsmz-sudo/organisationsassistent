import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Organisationsassistent',
        short_name: 'Orga',
        description: 'Persönlicher Organisationsassistent für Vorgänge, Aufgaben und Wiedervorlagen',
        lang: 'de',
        start_url: '/',
        display: 'standalone',
        background_color: '#f6f7f9',
        theme_color: '#1f3a5f',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        // API-Antworten werden bewusst nicht offline zwischengespeichert (vertrauliche Daten, Konsistenz).
        navigateFallbackDenylist: [/^\/api\//, /^\/kalender\//],
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        globIgnores: ['push-sw.js'],
        // Push-Empfang (neutraler Text) – siehe public/push-sw.js
        importScripts: ['push-sw.js'],
      },
    }),
  ],
  server: {
    proxy: { '/api': 'http://localhost:3000' },
  },
});
