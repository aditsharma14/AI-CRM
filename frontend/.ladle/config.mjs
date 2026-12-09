// Ladle: the component workshop for src/components/ui (one story file per component, next to it). `npm run ladle` serves
// it on :61000; `npm run ladle:build` writes the static site to dist-ladle/ (CI builds it on every push).
/** @type {import('@ladle/react').UserConfig} */
export default {
  stories: 'src/components/ui/**/*.stories.jsx',
  outDir: 'dist-ladle',
  viteConfig: '.ladle/vite.config.mjs',
  addons: {
    // The widths the app is designed for: a phone (360), the md rail (768) and a desktop (1280).
    width: { enabled: true, options: { mobile: 360, tablet: 768, desktop: 1280 }, defaultState: 0 },
    theme: { enabled: true, defaultState: 'light' },
  },
}
