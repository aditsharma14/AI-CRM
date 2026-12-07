// @ts-check
// @vitest-environment node
// The design tokens' contract: both themes define the same colors, and every text/surface pair meets WCAG AA.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import tailwindConfig from '../../tailwind.config.js'

const css = readFileSync(fileURLToPath(new URL('../styles/tokens.css', import.meta.url)), 'utf8')

/** @param {string} selector @returns {Record<string, [number, number, number]>} */
function colorsOf(selector) {
  /** @type {Record<string, [number, number, number]>} */
  const out = {}
  const block = new RegExp(String.raw`(?:^|\n)\s*${selector.replace('.', String.raw`\.`)}\s*\{([^}]*)\}`, 'g')
  for (const [, body = ''] of css.matchAll(block)) {
    for (const [, name = '', r = '0', g = '0', b = '0'] of body.matchAll(/--c-([\w-]+):\s*(\d+) (\d+) (\d+);/g)) {
      out[name] = [Number(r), Number(g), Number(b)]
    }
  }
  return out
}

const THEMES = { light: colorsOf(':root'), dark: colorsOf('.dark') }

/** @typedef {[number, number, number]} Rgb */

/** @param {Rgb} rgb */
function luminance([r, g, b]) {
  /** @param {number} v */
  const lin = (v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two colors. @param {Rgb} a @param {Rgb} b */
function ratio(a, b) {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** `fg` at `alpha` over `bg`: what a `bg-success/10` tint looks like on a surface. @param {Rgb} fg @param {number} alpha @param {Rgb} bg @returns {Rgb} */
function over([r, g, b], alpha, [br, bg, bb]) {
  const mix = (/** @type {number} */ f, /** @type {number} */ back) => Math.round(f * alpha + back * (1 - alpha))
  return [mix(r, br), mix(g, bg), mix(b, bb)]
}

/** @param {'light'|'dark'} theme @param {string} name @returns {[number, number, number]} */
function token(theme, name) {
  const value = THEMES[theme][name]
  if (!value) throw new Error(`token --c-${name} is missing in ${theme}`)
  return value
}

describe('tokens: parity', () => {
  it('defines the same colors in light and dark', () => {
    expect(Object.keys(THEMES.dark).sort()).toEqual(Object.keys(THEMES.light).sort())
    expect(Object.keys(THEMES.light).length).toBeGreaterThan(15)
  })
})

describe.each(/** @type {const} */ (['light', 'dark']))('tokens: contrast (%s)', (theme) => {
  const SURFACES = ['background', 'surface', 'card']
  const TEXTS = ['text', 'muted', 'secondary', 'primary', 'accent', 'success', 'warning', 'danger']
  const AA = 4.5

  it.each(SURFACES.flatMap((s) => TEXTS.map((t) => [t, s])))('%s text on %s is at least 4.5:1', (text, surface) => {
    expect(ratio(token(theme, text ?? ''), token(theme, surface ?? ''))).toBeGreaterThanOrEqual(AA)
  })

  it.each(['primary', 'accent', 'success', 'warning', 'danger'])('%s-fg on its fill is at least 4.5:1', (fill) => {
    expect(ratio(token(theme, `${fill}-fg`), token(theme, fill))).toBeGreaterThanOrEqual(AA)
  })

  it.each(['primary', 'accent', 'success', 'warning', 'danger'])(
    '%s text on its 10% tint over a card is at least 4.5:1',
    (name) => {
      const tint = over(token(theme, name), 0.1, token(theme, 'card'))
      expect(ratio(token(theme, name), tint)).toBeGreaterThanOrEqual(AA)
    },
  )

  it('primary on primary-50 and accent on accent-50 are at least 4.5:1', () => {
    expect(ratio(token(theme, 'primary'), token(theme, 'primary-50'))).toBeGreaterThanOrEqual(AA)
    expect(ratio(token(theme, 'accent'), token(theme, 'accent-50'))).toBeGreaterThanOrEqual(AA)
  })

  it.each(SURFACES)('the focus ring is visible (3:1) on %s', (surface) => {
    expect(ratio(token(theme, 'ring'), token(theme, surface))).toBeGreaterThanOrEqual(3)
  })

  it.each(SURFACES)('the input border (border-strong) is at least 3:1 on %s', (surface) => {
    expect(ratio(token(theme, 'border-strong'), token(theme, surface))).toBeGreaterThanOrEqual(3)
  })
})

describe('tailwind.config.js uses the tokens', () => {
  // Boundary cast: Tailwind's config type is a recursive union; this file only reads color roles.
  const colors = /** @type {Record<string, string | Record<string, string>>} */ (
    /** @type {unknown} */ (tailwindConfig.theme?.extend?.colors)
  )

  it('maps every color role to a --c-* variable that both themes define (no raw colors)', () => {
    const used = new Set()
    for (const [role, value] of Object.entries(colors)) {
      const entries = typeof value === 'string' ? { DEFAULT: value } : value
      for (const [key, v] of Object.entries(entries)) {
        // `dark` is the legacy alias for the `dark:` variant (see tailwind.config.js); everything else is a token.
        if (key === 'dark') continue
        const name = /var\(--c-([\w-]+)\)/.exec(v)?.[1]
        expect(name, `${role}.${key} = ${v}`).toBeTruthy()
        used.add(name)
      }
    }
    for (const name of used) {
      expect(THEMES.light[/** @type {string} */ (name)], `--c-${name} in light`).toBeDefined()
      expect(THEMES.dark[/** @type {string} */ (name)], `--c-${name} in dark`).toBeDefined()
    }
  })
})
