// The overlays chunk is requested after first paint (when idle) and the moment anyone reaches for a trigger.
import { fireEvent, screen } from '@testing-library/react'
import { http } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, page, server } from '../../tests/server.js'
import AppLayout from './AppLayout.jsx'

const calls = vi.hoisted(() => ({ preload: vi.fn(), idle: vi.fn(), cancelIdle: vi.fn() }))

vi.mock('./preloadOverlays.js', async () => {
  const overlays = await vi.importActual('./ShellOverlays.jsx')
  return {
    preloadOverlays: () => {
      calls.preload()
      return Promise.resolve(overlays)
    },
    preloadOnIdle: () => {
      calls.idle()
      return calls.cancelIdle
    },
  }
})

async function setup() {
  server.use(http.get(`${API}/notifications`, () => page([])))
  const view = renderWithProviders(
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<p>Home page</p>} />
      </Route>
    </Routes>,
    { session: makeUser('owner') },
  )
  await screen.findByText('Home page')
  await screen.findByRole('button', { name: 'Account menu' })
  return view
}

describe('preloading the overlays chunk', () => {
  it('schedules a preload for when the browser is idle, and cancels it on unmount', async () => {
    calls.idle.mockClear()
    calls.cancelIdle.mockClear()
    const view = await setup()
    expect(calls.idle).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(calls.cancelIdle).toHaveBeenCalledTimes(1)
  })

  const TRIGGERS = [
    ['the menu button', () => screen.getByRole('button', { name: 'Open menu' })],
    ['the account menu', () => screen.getByRole('button', { name: 'Account menu' })],
    ['the notifications bell', () => screen.getByRole('button', { name: /^Notifications/ })],
  ]
  const EVENTS = [
    ['pointer enters', (el) => fireEvent.pointerEnter(el)],
    ['a touch starts', (el) => fireEvent.touchStart(el)],
    ['it gets focus', (el) => fireEvent.focus(el)],
  ]

  for (const [triggerName, find] of TRIGGERS) {
    for (const [eventName, fire] of EVENTS) {
      it(`requests the chunk when ${eventName} on ${triggerName}`, async () => {
        await setup()
        calls.preload.mockClear()
        fire(find())
        expect(calls.preload).toHaveBeenCalled()
      })
    }
  }
})
