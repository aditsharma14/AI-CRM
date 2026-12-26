// The pipeline page's header controls: the Board/List switch (wide screens) and the owner filter (board only).
import { Button } from '../../components/ui/Button.jsx'
import { Select } from '../../components/ui/Select.jsx'

export function ViewAndOwnerControls({ isWide, view, onView, showOwner, ownerId, onOwner, members }) {
  return (
    <>
      {isWide && (
        <div role="group" aria-label="View" className="flex rounded-md border border-border-strong p-0.5">
          {[
            ['board', 'Board'],
            ['list', 'List'],
          ].map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant={view === key ? 'primary' : 'ghost'}
              aria-pressed={view === key}
              onClick={() => onView(key)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {showOwner && (
        <Select aria-label="Owner" value={ownerId} onChange={(e) => onOwner(e.target.value)}>
          <option value="">All owners</option>
          {members.map((m) => (
            <option key={m._id} value={m._id}>
              {m.name}
            </option>
          ))}
        </Select>
      )}
    </>
  )
}
