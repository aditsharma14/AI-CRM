// What the pickers and the lists need to name an owner or a linked record: the org's members (one shared request) and the id
// of a value that may be a populated reference.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { api } from './api/client.js'

/** The id of a value that is a record (a populated reference), or an id already. */
export const idOf = (value) => (value && typeof value === 'object' ? String(value._id ?? '') : (value ?? ''))

/** The org's members, one request shared by every picker and list that names an owner. */
export function useMembers() {
  return useQuery({
    queryKey: ['org', 'members'],
    queryFn: async () => (await api.get('/org/members')).data.data,
    staleTime: 60_000,
  })
}

/** `{ [memberId]: name }` for showing an owner in a list. */
export function useMemberNames() {
  const { data } = useMembers()
  return useMemo(() => Object.fromEntries((data ?? []).map((m) => [String(m._id), m.name])), [data])
}
