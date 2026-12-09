// The component workshop (Ladle, .ladle/): every kit component has a stories file, and every story renders without
// errors in both themes. A console.error (an [a11y] report, a React warning) fails the test (tests/setup.js).
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

const storyFiles = import.meta.glob('./*.stories.jsx', { eager: true })
const components = import.meta.glob(['./[A-Z]*.jsx', '!./*.stories.jsx', '!./*.test.jsx'])

describe('component workshop', () => {
  it('has a stories file for every component in components/ui', () => {
    const missing = Object.keys(components)
      .map((path) => path.replace('./', '').replace('.jsx', ''))
      .filter((name) => !(`./${name}.stories.jsx` in storyFiles))
    expect(missing).toEqual([])
  })

  afterEach(() => {
    cleanup()
    document.documentElement.classList.remove('dark')
  })

  for (const [path, mod] of Object.entries(storyFiles)) {
    const { default: meta, ...stories } = mod
    describe(meta.title, () => {
      it('has at least one story', () => expect(Object.keys(stories).length).toBeGreaterThan(0))
      for (const [name, Story] of Object.entries(stories)) {
        for (const theme of ['light', 'dark']) {
          it(`${name} renders in the ${theme} theme (${path})`, () => {
            document.documentElement.classList.toggle('dark', theme === 'dark')
            const { container } = render(<Story />)
            // Rendered something (an icon-only story has no text; an open dialog lives in a portal, not the container).
            expect(
              container.querySelectorAll('*').length + document.body.querySelectorAll('[role=dialog]').length,
            ).toBeGreaterThan(0)
          })
        }
      }
    })
  }
})
