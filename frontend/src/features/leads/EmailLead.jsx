// "Email this lead" (D20): pick one of the org's email templates and open it, filled with the lead's details, in the user's own
// mail app (a mailto: link: no email provider, nothing sent from the server).
import { useQuery } from '@tanstack/react-query'
import { Mail } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { fieldClasses } from '../../components/ui/field-classes.js'
import { mailtoFor } from '../../lib/mailto.js'

export function EmailLead({ lead }) {
  const { data: templates = [] } = useQuery({
    queryKey: ['org', 'email-templates'],
    queryFn: async () => (await api.get('/org/email-templates')).data.data,
  })
  const [chosen, setChosen] = useState('')
  const template = templates.find((t) => t._id === (chosen || templates[0]?._id))
  const href = template ? mailtoFor(lead, template) : null
  if (!lead.email || templates.length === 0) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <select
        aria-label="Email template"
        className={`${fieldClasses(false)} max-w-xs`}
        value={template?._id ?? ''}
        onChange={(e) => setChosen(e.target.value)}
      >
        {templates.map((t) => (
          <option key={t._id} value={t._id}>
            {t.name}
          </option>
        ))}
      </select>
      {/* The mailto: link is a plain link: it opens the user's mail app with the subject and body filled in. */}
      <a
        href={href ?? undefined}
        className="inline-flex min-h-touch items-center gap-1 rounded-md border border-border-strong px-3 text-sm font-medium hover:bg-text/[0.04] md:min-h-0 md:py-2"
      >
        <Mail size={14} aria-hidden="true" /> Email this lead
      </a>
    </div>
  )
}
