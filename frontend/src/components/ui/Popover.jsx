// A floating panel anchored to a button (Radix Popover): Escape and an outside click close it, focus moves in and returns.
import * as RadixPopover from '@radix-ui/react-popover'

import { cn } from '../../lib/utils.js'

/** `trigger` is one element (a button). Controlled with `open`/`onOpenChange`, or uncontrolled with `defaultOpen`. */
export function Popover({ trigger, children, open, onOpenChange, defaultOpen, align = 'end', className }) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange} defaultOpen={defaultOpen}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align={align}
          sideOffset={8}
          collisionPadding={8}
          className={cn(
            'z-popover w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-surface shadow-overlay motion-safe:animate-drop-in',
            className,
          )}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  )
}
