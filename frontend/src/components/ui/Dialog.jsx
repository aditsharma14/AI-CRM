// Dialog on Radix: focus is trapped and restored, Escape and the backdrop close it, the page behind is inert.
// Below `sm` it is a full-screen sheet (a form needs the whole screen on a phone); from `sm` a centred panel.
import * as RadixDialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

import { cn } from '../../lib/utils.js'
import { Button } from './Button.jsx'
import { useReturnFocus } from './useReturnFocus.js'

/** `open`/`onOpenChange` control it. `footer` is the row of buttons; `title` names the dialog. */
export function Dialog({ open, onOpenChange, title, description, children, footer, className }) {
  const returnFocus = useReturnFocus(open)
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-overlay bg-black/40 motion-safe:animate-fade-in" />
        <RadixDialog.Content
          onCloseAutoFocus={returnFocus}
          // Radix warns without a description; a dialog that has none says so explicitly.
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed inset-0 z-overlay flex flex-col overflow-y-auto bg-surface p-4 shadow-overlay motion-safe:animate-rise-in',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:max-h-[90vh] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg sm:border sm:border-border sm:p-6',
            className,
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <RadixDialog.Title className="font-serif text-lg font-semibold">{title}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <Button variant="ghost" iconOnly aria-label="Close" className="-mr-2 -mt-1 sm:hidden">
                <X size={18} strokeWidth={1.75} />
              </Button>
            </RadixDialog.Close>
          </div>
          {description && (
            <RadixDialog.Description className="mb-4 text-sm text-muted">{description}</RadixDialog.Description>
          )}
          <div className="flex-1">{children}</div>
          {footer && <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** A yes/no question. Confirming runs `onConfirm`, then closes. */
export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title = 'Are you sure?',
  description,
  confirmLabel = 'Confirm',
  isDestructive = true,
}) {
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={isDestructive ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description && <p className="text-sm text-muted">{description}</p>}
    </Dialog>
  )
}
