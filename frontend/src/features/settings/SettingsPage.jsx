// Settings shell: Profile, Organization, Members & Teams, Pipeline & Templates, Import / Export and Integrations tabs, one file each.
import { useState } from 'react'

import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { Tabs } from '../../components/ui/Tabs.jsx'
import { useSession } from '../../context/SessionContext.jsx'
import ImportExportTab from './ImportExportTab.jsx'
import IntegrationsTab from './IntegrationsTab.jsx'
import MembersTab from './MembersTab.jsx'
import OrganizationTab from './OrganizationTab.jsx'
import PipelineTab from './PipelineTab.jsx'
import ProfileTab from './ProfileTab.jsx'

export default function SettingsPage() {
  const [tab, setTab] = useState('profile')
  const { can } = useSession()

  const tabs = [
    { key: 'profile', label: 'Profile' },
    { key: 'organization', label: 'Organization' },
    { key: 'members', label: 'Members & Teams' },
    { key: 'pipeline', label: 'Pipeline & Templates' },
    { key: 'importexport', label: 'Import / Export' },
    // The backend refuses everything under /integrations without integrations:manage; here the tab is only hidden.
    ...(can('integrations', 'manage') ? [{ key: 'integrations', label: 'Integrations' }] : []),
  ]

  return (
    <div>
      <PageHeader title="Settings" />
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      <div className="pt-6">
        {tab === 'profile' && <ProfileTab />}
        {tab === 'organization' && <OrganizationTab />}
        {tab === 'members' && <MembersTab />}
        {tab === 'pipeline' && <PipelineTab />}
        {tab === 'importexport' && <ImportExportTab />}
        {tab === 'integrations' && <IntegrationsTab />}
      </div>
    </div>
  )
}
