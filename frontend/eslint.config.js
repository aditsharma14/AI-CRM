import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettier from 'eslint-config-prettier/flat'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import globals from 'globals'

export default defineConfig([
  globalIgnores(['dist', 'dist-ladle', 'coverage', 'playwright-report', 'test-results']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [js.configs.recommended, reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
    },
  },
  {
    // Test helpers, specs and tool configs run in Node (vitest, Playwright).
    files: ['tests/**', 'e2e/**', 'e2e-demo/**', 'e2e-visual/**', '*.config.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    // Helpers export plain functions next to components; Fast Refresh doesn't apply.
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    // A function longer than this is two functions. The longest page components are near it today; the three demo
    // closures are far past it and capped at their current length, so they can shrink and not grow.
    files: ['src/**/*.{js,jsx}'],
    ignores: ['src/**/*.test.{js,jsx}', 'src/**/*.stories.{js,jsx}'],
    rules: { 'max-lines-per-function': ['error', { max: 250, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/demo/handlers.js'],
    rules: { 'max-lines-per-function': ['error', { max: 877, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/demo/chat.js'],
    rules: { 'max-lines-per-function': ['error', { max: 296, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/demo/integrations.js'],
    rules: { 'max-lines-per-function': ['error', { max: 317, skipBlankLines: true, skipComments: true }] },
  },
  // Last: turns off stylistic rules that Prettier owns.
  prettier,
])
