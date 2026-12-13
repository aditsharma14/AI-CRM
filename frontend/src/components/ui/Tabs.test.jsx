// Tabs: tablist/tab roles, aria-selected, arrow keys move between tabs.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { Tabs } from './Tabs.jsx'

function Harness() {
  const [active, setActive] = useState('a')
  return (
    <Tabs
      active={active}
      onChange={setActive}
      tabs={[
        { key: 'a', label: 'Profile', content: <p>profile panel</p> },
        { key: 'b', label: 'Team', content: <p>team panel</p> },
        { key: 'c', label: 'Pipeline', content: <p>pipeline panel</p> },
      ]}
    />
  )
}

describe('Tabs', () => {
  it('is a tablist with the active tab selected and its panel shown', () => {
    render(<Harness />)
    expect(screen.getByRole('tablist')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Team' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('profile panel')
  })

  it('arrow keys move to the next tab (and wrap), Home and End jump', async () => {
    render(<Harness />)
    await userEvent.tab()
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Team' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('team panel')
    await userEvent.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Pipeline' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Profile' })).toHaveAttribute('aria-selected', 'true')
  })

  it('clicking a tab selects it', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('tab', { name: 'Pipeline' }))
    expect(screen.getByRole('tabpanel')).toHaveTextContent('pipeline panel')
  })

  // Found by the axe scan in e2e/accessibility.spec.js: aria-valid-attr-value (critical) on a tab whose panel was not in the page.
  it('never points aria-controls at a panel that is not in the page', () => {
    const { rerender } = render(<Harness />)
    for (const tab of screen.getAllByRole('tab')) {
      const id = tab.getAttribute('aria-controls')
      if (id) expect(document.getElementById(id), `${tab.textContent} -> ${id}`).not.toBeNull()
    }
    // Without `content` the caller renders the panel itself: nothing here can be controlled.
    rerender(
      <Tabs
        active="a"
        onChange={() => {}}
        tabs={[
          { key: 'a', label: 'Overview' },
          { key: 'b', label: 'Other' },
        ]}
      />,
    )
    for (const tab of screen.getAllByRole('tab')) expect(tab, tab.textContent).not.toHaveAttribute('aria-controls')
  })
})
