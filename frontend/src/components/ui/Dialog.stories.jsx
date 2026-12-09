// Dialog (a sheet below sm, a centred panel from sm) and ConfirmDialog. The "Open" stories start open.
import { useState } from 'react'

import { Button } from './Button.jsx'
import { ConfirmDialog, Dialog } from './Dialog.jsx'

export default { title: 'ui/Dialog' }

export const Form = () => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="New lead"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => setOpen(false)}>Create</Button>
          </>
        }
      >
        <p className="text-sm text-muted">Form fields go here.</p>
      </Dialog>
    </>
  )
}

export const WithDescription = () => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Move deal" description="Choose where the deal goes next.">
        <p className="text-sm">Body</p>
      </Dialog>
    </>
  )
}

export const Confirm = () => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete
      </Button>
      <ConfirmDialog
        isOpen={open}
        onClose={() => setOpen(false)}
        onConfirm={() => {}}
        title="Delete this lead?"
        description="It will be permanently removed."
        confirmLabel="Delete"
      />
    </>
  )
}

export const ConfirmNotDestructive = () => {
  const [open, setOpen] = useState(true)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <ConfirmDialog
        isOpen={open}
        onClose={() => setOpen(false)}
        onConfirm={() => {}}
        title="Convert to a deal?"
        confirmLabel="Convert"
        isDestructive={false}
      />
    </>
  )
}
