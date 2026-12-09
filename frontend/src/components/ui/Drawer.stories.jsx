// Drawer: a side or bottom panel (the mobile navigation uses the left one). The stories start open.
import { useState } from 'react'

import { Button } from './Button.jsx'
import { Drawer } from './Drawer.jsx'

export default { title: 'ui/Drawer' }

function Demo({ side }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open {side}</Button>
      <Drawer open={open} onOpenChange={setOpen} title="Nimbus CRM" side={side}>
        <nav className="flex flex-col gap-1 p-3 text-sm">
          <a href="#a">Dashboard</a>
          <a href="#b">Leads</a>
        </nav>
      </Drawer>
    </>
  )
}

export const Left = () => <Demo side="left" />
export const Right = () => <Demo side="right" />
export const Bottom = () => <Demo side="bottom" />
