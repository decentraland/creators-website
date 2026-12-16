import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { type Collection } from '~/lib/collections'

const api = vi.hoisted(() => ({
  fetchCollectionEvents: vi.fn(),
  requestCollectionValidation: vi.fn(),
  appealCollectionCuration: vi.fn(),
  postCollectionComment: vi.fn(),
  fetchCollection: vi.fn(),
  fetchAllCollectionItems: vi.fn(),
  fetchCollectionCuration: vi.fn()
}))
vi.mock('~/lib/builder', async importOriginal => ({ ...(await importOriginal<object>()), ...api }))
vi.mock('~/lib/analytics', () => ({ track: vi.fn(), errorCode: () => 'unknown' }))
vi.mock('~/lib/monitoring', () => ({ captureError: vi.fn() }))
const flag = vi.hoisted(() => ({ enabled: true }))
vi.mock('~/hooks/useFeatureFlag', () => ({ useFeatureFlag: () => ({ enabled: flag.enabled, isLoading: false }) }))

const { BuilderServerError } = await import('~/lib/builder')
const { captureError } = await import('~/lib/monitoring')
const { useAppealCuration, useCollectionEvents, usePostComment, useRequestValidation, useReviewsBeforePublish } =
  await import('./useCollectionEvents')
const { useAllCollectionItems, useCollection } = await import('./useCollection')
const { useCollectionCuration } = await import('./useCuration')

const collection = { id: 'c1', name: 'Hats', isPublished: true } as Collection
const remote = (id: string) => ({
  id,
  collectionId: 'c1',
  type: 'review.automated_started',
  actor: 'validator' as const,
  actorAddress: null,
  payload: {},
  createdAt: 1
})

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  vi.mocked(captureError).mockReset()
  flag.enabled = true
})

describe('useCollectionEvents', () => {
  it('flattens the pages newest first and knows when more remain', async () => {
    api.fetchCollectionEvents.mockResolvedValueOnce({
      results: [remote('e1'), remote('e2')],
      total: 3,
      page: 1,
      limit: 2
    })
    api.fetchCollectionEvents.mockResolvedValueOnce({ results: [remote('e3')], total: 3, page: 2, limit: 20 })
    const { result } = renderHook(() => useCollectionEvents('0xme', collection), { wrapper })
    await waitFor(() => expect(result.current.events).toHaveLength(2))
    expect(result.current.hasNextPage).toBe(true)
    expect(result.current.isAvailable).toBe(true)
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.events?.map(event => event.id)).toEqual(['e1', 'e2', 'e3']))
    expect(result.current.hasNextPage).toBe(false)
    const limits = api.fetchCollectionEvents.mock.calls.map(call => (call[2] as { limit: number }).limit)
    expect(new Set(limits).size).toBe(1)
  })

  it('reads a server without the timeline as no timeline, not an empty one', async () => {
    api.fetchCollectionEvents.mockRejectedValue(new BuilderServerError('not found', 404))
    const { result } = renderHook(() => useCollectionEvents('0xme', collection), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.events).toBeNull()
    expect(result.current.isAvailable).toBe(false)
  })

  it('reports a broken timeline endpoint once, from the hook', async () => {
    api.fetchCollectionEvents.mockRejectedValue(new BuilderServerError('boom', 500))
    const { result } = renderHook(() => useCollectionEvents('0xme', collection), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(captureError).toHaveBeenCalledWith(expect.anything(), { flow: 'curation_events', collectionId: 'c1' })
    expect(result.current.events).toBeNull()
  })

  it('never asks for the timeline while auto-curation is off', () => {
    flag.enabled = false
    const { result } = renderHook(() => useCollectionEvents('0xme', collection), { wrapper })
    expect(api.fetchCollectionEvents).not.toHaveBeenCalled()
    expect(result.current.events).toBeNull()
  })

  it('drops a row repeated by an event landing between two pages', async () => {
    api.fetchCollectionEvents.mockResolvedValueOnce({
      results: [remote('e1'), remote('e2')],
      total: 3,
      page: 1,
      limit: 2
    })
    api.fetchCollectionEvents.mockResolvedValueOnce({
      results: [remote('e2'), remote('e3')],
      total: 4,
      page: 2,
      limit: 2
    })
    const { result } = renderHook(() => useCollectionEvents('0xme', collection), { wrapper })
    await waitFor(() => expect(result.current.events).toHaveLength(2))
    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.events?.map(event => event.id)).toEqual(['e1', 'e2', 'e3']))
  })
})

describe('useCollectionEvents during an automatic approval', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const row = (id: string, type: string, actor: 'system' | 'validator' | 'curator') => ({
    ...remote(id),
    type,
    actor,
    createdAt: Date.now()
  })
  const page = (results: object[]) => ({ results, total: results.length, page: 1, limit: 50, reviewsUsedToday: 1 })
  const request = { id: 'r1', collectionId: 'c1', status: 'pending', reviewedBy: null, createdAt: 1, updatedAt: 1 }
  const renderReview = () =>
    renderHook(
      () => {
        const current = useCollection('0xme', 'c1').data
        return {
          timeline: useCollectionEvents('0xme', current),
          collection: current,
          curation: useCollectionCuration('0xme', current).data
        }
      },
      { wrapper }
    )

  it('shows the approval without a reload, and never the request ahead of the collection', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const requested = row('e1', 'review.approval_requested', 'system')
    api.fetchCollectionEvents.mockResolvedValue(page([requested]))
    api.fetchCollectionCuration.mockResolvedValue(request)
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: false })

    const { result } = renderReview()
    await waitFor(() => expect(result.current.timeline.events).toHaveLength(1))
    await waitFor(() => expect(result.current.curation?.status).toBe('pending'))

    api.fetchCollectionEvents.mockResolvedValue(page([row('e2', 'review.approved', 'validator'), requested]))
    api.fetchCollectionCuration.mockResolvedValue({ ...request, status: 'approved', reviewedBy: 'validator' })
    await act(() => vi.advanceTimersByTimeAsync(11_000))
    await waitFor(() => expect(result.current.timeline.events).toHaveLength(2))
    // The server's index lags behind its timeline.
    expect(result.current.curation?.status).toBe('pending')

    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: true })
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    await waitFor(() => expect(result.current.curation?.status).toBe('approved'))
    expect(result.current.collection?.isApproved).toBe(true)
  })

  it('picks up an approval that landed between the first reads, retrying at the polling pace', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.fetchCollectionEvents.mockResolvedValue(page([row('e1', 'review.approved', 'validator')]))
    api.fetchCollectionCuration.mockResolvedValue(request)
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: true })
    const { result } = renderReview()
    await waitFor(() => expect(result.current.curation?.status).toBe('pending'))
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    const reads = api.fetchCollectionCuration.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    // Still pending: one more read per poll, never a loop.
    expect(api.fetchCollectionCuration.mock.calls.length - reads).toBe(3)

    api.fetchCollectionCuration.mockRejectedValueOnce(new Error('boom'))
    api.fetchCollectionCuration.mockResolvedValue({ ...request, status: 'approved', reviewedBy: 'validator' })
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    await waitFor(() => expect(result.current.curation?.status).toBe('approved'))
    const settled = api.fetchCollection.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(api.fetchCollection).toHaveBeenCalledTimes(settled)
  })

  it('stops rereading a request that never leaves pending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.fetchCollectionEvents.mockResolvedValue(page([row('e1', 'review.approved', 'validator')]))
    api.fetchCollectionCuration.mockResolvedValue(request)
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: true })
    const { result } = renderReview()
    await waitFor(() => expect(result.current.curation?.status).toBe('pending'))
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    const reads = api.fetchCollectionCuration.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(300_000))
    expect(api.fetchCollectionCuration).toHaveBeenCalledTimes(reads)
  })

  it('never reads as disabled while the index lags behind a request already approved', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.fetchCollectionEvents.mockResolvedValue(page([row('e1', 'review.approved', 'validator')]))
    api.fetchCollectionCuration.mockResolvedValue({ ...request, status: 'approved', reviewedBy: 'validator' })
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: false })
    const { result } = renderReview()
    await waitFor(() => expect(result.current.collection?.isApproved).toBe(true))

    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: true, name: 'Indexed' })
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    await waitFor(() => expect(result.current.collection?.name).toBe('Indexed'))
  })

  it('rereads the items when the automatic approval fails, since its finished steps changed them on chain', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const requested = row('e1', 'review.approval_requested', 'system')
    api.fetchCollectionEvents.mockResolvedValue(page([requested]))
    api.fetchCollectionCuration.mockResolvedValue(request)
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: false })
    api.fetchAllCollectionItems.mockResolvedValue([])
    const { result } = renderHook(
      () => ({ timeline: useCollectionEvents('0xme', collection), items: useAllCollectionItems('0xme', 'c1') }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.timeline.events).toHaveLength(1))
    expect(api.fetchAllCollectionItems).toHaveBeenCalledTimes(1)
    const failed = { ...row('e2', 'review.human_required', 'system'), payload: { reason: 'approval_failed' } }
    api.fetchCollectionEvents.mockResolvedValue(page([failed, requested]))
    await act(() => vi.advanceTimersByTimeAsync(11_000))
    await waitFor(() => expect(api.fetchAllCollectionItems).toHaveBeenCalledTimes(2))
  })

  it('leaves a collection disabled after its automatic approval alone when a later event arrives', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const approved = row('e1', 'review.approved', 'validator')
    api.fetchCollectionEvents.mockResolvedValue(page([approved]))
    api.fetchCollectionCuration.mockResolvedValue({ ...request, status: 'approved', reviewedBy: 'validator' })
    api.fetchCollection.mockResolvedValue({ ...collection, isApproved: false, reviewedAt: Date.now() + 1_000 })
    const { result } = renderReview()
    await waitFor(() => expect(result.current.curation?.status).toBe('approved'))

    api.fetchCollectionEvents.mockResolvedValue(page([row('e2', 'review.assigned', 'curator'), approved]))
    await act(async () => {
      await result.current.timeline.refetch()
    })
    await act(() => vi.advanceTimersByTimeAsync(180_000))
    expect(result.current.timeline.events).toHaveLength(2)
    expect(result.current.collection?.isApproved).toBe(false)
    expect(api.fetchCollection).toHaveBeenCalledTimes(1)
  })
})

describe('useReviewsBeforePublish', () => {
  it("reads the creator's count for a collection that isn't published yet, and only when asked", async () => {
    api.fetchCollectionEvents.mockResolvedValue({ results: [], total: 0, page: 1, limit: 1, reviewsUsedToday: 2 })
    const { result, rerender } = renderHook(({ enabled }) => useReviewsBeforePublish('0xme', 'c1', enabled), {
      wrapper,
      initialProps: { enabled: false }
    })
    expect(api.fetchCollectionEvents).not.toHaveBeenCalled()
    rerender({ enabled: true })
    await waitFor(() => expect(result.current).toBe(2))
    rerender({ enabled: false })
    expect(result.current).toBe(2)
  })
})

describe('useRequestValidation', () => {
  it('reports unexpected failures but not the 409 the creator can act on', async () => {
    api.requestCollectionValidation.mockRejectedValueOnce(
      new BuilderServerError('A validation is already in progress for this collection', 409)
    )
    const { result } = renderHook(() => useRequestValidation('0xme'), { wrapper })
    await act(() => result.current.mutateAsync({ collection, reviewsUsedToday: 0 }).catch(() => undefined))
    expect(captureError).not.toHaveBeenCalled()

    api.requestCollectionValidation.mockRejectedValueOnce(new Error('boom'))
    await act(() => result.current.mutateAsync({ collection, reviewsUsedToday: 0 }).catch(() => undefined))
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), { flow: 'curation_validate', collectionId: 'c1' })
  })
})

describe('useAppealCuration', () => {
  it('asks for a curator review of the collection', async () => {
    api.appealCollectionCuration.mockResolvedValue(undefined)
    const { result } = renderHook(() => useAppealCuration('0xme'), { wrapper })
    await act(() => result.current.mutateAsync({ collection }))
    expect(api.appealCollectionCuration).toHaveBeenCalledWith('0xme', 'c1')
  })

  it('sends the note the creator wrote with it', async () => {
    api.appealCollectionCuration.mockResolvedValue(undefined)
    const { result } = renderHook(() => useAppealCuration('0xme'), { wrapper })
    await act(() => result.current.mutateAsync({ collection, note: 'Meant to clip' }))
    expect(api.appealCollectionCuration).toHaveBeenCalledWith('0xme', 'c1', 'Meant to clip')
  })
})

describe('usePostComment', () => {
  it('posts the comment, anchored to an item when one is given', async () => {
    api.postCollectionComment.mockResolvedValue({})
    const { result } = renderHook(() => usePostComment('0xme'), { wrapper })
    await act(() => result.current.mutateAsync({ collection, message: 'Fixed', role: 'creator' }))
    expect(api.postCollectionComment).toHaveBeenLastCalledWith('0xme', 'c1', { message: 'Fixed' })
    await act(() => result.current.mutateAsync({ collection, message: 'Legs', itemId: 'i1', role: 'curator' }))
    expect(api.postCollectionComment).toHaveBeenLastCalledWith('0xme', 'c1', { message: 'Legs', itemId: 'i1' })
  })

  it('reports a comment that could not be stored', async () => {
    api.postCollectionComment.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => usePostComment('0xme'), { wrapper })
    await act(() =>
      result.current.mutateAsync({ collection, message: 'Fixed', role: 'creator' }).catch(() => undefined)
    )
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), { flow: 'curation_comment', collectionId: 'c1' })
  })
})
