// Badge, Avatar, Skeleton, EmptyState, Card, PageHeader: the display pieces, by what a user (or a screen reader) gets.
import { render, screen } from '@testing-library/react'
import { Inbox } from 'lucide-react'
import { describe, expect, it } from 'vitest'

import { Avatar } from './Avatar.jsx'
import { Badge } from './Badge.jsx'
import { Card, StatCard } from './Card.jsx'
import { EmptyState } from './EmptyState.jsx'
import { PageHeader } from './PageHeader.jsx'
import { PageSkeleton, Skeleton } from './Skeleton.jsx'

describe('display components', () => {
  it('Badge shows its text in a variant', () => {
    render(<Badge variant="success">won</Badge>)
    expect(screen.getByText('won')).toHaveClass('text-success')
  })

  it('Avatar shows initials, or an image that is decorative', () => {
    const { rerender, container } = render(<Avatar name="Ada Lovelace" />)
    expect(screen.getByText('AL')).toBeInTheDocument()
    rerender(<Avatar name="Ada Lovelace" src="/a.png" />)
    expect(container.querySelector('img')).toHaveAttribute('alt', '')
  })

  it('Skeleton is hidden from assistive tech; PageSkeleton announces one loading status', () => {
    const { container } = render(<Skeleton className="h-4" />)
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true')
    render(<PageSkeleton />)
    expect(screen.getByRole('status', { name: 'Loading page' })).toBeInTheDocument()
  })

  it('EmptyState shows a title, help and the first action', () => {
    render(
      <EmptyState
        icon={Inbox}
        title="No leads yet"
        description="Add your first one."
        action={<button>New lead</button>}
      />,
    )
    expect(screen.getByText('No leads yet')).toBeInTheDocument()
    expect(screen.getByText('Add your first one.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New lead' })).toBeInTheDocument()
  })

  it('Card renders its children; StatCard is a named group with its value', () => {
    render(
      <>
        <Card>plain</Card>
        <StatCard label="Win rate" value="50%" />
      </>,
    )
    expect(screen.getByText('plain')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Win rate' })).toHaveTextContent('50%')
  })

  it('PageHeader has one h1, a description and the primary action', () => {
    render(<PageHeader title="Leads" description="Everyone you might sell to" actions={<button>New lead</button>} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Leads' })).toBeInTheDocument()
    expect(screen.getByText('Everyone you might sell to')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New lead' })).toBeInTheDocument()
  })
})
