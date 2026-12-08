// GlobalSearch's Escape key always calls the current onClose and clears the query (#12: it used to keep the one from when it opened).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, server } from '../../tests/server.js'
import GlobalSearch from './GlobalSearch.jsx'

const PLACEHOLDER = 'Search leads, contacts, companies, deals…'

function serveSearch() {
  server.use(http.get(`${API}/search`, () => ok({ leads: [], contacts: [], companies: [], deals: [] })))
}

/** Stays open; each render hands GlobalSearch a new onClose that records which version it is. */
function NewCallbackEachRender({ calls }) {
  const [version, setVersion] = useState(1)
  return (
    <>
      <button type="button" onClick={() => setVersion((v) => v + 1)}>
        Bump
      </button>
      <GlobalSearch isOpen onClose={() => calls.push(version)} />
    </>
  )
}

/** Opens and closes like AppLayout does. */
function Palette() {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        Open search
      </button>
      <GlobalSearch isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  )
}

describe('GlobalSearch Escape', () => {
  it('calls the onClose from the latest render, not the one it opened with', async () => {
    serveSearch()
    const calls = []
    const user = userEvent.setup()
    renderWithProviders(<NewCallbackEachRender calls={calls} />, { session: makeUser('member') })
    await screen.findByPlaceholderText(PLACEHOLDER)

    await user.click(screen.getByRole('button', { name: 'Bump' }))
    await user.click(screen.getByRole('button', { name: 'Bump' }))
    await user.keyboard('{Escape}')

    expect(calls).toEqual([3])
  })

  it('closes after the query has changed, and opens blank next time', async () => {
    serveSearch()
    const user = userEvent.setup()
    renderWithProviders(<Palette />, { session: makeUser('member') })

    await user.click(await screen.findByRole('button', { name: 'Open search' }))
    await user.type(await screen.findByPlaceholderText(PLACEHOLDER), 'acme')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull())

    await user.click(screen.getByRole('button', { name: 'Open search' }))
    expect(await screen.findByPlaceholderText(PLACEHOLDER)).toHaveValue('')
  })
})

describe('GlobalSearch as a dialog', () => {
  async function open() {
    serveSearch()
    const user = userEvent.setup()
    renderWithProviders(<Palette />, { session: makeUser('member') })
    await user.click(await screen.findByRole('button', { name: 'Open search' }))
    const input = await screen.findByPlaceholderText(PLACEHOLDER)
    // The focus move after opening is deferred (setTimeout 0).
    await waitFor(() => expect(input).toHaveFocus())
    return { user, input }
  }

  it('is a modal dialog named Search', async () => {
    await open()
    const dialog = screen.getByRole('dialog', { name: 'Search' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toContainElement(screen.getByPlaceholderText(PLACEHOLDER))
  })

  it('keeps Tab inside: from the last control to the first, and Shift+Tab back', async () => {
    const { user, input } = await open()
    const dialog = screen.getByRole('dialog', { name: 'Search' })
    const buttons = within(dialog).getAllByRole('button')
    const last = buttons[buttons.length - 1]

    last.focus()
    await user.tab()
    expect(input).toHaveFocus()

    await user.tab({ shift: true })
    expect(last).toHaveFocus()
  })

  it('returns focus to what opened it, on Escape and on a backdrop click', async () => {
    const { user } = await open()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Open search' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Open search' }))
    await screen.findByRole('dialog', { name: 'Search' })
    await user.click(document.querySelector('.z-overlay'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Open search' })).toHaveFocus()
  })
})
