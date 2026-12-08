// @ts-check
// Touch targets on a phone: below md every button, link and form control is at least 44 x 44 CSS px (the size iOS and
// Android both give, WCAG 2.5.5 level AAA), measured in the browser. Used by e2e-demo/touch-targets.spec.js (pages with
// data, as a manager) and e2e/touch-targets.spec.js (the owner-only Settings rows). Desktop (md and up) is not checked:
// those sizes are meant to be tighter.
//
// A control that is smaller must match an entry in EXCEPTIONS, each with the reason; an entry that no run matched fails
// the run, so the list can't go stale.
import { expect } from '@playwright/test'

export const MIN = 44

/** @typedef {{ page: string, tag: string, role: string | null, name: string, w: number, h: number, inline: boolean }} Control */

/**
 * Controls that may stay smaller than 44 px, and why. `match` gets a description of the control.
 * @type {{ why: string, match: (c: Control) => boolean }[]}
 */
export const EXCEPTIONS = [
  {
    why: 'A link inside a sentence: the target is the words, and WCAG 2.5.8 exempts inline links. Raising it would break the line.',
    match: (c) => c.tag === 'a' && c.inline,
  },
]

const CONTROLS = [
  'a[href]',
  'button',
  'input:not([type=hidden])',
  'select',
  'textarea',
  '[role=button]',
  '[role=tab]',
  '[role=menuitem]',
  '[role=option]',
  '[role=switch]',
  '[role=checkbox]',
  '[role=combobox]',
].join(',')

/**
 * Every visible control under `rootSelector` smaller than 44 px in either direction. A checkbox or radio is measured by
 * its label when it has one (the label is what a finger hits).
 * @param {import('@playwright/test').Page} page
 * @param {string} label where this was measured, for the failure message
 * @param {string} rootSelector
 * @returns {Promise<{ small: Control[], total: number }>}
 */
async function measure(page, label, rootSelector) {
  return page.evaluate(
    ({ label, rootSelector, CONTROLS, MIN }) => {
      const root = document.querySelector(rootSelector)
      // A root that matches nothing would "pass" by measuring nothing.
      if (!root) throw new Error(`touch targets: nothing matches "${rootSelector}" (${label})`)
      /** @type {any[]} */
      const small = []
      let total = 0
      for (const el of root.querySelectorAll(CONTROLS)) {
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.display === 'none') continue
        // Visually hidden helpers (a skip link, a screen-reader label) aren't touched.
        const own = el.getBoundingClientRect()
        if (own.width <= 1 || own.height <= 1) continue
        // Under an inert or aria-hidden ancestor (the page behind a modal) nothing can be touched.
        if (el.closest('[inert], [aria-hidden=true]')) continue
        let rect = own
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          const wrap = el.closest('label')
          if (wrap) rect = wrap.getBoundingClientRect()
        }
        total++
        if (rect.width >= MIN - 0.5 && rect.height >= MIN - 0.5) continue
        small.push({
          page: label,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role'),
          name: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 28),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          // Inline: a link that sits in running text, not one that is a block or a flex item of its own.
          inline: el.tagName === 'A' && style.display === 'inline',
        })
      }
      return { small, total }
    },
    { label, rootSelector, CONTROLS, MIN },
  )
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ checkExceptionsUsed?: boolean }} [options] A spec that covers only part of the app can't use every exception.
 */
export function touchTargets(page, { checkExceptionsUsed = true } = {}) {
  /** @type {Map<string, number>} */
  const offenders = new Map()
  const used = new Set()
  let total = 0

  return {
    /**
     * Measure what is on screen (or under `rootSelector`) and keep what no exception covers.
     * @param {string} label
     * @param {string} [rootSelector]
     */
    async check(label, rootSelector = 'body') {
      // Overlays scale in (0.97 to 1); mid-animation a 44 px box measures 43. Reduced motion ends the animations.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('status', { name: 'Loading page' })).toHaveCount(0)
      const found = await measure(page, label, rootSelector)
      total += found.total
      for (const c of found.small) {
        const exception = EXCEPTIONS.findIndex((e) => e.match(c))
        if (exception >= 0) {
          used.add(exception)
          continue
        }
        // One line per kind of control: a row's menu button repeats once per record.
        const name = c.name.replace(/^(Actions for |Delete |Remove |Role for |Label for stage ).*/, '$1...')
        const key = `${c.page} | ${c.tag}${c.role ? `[${c.role}]` : ''} "${name}" ${c.w}x${c.h}`
        offenders.set(key, (offenders.get(key) ?? 0) + 1)
      }
    },
    /** Fail with every offender, then with any exception nothing used. */
    report() {
      const lines = [...offenders].map(([what, n]) => `  ${what}${n > 1 ? `  (x${n})` : ''}`)
      expect(
        lines,
        `${lines.length} kinds of control under ${MIN} px (of ${total} measured)\n${lines.join('\n')}\n`,
      ).toEqual([])
      if (checkExceptionsUsed) {
        EXCEPTIONS.forEach((e, i) => expect(used.has(i), `unused exception: ${e.why}`).toBe(true))
      }
    },
  }
}
