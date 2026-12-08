// Global teardown of `npm run e2e`: API 5055, its control port 5056, the AI service 5057 and Vite 5175.
import { freePorts } from './free-ports-teardown.mjs'

export default function globalTeardown() {
  freePorts([5055, 5056, 5057, 5175])
}
