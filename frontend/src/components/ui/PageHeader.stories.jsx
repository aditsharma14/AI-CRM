// PageHeader: the one h1 of a page, its primary action beside it (wrapping under it on a phone), and a description.
import { Button } from './Button.jsx'
import { PageHeader } from './PageHeader.jsx'

export default { title: 'ui/PageHeader' }

export const TitleOnly = () => <PageHeader title="Dashboard" />

export const WithAction = () => <PageHeader title="Leads" actions={<Button>New lead</Button>} />

export const WithDescription = () => (
  <PageHeader
    title="Pipeline"
    description="Every open deal, by stage."
    actions={
      <>
        <Button variant="secondary">Export</Button>
        <Button>New deal</Button>
      </>
    }
  />
)
