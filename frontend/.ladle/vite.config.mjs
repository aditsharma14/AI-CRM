// Ladle's own Vite config (not the app's: no proxy, no demo plugin, no chunk groups). Ladle runs its own Vite and React
// plugin, so none is added here; Tailwind and PostCSS come from postcss.config.js and tailwind.config.js in the project
// root, as in the app.
import { defineConfig } from 'vite'

export default defineConfig({})
