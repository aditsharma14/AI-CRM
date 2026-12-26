// Stryker for one file of mutation-targets.json at a time (scripts/mutation-file.mjs). The same settings as stryker.config.mjs
// but with no total threshold: each of these files is held by its own floor in scripts/ci/mutation-floors.json instead, which
// `npm run mutation:floors -- --present` checks after the run. The incremental file is per target, set by the script.
import base from './stryker.config.mjs'

export default {
  ...base,
  mutate: [],
  thresholds: { high: 95, low: 90, break: null },
}
