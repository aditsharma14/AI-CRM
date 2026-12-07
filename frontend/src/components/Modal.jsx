// The app's dialog API (isOpen/onClose), on the Radix Dialog in ui/. Pages keep importing Modal and ConfirmDialog.
import { ConfirmDialog, Dialog } from './ui/Dialog.jsx'

export function Modal({ isOpen, onClose, title, children, footer }) {
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()} title={title} footer={footer}>
      {children}
    </Dialog>
  )
}

export { ConfirmDialog }
