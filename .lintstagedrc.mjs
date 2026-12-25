// Pre-commit gate (see .husky/pre-commit). Any failing command blocks the commit.
// Each package is linted with its own ESLint and config; typecheck covers the whole package.
const quote = (files) => files.map((file) => JSON.stringify(file)).join(' ')

export default {
  'backend/**/*.js': (files) => [
    `backend/node_modules/.bin/eslint --max-warnings 0 --fix ${quote(files)}`,
    'node scripts/typecheck.mjs backend',
  ],
  'frontend/**/*.{js,jsx}': (files) => [
    `frontend/node_modules/.bin/eslint --max-warnings 0 --fix ${quote(files)}`,
    'node scripts/typecheck.mjs frontend',
  ],
  'AI/**/*.py': (files) => [
    `node scripts/ruff.mjs check --fix ${quote(files)}`,
    `node scripts/ruff.mjs format ${quote(files)}`,
  ],
  // A function returns one command, so the docs check runs once per commit, and only when a .md file is staged.
  '**/*.md': () => 'node scripts/ci/check-doc-links.mjs',
  // Saved test output loses anything that looks like a secret before it is formatted and scanned.
  'docs/evidence/**/*': (files) => `node scripts/redact-secrets.mjs ${quote(files)}`,
  '*': 'node_modules/.bin/prettier --write --ignore-unknown',
  // Last, so it sees the files as the earlier steps left them. Fails when Docker is not running.
  '**/*': (files) => `node scripts/secret-scan.mjs ${quote(files)}`,
}
