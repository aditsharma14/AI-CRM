// DataTable: a table from md up (sticky header and first column, sorting), a list of cards below it (primary field,
// key fields, a menu of actions); skeleton rows while loading; an empty state with a first action; both pagers.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DataTable } from './DataTable.jsx'

/** Pretends the viewport is wide (md and up) or narrow, as matchMedia would answer `(min-width: 768px)`. */
function viewport(wide) {
  window.matchMedia = vi.fn((query) => ({
    matches: wide,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}
afterEach(() => {
  delete window.matchMedia
})

const COLUMNS = [
  { key: 'name', header: 'Name', sortable: true },
  { key: 'email', header: 'Email' },
  { key: 'status', header: 'Status', render: (row) => <b>{row.status.toUpperCase()}</b> },
  { key: 'score', header: 'Score', sortable: true },
  { key: 'owner', header: 'Owner' },
]
const ROWS = [
  { _id: '1', name: 'Acme', email: 'a@acme.test', status: 'new', score: 10, owner: 'Ann' },
  { _id: '2', name: 'Globex', email: 'g@globex.test', status: 'won', score: 20, owner: 'Bo' },
]

describe('wide (md and up)', () => {
  it('is a table with every column, sticky header and first column, and clickable rows', async () => {
    viewport(true)
    const onRowClick = vi.fn()
    render(<DataTable columns={COLUMNS} rows={ROWS} onRowClick={onRowClick} />)
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Name',
      'Email',
      'Status',
      'Score',
      'Owner',
    ])
    expect(screen.getAllByRole('columnheader')[0]).toHaveClass('sticky', 'left-0')
    expect(screen.getByRole('cell', { name: 'Acme' })).toHaveClass('sticky', 'left-0', 'bg-surface')
    expect(screen.queryByRole('list')).toBeNull()
    await userEvent.click(screen.getByRole('cell', { name: 'Globex' }))
    expect(onRowClick).toHaveBeenCalledWith(ROWS[1])
  })

  it('sorts through the header buttons and shows the direction', async () => {
    viewport(true)
    const onSortChange = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        sort={{ field: 'score', direction: 'desc' }}
        onSortChange={onSortChange}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Name' }))
    expect(onSortChange).toHaveBeenCalledWith('name')
    expect(screen.getByRole('button', { name: /Score/ })).toHaveTextContent('↓')
    expect(screen.queryByRole('button', { name: 'Email' })).toBeNull()
  })
})

describe('narrow (below md)', () => {
  it('is a list of cards: the primary field and at most three key fields, not the table', () => {
    viewport(false)
    render(<DataTable columns={COLUMNS} rows={ROWS} />)
    expect(screen.queryByRole('table')).toBeNull()
    const cards = screen.getAllByRole('listitem')
    expect(cards).toHaveLength(2)
    const first = within(cards[0])
    expect(first.getByText('Acme')).toBeInTheDocument()
    // Email, Status, Score are the three key fields; Owner (the fourth) is left out.
    expect(first.getByText('Email')).toBeInTheDocument()
    expect(first.getByText('NEW')).toBeInTheDocument()
    expect(first.getByText('Score')).toBeInTheDocument()
    expect(first.queryByText('Owner')).toBeNull()
  })

  it('mobile flags choose the key fields; the empty-header column leads the card', () => {
    viewport(false)
    const columns = [
      { key: 'done', header: '', render: () => <button aria-label="Mark as done" /> },
      { key: 'title', header: 'Task' },
      { key: 'priority', header: 'Priority' },
      { key: 'due', header: 'Due', mobile: true },
    ]
    render(<DataTable columns={columns} rows={[{ _id: 't', title: 'Call', priority: 'high', due: 'Fri' }]} />)
    const card = within(screen.getByRole('listitem'))
    expect(card.getByRole('button', { name: 'Mark as done' })).toBeInTheDocument()
    expect(card.getByText('Due')).toBeInTheDocument()
    expect(card.queryByText('Priority')).toBeNull()
  })

  it('tapping a card opens the row', async () => {
    viewport(false)
    const onRowClick = vi.fn()
    render(<DataTable columns={COLUMNS} rows={ROWS} onRowClick={onRowClick} />)
    await userEvent.click(screen.getByText('Globex'))
    expect(onRowClick).toHaveBeenCalledWith(ROWS[1])
  })

  it('the actions menu opens from the keyboard, names its row, and does not also open the row', async () => {
    viewport(false)
    const onRowClick = vi.fn()
    const onDelete = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        onRowClick={onRowClick}
        rowActions={(row) => [
          { label: 'Edit', onSelect: () => onRowClick(row) },
          { label: 'Delete', onSelect: () => onDelete(row), danger: true },
        ]}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Actions for Acme' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(onRowClick).not.toHaveBeenCalled()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onDelete).toHaveBeenCalledWith(ROWS[0])
  })

  it('without rowActions a clickable table still gets one menu item, so cards are keyboard reachable', async () => {
    viewport(false)
    const onRowClick = vi.fn()
    render(<DataTable columns={COLUMNS} rows={ROWS} onRowClick={onRowClick} rowActionLabel="Edit" />)
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Acme' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(onRowClick).toHaveBeenCalledTimes(1)
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0])
  })

  it('no onRowClick and no rowActions: no menu', () => {
    viewport(false)
    render(<DataTable columns={COLUMNS} rows={ROWS} />)
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull()
  })

  it('sorting is a select of the sortable columns', async () => {
    viewport(false)
    const onSortChange = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        sort={{ field: 'name', direction: 'asc' }}
        onSortChange={onSortChange}
      />,
    )
    const select = screen.getByLabelText('Sort by')
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Name', 'Score'])
    await userEvent.selectOptions(select, 'score')
    expect(onSortChange).toHaveBeenCalledWith('score')
  })
})

describe.each([
  ['wide', true],
  ['narrow', false],
])('states (%s)', (_name, wide) => {
  it('loading shows placeholder rows and one status, no data', () => {
    viewport(wide)
    render(<DataTable columns={COLUMNS} rows={ROWS} isLoading />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(screen.queryByText('Acme')).toBeNull()
  })

  it('an error says so, and is not "no data"', () => {
    viewport(wide)
    render(<DataTable columns={COLUMNS} rows={[]} isError emptyTitle="No leads yet" />)
    expect(screen.getByText("Couldn't load this list")).toBeInTheDocument()
    expect(screen.queryByText('No leads yet')).toBeNull()
  })

  it('empty shows its message and a first action', async () => {
    viewport(wide)
    const onCreate = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={[]}
        emptyTitle="No leads yet"
        emptyDescription="Create your first lead."
        emptyAction={<button onClick={onCreate}>Create a lead</button>}
      />,
    )
    expect(screen.getByText('No leads yet')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Create a lead' }))
    expect(onCreate).toHaveBeenCalled()
  })

  it('cursor pager: Prev and Next call back, and are disabled at the ends', async () => {
    viewport(wide)
    const onNext = vi.fn()
    const onPrev = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        cursorPager={{ page: 2, hasPrev: false, hasMore: true, onPrev, onNext }}
      />,
    )
    expect(screen.getByText('page 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Prev' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onNext).toHaveBeenCalled()
  })

  it('page pager: shows the total and moves by page number', async () => {
    viewport(wide)
    const onPageChange = vi.fn()
    render(
      <DataTable
        columns={COLUMNS}
        rows={ROWS}
        meta={{ page: 2, limit: 10, total: 25, hasMore: true }}
        onPageChange={onPageChange}
      />,
    )
    expect(screen.getByText('25 total · page 2 of 3')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(onPageChange).toHaveBeenCalledWith(1)
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onPageChange).toHaveBeenCalledWith(3)
  })
})
