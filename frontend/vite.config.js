import { copyFileSync } from 'node:fs'
import { join } from 'node:path'

import react from '@vitejs/plugin-react'
import { msw } from 'msw/vite'
import { visualizer } from 'rollup-plugin-visualizer'
import { defineConfig } from 'vite'

import { STATIC_ROUTES } from './scripts/pages-routes.mjs'

// VITE_DEMO=true builds the GitHub Pages demo: served under /AI-CRM/, the API answered in the browser by MSW
// (src/demo/), and copies of index.html so a reload of /AI-CRM/deals still loads the app.
const demo = process.env.VITE_DEMO === 'true'
// ANALYZE=1 npm run build writes a treemap of the bundle (sizes per module, raw and gzip) to dist/stats.html, and the
// same data as dist/stats.json for scripts/bundle-report.mjs.
const analyze = process.env.ANALYZE === '1'

/**
 * GitHub Pages serves deals.html at /deals with status 200, and 404.html (status 404) for any other unknown path. So
 * each route without a parameter gets its own copy, and 404.html catches the rest (/leads/:id); either way the app's
 * router then reads the URL.
 */
const spaFallback = {
  name: 'pages-spa-fallback',
  apply: 'build',
  writeBundle({ dir }) {
    for (const name of ['404', ...STATIC_ROUTES]) copyFileSync(join(dir, 'index.html'), join(dir, `${name}.html`))
  },
}

// https://vite.dev/config/
export default defineConfig({
  base: demo ? '/AI-CRM/' : '/',
  // Always a literal, so `import.meta.env.VITE_DEMO === 'true'` folds to false in a normal build and the demo is
  // tree-shaken out.
  define: { 'import.meta.env.VITE_DEMO': JSON.stringify(demo ? 'true' : 'false') },
  // worker-only: emits mockServiceWorker.js, and only in the demo build, where this plugin is present at all.
  plugins: [
    react(),
    ...(demo ? [msw({ mode: 'worker-only' }), spaFallback] : []),
    ...(analyze
      ? [
          visualizer({ filename: 'dist/stats.html', gzipSize: true, template: 'treemap' }),
          visualizer({ filename: 'dist/stats.json', gzipSize: true, template: 'raw-data' }),
        ]
      : []),
  ],
  // dist/.vite/manifest.json: which chunk is the entry and what it imports (scripts/bundle-report.mjs, the CI budget).
  build: {
    manifest: true,
    // The polyfill only matters to browsers that cannot preload modules, where the app still works (a preload is a hint).
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: {
        // Libraries in their own chunks: they change far less often than the app, so a deploy keeps them cached.
        codeSplitting: {
          groups: [
            // [\\/]: module ids use backslashes on Windows.
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/ },
            {
              name: 'ui-radix',
              test: /node_modules[\\/](@radix-ui|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce|@floating-ui)[\\/]/,
            },
            // The kit's Radix-free primitives in one chunk: left to the splitter, each one the lazy pages share gets a
            // chunk of its own, and every chunk is a line in the entry's preload map (the entry is near its budget).
            {
              name: 'ui-base',
              test: /src[\\/]components[\\/]ui[\\/](Avatar|Badge|Button|Card|Checkbox|EmptyState|Input|Loader|PageHeader|Select|Skeleton|Switch|Textarea|a11y|field-classes|useReturnFocus)\.jsx?$/,
            },
            { name: 'query', test: /node_modules[\\/]@tanstack[\\/]/ },
            { name: 'forms', test: /node_modules[\\/](zod|react-hook-form|@hookform)[\\/]/ },
            // Only the Pipeline board imports it. Left to 'vendor' it joins the first load (the bundle budget caught it).
            { name: 'dnd', test: /node_modules[\\/]@dnd-kit[\\/]/ },
            { name: 'vendor', test: /node_modules[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      // dev-only convenience: the client always calls same-origin '/api/v1',
      // so it behaves identically to the reverse-proxied production setup.
      '/api': {
        // VITE_PROXY_TARGET lets Playwright point the dev server at its own
        // throwaway API (see playwright.config.js); the client never sees it.
        target: process.env.VITE_PROXY_TARGET ?? 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
})
