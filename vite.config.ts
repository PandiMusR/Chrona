import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

function normalizeBasePath(value: string | undefined) {
  const trimmed = value?.trim()
  if (!trimmed) return '/'
  if (trimmed === './') return './'
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

const base = normalizeBasePath(process.env.VITE_BASE_PATH)

export default defineConfig({
  base,
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'codemirror-core', test: /[\\/]@codemirror[\\/](?:view|state)[\\/]/ }],
        },
      },
    },
  },
  plugins: [
    react(),
    tailwind(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Chrona',
        short_name: 'Chrona',
        description: 'Private diary and daily progress notes.',
        id: base,
        start_url: base,
        scope: base,
        display: 'standalone',
        theme_color: '#FAF9F6',
        background_color: '#FAF9F6',
        icons: [
          { src: `${base}chrona-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `${base}chrona-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: `${base}chrona-maskable.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/\/api\//, /\/(?:login|logout)(?:\?|$)/],
        globPatterns: ['**/*.{js,css,html,png,webmanifest,wasm}'],
        globIgnores: ['**/pdf-preview-*.js', '**/pdf.worker.min-*.mjs', '**/pdf.min-*.js'],
        runtimeCaching: [{
          urlPattern: /\/assets\/(?:pdf-preview-|pdf\.worker\.min-|pdf\.min-).+\.(?:js|mjs)$/,
          handler: 'CacheFirst',
          options: {
            cacheName: 'chrona-pdf-assets',
            expiration: { maxEntries: 8, maxAgeSeconds: 30 * 24 * 60 * 60 },
            cacheableResponse: { statuses: [200] },
          },
        }],
      },
    }),
  ],
})
