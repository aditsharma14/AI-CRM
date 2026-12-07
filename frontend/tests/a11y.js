// @ts-check
// For a test that expects an accessibility warning from ui/a11y.js: returns the messages and clears them, so
// setup.js doesn't fail the test for them.
import { a11yErrors } from './setup.js'

export function takeA11yErrors() {
  return a11yErrors.splice(0)
}
