// @ts-check
// A seeded random source for the demo data: the same seed always gives the same sequence, so every run of the seed makes
// the same names, values and statuses (only the dates move, because they count back from "now").

/**
 * mulberry32: a small, fast generator with a 32-bit state.
 * @param {number} seed
 * @returns {() => number} Floats in [0, 1).
 */
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * @template T
 * @param {() => number} r
 * @param {readonly T[]} list
 * @returns {T}
 */
export const pick = (r, list) => /** @type {T} */ (list[Math.floor(r() * list.length)])

/**
 * @param {() => number} r
 * @param {number} min
 * @param {number} max Inclusive.
 * @returns {number}
 */
export const int = (r, min, max) => min + Math.floor(r() * (max - min + 1))

/**
 * A value from a list of `[value, weight]` pairs.
 * @template T
 * @param {() => number} r
 * @param {readonly (readonly [T, number])[]} entries
 * @returns {T}
 */
export function weighted(r, entries) {
  const total = entries.reduce((sum, [, w]) => sum + w, 0)
  let at = r() * total
  for (const [value, w] of entries) {
    at -= w
    if (at < 0) return value
  }
  return /** @type {T} */ (entries[entries.length - 1]?.[0])
}

/**
 * Exactly `counts[i]` copies of `values[i]`, shuffled: for fixed shares (so every status and stage is present).
 * @template T
 * @param {() => number} r
 * @param {readonly (readonly [T, number])[]} counts
 * @returns {T[]}
 */
export function allocate(r, counts) {
  const out = counts.flatMap(([value, n]) => Array.from({ length: n }, () => value))
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    const a = /** @type {T} */ (out[i])
    out[i] = /** @type {T} */ (out[j])
    out[j] = a
  }
  return out
}
