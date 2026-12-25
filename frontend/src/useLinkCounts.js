// What deleting a company or a contact will unlink (GET /<resource>/:id/links, ADR 0040), as one sentence for the delete dialog.
import { useQuery } from '@tanstack/react-query'

import { api } from './api/client.js'

const LABELS = {
  leads: ['lead', 'leads'],
  contacts: ['contact', 'contacts'],
  deals: ['deal', 'deals'],
}

/**
 * @param {'companies' | 'contacts'} resource
 * @param {string | undefined} id
 * @param {boolean} enabled True while the delete dialog is open.
 * @returns {string} A sentence, or an empty string while loading or when nothing is linked.
 */
export function useLinkCounts(resource, id, enabled) {
  const { data } = useQuery({
    queryKey: [resource, id, 'links'],
    queryFn: async () => (await api.get(`/${resource}/${id}/links`)).data.data,
    enabled: enabled && Boolean(id),
    staleTime: 0,
  })
  if (!data) return ''
  const parts = Object.keys(LABELS)
    .filter((key) => data[key] > 0)
    .map((key) => `${data[key]} ${LABELS[key][data[key] === 1 ? 0 : 1]}`)
  if (!parts.length) return ''
  return resource === 'contacts'
    ? ` It will be taken out of ${parts.join(', ')}.`
    : ` It will unlink ${parts.join(', ')}.`
}
