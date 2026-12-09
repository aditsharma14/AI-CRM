// Tabs on Radix: arrow keys move between tabs; the strip scrolls sideways on a phone. With and without panels.
import { useState } from 'react'

import { Tabs } from './Tabs.jsx'

export default { title: 'ui/Tabs' }

export const Strip = () => {
  const [active, setActive] = useState('overview')
  return (
    <Tabs
      tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'reports', label: 'Reports' },
      ]}
      active={active}
      onChange={setActive}
    />
  )
}

export const WithPanels = () => {
  const [active, setActive] = useState('members')
  return (
    <Tabs
      tabs={[
        { key: 'profile', label: 'Profile', content: <p className="text-sm">Profile panel</p> },
        { key: 'members', label: 'Members & Teams', content: <p className="text-sm">Members panel</p> },
        { key: 'pipeline', label: 'Pipeline & Templates', content: <p className="text-sm">Pipeline panel</p> },
      ]}
      active={active}
      onChange={setActive}
    />
  )
}
