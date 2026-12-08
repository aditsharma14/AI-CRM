// Global teardown of `npm run e2e:demo`: the Pages-like static server on 4176.
import { freePorts } from './free-ports-teardown.mjs'

export default function globalTeardown() {
  freePorts([4176])
}
