// A menu button on Radix: arrow keys move, Enter/Space choose, Escape closes and returns focus to the trigger.
import * as Menu from '@radix-ui/react-dropdown-menu'

import { cn } from '../../lib/utils.js'

/**
 * `trigger` is one element (a Button). `items`: { label, onSelect, icon?, danger?, disabled? },
 * { type: 'label', label } for a heading (not selectable) or { type: 'separator' }.
 */
export function DropdownMenu({ trigger, items, align = 'end', defaultOpen, className }) {
  return (
    <Menu.Root defaultOpen={defaultOpen}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align={align}
          sideOffset={6}
          className={cn(
            'z-popover min-w-48 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-surface p-1 shadow-overlay motion-safe:animate-drop-in',
            className,
          )}
        >
          {items.map((item, i) => {
            if (item.type === 'separator') return <Menu.Separator key={i} className="my-1 h-px bg-border" />
            if (item.type === 'label') {
              return (
                <Menu.Label key={i} className="px-3 py-2">
                  <span className="block truncate text-sm font-medium">{item.label}</span>
                  {item.description && <span className="block truncate text-xs text-muted">{item.description}</span>}
                </Menu.Label>
              )
            }
            return (
              <Menu.Item
                key={i}
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={cn(
                  'flex cursor-pointer select-none items-center gap-2 rounded-md px-3 py-2 text-sm outline-none',
                  'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-black/[0.05] dark:data-[highlighted]:bg-white/[0.08]',
                  item.danger && 'text-danger',
                )}
              >
                {item.icon && <item.icon size={16} strokeWidth={1.75} aria-hidden="true" />}
                {item.label}
              </Menu.Item>
            )
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
