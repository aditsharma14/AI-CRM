// @ts-check
// Generic reusable hooks: useCrudQuery, useDebounce, useDisclosure, usePaginationState, useClickOutside,
// useMutationError, usePipelineStages, useAppConfig.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { api, createRecord } from './api/client.js'
import { isConflict } from './lib/editConflict.js'
import { apiErrorMessage, SAVE_FAILED, splitFieldErrors } from './lib/utils.js'

/**
 * Generic CRUD data-fetching for any REST resource. A new entity gets full
 * list/create/update/delete behavior from one call, e.g.:
 *   const leads = useCrudQuery('leads')
 *   const { data } = leads.useList({ status: 'new' })
 * @param {string} resource
 */
export function useCrudQuery(resource) {
  const useList = (/** @type {Record<string, unknown>} */ params = {}) =>
    useQuery({
      queryKey: [resource, 'list', params],
      queryFn: async () => (await api.get(`/${resource}`, { params })).data,
    })

  const useCreate = () => {
    const queryClient = useQueryClient()
    return useMutation({
      mutationFn: (/** @type {unknown} */ payload) => createRecord(resource, payload),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: [resource] }),
    })
  }

  const useUpdate = () => {
    const queryClient = useQueryClient()
    return useMutation({
      mutationFn: async (/** @type {{ id: string } & Record<string, unknown>} */ { id, ...payload }) =>
        (await api.patch(`/${resource}/${id}`, payload)).data.data,
      onSuccess: () => queryClient.invalidateQueries({ queryKey: [resource] }),
    })
  }

  const useRemove = () => {
    const queryClient = useQueryClient()
    return useMutation({
      mutationFn: async (/** @type {string} */ id) => (await api.delete(`/${resource}/${id}`)).data.data,
      onSuccess: () => queryClient.invalidateQueries({ queryKey: [resource] }),
    })
  }

  return { useList, useCreate, useUpdate, useRemove }
}

/**
 * Opens the record named by `?open=<id>` in the page's own edit dialog (the chat's citation chips link here), then drops
 * the parameter so a reload or Back does not reopen it. A record that is gone (or not readable) opens nothing.
 * @param {string} resource e.g. 'contacts'
 * @param {(record: object) => void} openRecord the page's own `openEdit`
 */
export function useOpenFromUrl(resource, openRecord) {
  const [params, setParams] = useSearchParams()
  const id = params.get('open')
  const open = useRef(openRecord)
  useEffect(() => {
    open.current = openRecord
  })
  useEffect(() => {
    if (!id) return undefined
    let cancelled = false
    api
      .get(`/${resource}/${id}`)
      .then((res) => !cancelled && open.current(res.data.data))
      .catch(() => {})
      .finally(() => {
        if (cancelled) return
        setParams(
          (/** @type {URLSearchParams} */ current) => {
            current.delete('open')
            return current
          },
          { replace: true },
        )
      })
    return () => {
      cancelled = true
    }
  }, [resource, id, setParams])
}

/**
 * @template T
 * @param {T} value
 * @param {number} [delay]
 * @returns {T}
 */
export function useDebounce(value, delay = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function useDisclosure(initial = false) {
  const [isOpen, setIsOpen] = useState(initial)
  const open = useCallback(() => setIsOpen(true), [])
  const close = useCallback(() => setIsOpen(false), [])
  return { isOpen, open, close }
}

/**
 * The current page of a list, tied to the filters it was chosen under: when
 * `filters` change (search, status…) the page is 1 again, so a filter applied
 * on page 3 can't land on an empty page. Derived during render rather than
 * reset in an effect, so the stale page is never requested.
 *   const { page, limit, setPage } = usePaginationState({ q, status })
 * @param {Record<string, unknown>} [filters]
 * @param {{ limit?: number }} [options]
 */
export function usePaginationState(filters = {}, { limit = 20 } = {}) {
  const key = JSON.stringify(filters)
  const [chosen, setChosen] = useState({ key, page: 1 })
  const page = chosen.key === key ? chosen.page : 1
  const setPage = useCallback((/** @type {number} */ next) => setChosen({ key, page: next }), [key])
  return { page, limit, setPage }
}

/**
 * Cursor pagination for the lists that use it (leads, deals): `cursor` is the one to request, and Prev goes back
 * through the cursors already seen. Like usePaginationState, the stack belongs to the `filters` it was built under
 * (search, status, sort…), so a change starts again at page 1; the API would refuse an old cursor anyway (400).
 *   const pager = useCursorPagination({ q, status })
 *   useList({ cursor: pager.cursor, limit: pager.limit, q, status })
 *   <DataTable cursorPager={{ ...pager, hasMore: meta.hasMore, onNext: () => pager.next(meta.nextCursor) }} />
 * @param {Record<string, unknown>} [filters]
 * @param {{ limit?: number }} [options]
 */
export function useCursorPagination(filters = {}, { limit = 20 } = {}) {
  const key = JSON.stringify(filters)
  const [chosen, setChosen] = useState({ key, stack: /** @type {string[]} */ ([]) })
  const stack = chosen.key === key ? chosen.stack : []
  const next = useCallback(
    (/** @type {string | undefined} */ nextCursor) =>
      nextCursor && setChosen((c) => ({ key, stack: [...(c.key === key ? c.stack : []), nextCursor] })),
    [key],
  )
  const prev = useCallback(() => setChosen((c) => ({ key, stack: (c.key === key ? c.stack : []).slice(0, -1) })), [key])
  return { cursor: stack.at(-1), limit, page: stack.length + 1, hasPrev: stack.length > 0, next, prev }
}

/**
 * Closes a dropdown/menu when the user clicks anywhere outside it.
 * Attach `ref` to the dropdown's wrapping element:
 *   const ref = useRef(null)
 *   useClickOutside(ref, () => setOpen(false))
 *   <div ref={ref}>...menu...</div>
 * @param {import('react').RefObject<HTMLElement | null>} ref
 * @param {() => void} onOutsideClick
 */
export function useClickOutside(ref, onOutsideClick) {
  useEffect(() => {
    const handleClick = (/** @type {MouseEvent} */ event) => {
      if (ref.current && !ref.current.contains(/** @type {Node} */ (event.target))) onOutsideClick()
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [ref, onOutsideClick])
}

/**
 * The latest error across one or more mutations (a form's save, convert,
 * delete…), ready for <ErrorAlert message={…} />.
 *   const saveError = useMutationError(createLead, updateLead)
 *   <ErrorAlert message={saveError.message} />
 * forFields(names) moves a 400's issues for those fields under the fields:
 *   const { fieldErrors, message } = saveError.forFields(['password'])
 *   <FormField error={errors.password ?? fieldErrors.password}> … <ErrorAlert message={message} />
 * @param {...import('@tanstack/react-query').UseMutationResult<any, any, any, any>} mutations
 */
export function useMutationError(...mutations) {
  // Several can have failed; show the one the user triggered last.
  const failed = mutations.filter((m) => m.isError).sort((a, b) => b.submittedAt - a.submittedAt)[0]
  const error = failed?.error ?? null
  return {
    error,
    message: error ? apiErrorMessage(error, { serverError: SAVE_FAILED }) : null,
    forFields: (/** @type {string[]} */ fields) => splitFieldErrors(error, fields, { serverError: SAVE_FAILED }),
    reset: () => mutations.forEach((m) => m.reset()),
  }
}

/**
 * The org's pipeline stages (Settings → Pipeline edits them), sorted by
 * `order` — never a hardcoded list, since every org can rename, add or
 * reorder its own. Shares the Settings tab's cache key, so a saved edit
 * shows up everywhere.
 */
export function usePipelineStages() {
  const { data, isLoading } = useQuery({
    queryKey: ['org', 'pipeline-stages'],
    queryFn: async () => (await api.get('/org/pipeline-stages')).data.data,
    staleTime: 5 * 60_000,
  })
  const stages = useMemo(() => [...(data ?? [])].sort((a, b) => a.order - b.order), [data])
  // A deal can sit in a stage the org has since removed: show its raw key.
  const labelFor = useCallback((/** @type {string} */ key) => stages.find((s) => s.key === key)?.label ?? key, [stages])
  const positionOf = useCallback(
    (/** @type {string} */ key) => {
      const i = stages.findIndex((s) => s.key === key)
      return i === -1 ? stages.length : i
    },
    [stages],
  )
  return { stages, labelFor, positionOf, isLoading }
}

/**
 * What the API says this deployment can offer (public GET /config), e.g. whether there is email for password reset
 * (S2.6). Until it answers, email counts as off, so nothing is offered that might not work.
 */
/**
 * The sign-in page's "Try as" accounts: `enabled` only on a server started with DEMO_MODE (ADR 0032). Skipped when the
 * GitHub Pages demo supplies its own buttons.
 * @param {boolean} [skip]
 * @returns {{ role: string, label: string, email: string, password: string }[]}
 */
export function useDemoAccounts(skip = false) {
  const { data } = useQuery({
    queryKey: ['demo-accounts'],
    enabled: !skip,
    queryFn: async () => (await api.get('/auth/demo')).data.data,
    staleTime: Infinity,
    retry: false,
  })
  return data?.enabled ? data.accounts : []
}

export function useAppConfig() {
  const { data, isLoading } = useQuery({
    queryKey: ['config'],
    queryFn: async () => (await api.get('/config')).data.data,
    staleTime: Infinity,
  })
  return { emailEnabled: data?.emailEnabled ?? false, aiEnabled: data?.aiEnabled ?? false, isLoading }
}

/**
 * What an edit dialog needs to handle a stale save (409 CONFLICT): remember what the user tried to save, and, once they
 * choose, either move on to the latest `updatedAt` keeping their text, or load their colleague's version.
 * @param {object} options
 * @param {string} options.resource e.g. 'leads'
 * @param {Record<string, any> | null} options.editing The record in the dialog (null when closed or a new one).
 * @param {(record: any) => void} options.setEditing
 * @returns {{ conflict: null | { mine: Record<string, unknown>, kept?: boolean }, noteFailure: (error: unknown, mine: Record<string, unknown>) => boolean, clear: () => void, keepMine: (latest: any) => void, useTheirs: (latest: any, openLatest: (record: any) => void) => void }}
 */
export function useEditConflict({ editing, setEditing }) {
  const [conflict, setConflict] = useState(
    /** @type {null | { mine: Record<string, unknown>, kept?: boolean }} */ (null),
  )
  const clear = useCallback(() => setConflict(null), [])
  return {
    // Only while a dialog is open: a save that closes it leaves nothing to show.
    conflict: editing?._id ? conflict : null,
    clear,
    /** True when `error` was a conflict (and is now shown). */
    noteFailure: (error, mine) => {
      if (!isConflict(error)) return false
      setConflict({ mine })
      return true
    },
    keepMine: (latest) => {
      // The form keeps the user's text; only the token moves on. Nothing is saved until they press Save.
      setEditing({ ...editing, updatedAt: latest.updatedAt })
      setConflict((current) => current && { ...current, kept: true })
    },
    /** Loads the colleague's version through the page's own `openEdit`. */
    useTheirs: (latest, openLatest) => {
      setConflict(null)
      openLatest(latest)
    },
  }
}
