// Server calls for the chat page that are not the stream: the thread list (cursor pages), one thread, delete, feedback.
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'

import { api } from '../../api/client.js'

const THREADS = ['chat', 'threads']

/** The caller's threads, newest first, 20 a page; `fetchNextPage` follows the cursor. */
export function useThreads(enabled = true) {
  return useInfiniteQuery({
    queryKey: THREADS,
    enabled,
    initialPageParam: undefined,
    queryFn: async ({ pageParam }) =>
      (await api.get('/ai/chat/threads', { params: { limit: 20, ...(pageParam ? { cursor: pageParam } : {}) } })).data,
    getNextPageParam: (last) => (last.meta?.hasMore ? last.meta.nextCursor : undefined),
  })
}

export const loadThread = async (id) => (await api.get(`/ai/chat/threads/${id}`)).data.data

/** Deletes a thread. The list drops it at once (optimistic: a delete rarely fails) and comes back if it does. */
export function useDeleteThread() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id) => (await api.delete(`/ai/chat/threads/${id}`)).data.data,
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: THREADS })
      const before = queryClient.getQueryData(THREADS)
      queryClient.setQueryData(THREADS, (data) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, data: p.data.filter((t) => t._id !== id) })) } : data,
      )
      return { before }
    },
    onError: (_err, _id, ctx) => queryClient.setQueryData(THREADS, ctx?.before),
    onSettled: () => queryClient.invalidateQueries({ queryKey: THREADS }),
  })
}

export const rateAnswer = async (messageId, rating, note) =>
  (await api.post(`/ai/chat/messages/${messageId}/feedback`, { rating, ...(note ? { note } : {}) })).data.data
export const clearRating = async (messageId) => (await api.delete(`/ai/chat/messages/${messageId}/feedback`)).data.data

export const refreshThreads = (queryClient) => queryClient.invalidateQueries({ queryKey: THREADS })
