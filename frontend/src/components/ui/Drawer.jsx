// A panel that slides in from an edge (the mobile navigation). Same Radix dialog behaviour: focus trapped, Escape closes.
import * as RadixDialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '../../lib/utils.js'
import { Button } from './Button.jsx'
import { useReturnFocus } from './useReturnFocus.js'

const SIDES = {
  left: 'inset-y-0 left-0 w-72 max-w-[85vw] border-r',
  right: 'inset-y-0 right-0 w-72 max-w-[85vw] border-l',
  bottom: 'inset-x-0 bottom-0 max-h-[85vh] rounded-t-xl border-t',
}

export function Drawer({ open, onOpenChange, title, side = 'left', children, className }) {
  const returnFocus = useReturnFocus(open)
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-overlay bg-black/40 motion-safe:animate-fade-in" />
        <RadixDialog.Content
          onCloseAutoFocus={returnFocus}
          aria-describedby={undefined}
          className={cn(
            'fixed z-overlay flex flex-col overflow-y-auto border-border bg-surface shadow-overlay motion-safe:animate-fade-in',
            SIDES[side],
            className,
          )}
        >
          <div className="flex items-center justify-between px-4 py-3">
            <RadixDialog.Title className="font-serif text-lg font-semibold text-primary">{title}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <Button variant="ghost" iconOnly aria-label="Close menu">
                <X size={18} strokeWidth={1.75} />
              </Button>
            </RadixDialog.Close>
          </div>
          {children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
