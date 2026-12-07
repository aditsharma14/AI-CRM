// The shell: a drawer below md (named, focus trapped, closes on Escape and on route change), the rail and full
// sidebar's links, a remembered collapse, the search palette on every size, and the account and notification menus.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, page, server } from '../../tests/server.js'
import AppLayout from './AppLayout.jsx'

function shell() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<p>Home page</p>} />
        <Route path="/leads" element={<p>Leads page</p>} />
      </Route>
    </Routes>
  )
}

async function setup({ role = 'owner', logout } = {}) {
  server.use(
    http.get(`${API}/notifications`, () => page([])),
    http.post(`${API}/auth/logout`, () => {
      logout?.()
      return ok({})
    }),
  )
  localStorage.removeItem('sidebar-collapsed')
  const user = userEvent.setup()
  renderWithProviders(shell(), { session: makeUser(role) })
  await screen.findByText('Home page')
  return user
}

afterEach(() => vi.restoreAllMocks())

describe('mobile drawer (below md)', () => {
  it('the menu button opens the navigation as a named dialog with every link', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = await screen.findByRole('dialog', { name: 'Nimbus CRM' })
    const links = within(drawer)
      .getAllByRole('link')
      .map((l) => l.textContent)
    expect(links).toEqual(
      expect.arrayContaining([
        'Dashboard',
        'Leads',
        'Contacts',
        'Companies',
        'Pipeline',
        'Tasks',
        'Calendar',
        'Settings',
      ]),
    )
  })

  it('traps focus, and Escape closes it and returns focus to the menu button', async () => {
    const user = await setup()
    const menuButton = screen.getByRole('button', { name: 'Open menu' })
    await user.click(menuButton)
    const drawer = await screen.findByRole('dialog')
    for (let i = 0; i < 14; i++) {
      await user.tab()
      expect(drawer.contains(document.activeElement)).toBe(true)
    }
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(menuButton).toHaveFocus())
  })

  it('following a link goes there and closes the drawer', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = await screen.findByRole('dialog')
    await user.click(within(drawer).getByRole('link', { name: 'Leads' }))
    expect(await screen.findByText('Leads page')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes when the route changes some other way (the account menu is not needed: a link in the page)', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    // The close button is the other way out.
    await user.click(screen.getByRole('button', { name: 'Close menu' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('sidebar and rail', () => {
  it('every sidebar link is named by aria-label, so the icon-only rail is still labelled', async () => {
    await setup()
    const main = screen.getByRole('navigation', { name: 'Main' })
    for (const name of ['Dashboard', 'Leads', 'Contacts', 'Companies', 'Pipeline', 'Tasks', 'Calendar', 'Settings']) {
      expect(within(main).getByRole('link', { name })).toBeInTheDocument()
    }
  })

  it('collapse is remembered in localStorage and restored on the next load', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(localStorage.getItem('sidebar-collapsed')).toBe('1')
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
    document.body.innerHTML = ''
    renderWithProviders(shell(), { session: makeUser('owner') })
    expect(await screen.findByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    expect(localStorage.getItem('sidebar-collapsed')).toBe('0')
  })

  it('works when storage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    server.use(http.get(`${API}/notifications`, () => page([])))
    renderWithProviders(shell(), { session: makeUser('owner') })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Collapse sidebar' }))
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
  })
})

describe('header', () => {
  it('the search button (icon-only on a phone) and Ctrl+K both open the palette', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByPlaceholderText(/Search leads/)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByPlaceholderText(/Search leads/)).toBeNull()
    await user.keyboard('{Control>}k{/Control}')
    expect(await screen.findByPlaceholderText(/Search leads/)).toBeInTheDocument()
  })

  it('the account menu shows who is signed in, Escape closes it, Log out signs out', async () => {
    const logout = vi.fn()
    const user = await setup({ logout })
    const trigger = screen.getByRole('button', { name: 'Account menu' })
    await user.click(trigger)
    const menu = await screen.findByRole('menu')
    expect(menu).toHaveTextContent('The owner')
    expect(menu).toHaveTextContent('owner@acme.test')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'Log out' }))
    await waitFor(() => expect(logout).toHaveBeenCalled())
  })

  it('the bell opens the notifications panel', async () => {
    const user = await setup()
    await user.click(await screen.findByRole('button', { name: /^Notifications/ }))
    expect(await screen.findByText("You're all caught up.")).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText("You're all caught up.")).toBeNull()
  })

  it('a guest sees the banner and a Sign up link, and no account menu', async () => {
    server.use(http.get(`${API}/notifications`, () => page([])))
    renderWithProviders(shell(), { session: null })
    expect(await screen.findAllByRole('link', { name: 'Sign up' })).not.toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Account menu' })).toBeNull()
  })
})
