import { useEffect, useMemo, useRef } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { errorCode, track } from '~/lib/analytics'
import {
  BuilderServerError,
  isCollectionBusy,
  isReviewConflict,
  ValidationLimitError,
  appealCollectionCuration,
  fetchCollectionEvents,
  postCollectionComment,
  requestCollectionValidation
} from '~/lib/builder'
import { type Collection } from '~/lib/collections'
import { isApprovalIndexLagging } from '~/lib/curation'
import {
  collectionCurationKey,
  collectionEventsKey,
  refreshAutomaticApproval,
  refreshReview,
  useCollectionCuration
} from '~/hooks/useCuration'
import { allCollectionItemsKey } from '~/hooks/useCollection'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import {
  VALIDATION_ATTEMPTS_PER_DAY,
  isApprovalFailedHandoff,
  isAutomaticApproval,
  isServerWorking,
  latestStageEvent,
  type CollectionEvent,
  type ReviewParty
} from '~/lib/events'
import { FeatureFlag } from '~/lib/featureFlags'
import { captureError } from '~/lib/monitoring'

/**
 * Enough rows for the stage, the latest verdict and today's attempts in the first page. The server offsets
 * by `limit * (page - 1)`, so every page must ask for the same size or they overlap.
 */
const EVENTS_PAGE_SIZE = 50

/** While the server reviews or approves by itself, the page polls so the outcome shows without a reload. */
const RUNNING_POLL_MS = 10_000

/** How many times an automatic approval is reread while its request keeps coming back pending. */
const APPROVAL_READ_ATTEMPTS = 6

type EventsPage = Awaited<ReturnType<typeof fetchCollectionEvents>> & { available: boolean }

/** A server without the timeline (404) is not an error: it reads as "no timeline", never as an empty one. */
async function fetchPage(address: string, collectionId: string, page: number, limit: number): Promise<EventsPage> {
  try {
    return { ...(await fetchCollectionEvents(address, collectionId, { page, limit })), available: true }
  } catch (error) {
    if (error instanceof BuilderServerError && error.status === 404) {
      return { results: [], total: 0, page, limit, reviewsUsedToday: 0, available: false }
    }
    throw error
  }
}

/** Offset paging over a newest-first list repeats a row when an event lands between two pages. */
function dedupe(events: CollectionEvent[]): CollectionEvent[] {
  const seen = new Set<string>()
  return events.filter(event => (seen.has(event.id) ? false : (seen.add(event.id), true)))
}

/**
 * The collection's timeline, newest first, page by page, behind the review flow's flag. `events` is `null`
 * until the timeline is known to exist (flag on, first page loaded, server serves it), so every consumer
 * falls back to the legacy curation state meanwhile. `pages[0]` doubles as the source of the review stage
 * and the validator's verdict.
 */
export function useCollectionEvents(address: string | undefined, collection: Collection | undefined, enabled = true) {
  const flag = useFeatureFlag(FeatureFlag.AUTO_CURATION_REVIEW_FLOW)
  const queryClient = useQueryClient()
  const collectionId = collection?.id
  const query = useInfiniteQuery({
    queryKey: collectionEventsKey(address, collectionId),
    queryFn: ({ pageParam }) => fetchPage(address!, collectionId!, pageParam, EVENTS_PAGE_SIZE),
    initialPageParam: 1,
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.results.length, 0)
      return loaded < lastPage.total && lastPage.results.length > 0 ? pages.length + 1 : undefined
    },
    enabled: !!address && !!collection?.isPublished && enabled && flag.enabled,
    staleTime: 30_000,
    refetchInterval: current => {
      const first = current.state.data?.pages[0]?.results
      return first && isServerWorking(first) ? RUNNING_POLL_MS : false
    }
  })
  // Every surface falls back to the legacy state on a failure, so this is the one place that reports it.
  useEffect(() => {
    if (query.isError) captureError(query.error, { flow: 'curation_events', collectionId })
  }, [query.isError, query.error, collectionId])

  const events = useMemo<CollectionEvent[] | null>(() => {
    const pages = query.data?.pages
    if (!pages?.length || !pages[0].available) return null
    return dedupe(pages.flatMap(page => page.results))
  }, [query.data])

  // An outcome that lands while polling also changed the request: refresh it so the stage and the pill agree.
  const latestId = events?.[0]?.id
  // The request is only read next to a timeline, so a surface without one asks for nothing more.
  const request = useCollectionCuration(events ? address : undefined, collection).data
  const latestStage = useMemo(() => latestStageEvent(events ?? []), [events])
  const approval = isAutomaticApproval(latestStage) ? latestStage : undefined
  const approvalUnread = !!approval && request?.status === 'pending' && approval.createdAt >= request.createdAt
  const indexLagging = !!approval && !!collection && isApprovalIndexLagging(collection, request ?? null, approval)
  // The server records the approval once the chain has it, so the page doesn't wait for the index to say so.
  useEffect(() => {
    if (!indexLagging) return
    queryClient.setQueryData<Collection>(
      ['collection', address, collectionId],
      current => current && { ...current, isApproved: true }
    )
  }, [indexLagging, address, collectionId, queryClient])
  const approvalFailed = isApprovalFailedHandoff(latestStage)
  const seenLatest = useRef(latestId)
  useEffect(() => {
    if (seenLatest.current === latestId) return
    const wasLoaded = seenLatest.current !== undefined
    seenLatest.current = latestId
    // An automatic approval rereads the request itself, once the collection shows it.
    if (!wasLoaded || approvalUnread) return
    void queryClient.invalidateQueries({ queryKey: collectionCurationKey(address, collectionId) })
    if (!approvalFailed) return
    // The steps it did finish changed the items on chain, and the curator's approval is planned from these.
    void queryClient.invalidateQueries({ queryKey: allCollectionItemsKey(address, collectionId) })
    void queryClient.invalidateQueries({ queryKey: ['item-entities', collectionId] })
  }, [latestId, approvalUnread, approvalFailed, address, collectionId, queryClient])
  // A query, so the surfaces on the same timeline share one wait and a request still pending is retried.
  useQuery({
    queryKey: ['automatic-approval', address, collectionId, approval?.id],
    queryFn: () => refreshAutomaticApproval(queryClient, address!, collectionId!, approval!.createdAt),
    enabled: approvalUnread || indexLagging,
    staleTime: 0,
    refetchInterval: current => current.state.dataUpdateCount < APPROVAL_READ_ATTEMPTS && RUNNING_POLL_MS
  })

  return {
    ...query,
    events,
    isAvailable: events !== null,
    reviewsUsedToday: query.data?.pages[0]?.reviewsUsedToday ?? 0
  }
}

/**
 * The day's automated reviews before a publication: the collection's own timeline is only read once it is
 * published. Keyed apart from the timeline, so the publication's refresh can't count the new run into it.
 */
export function useReviewsBeforePublish(
  address: string | undefined,
  collectionId: string | undefined,
  enabled: boolean
): number | null {
  const flag = useFeatureFlag(FeatureFlag.AUTO_CURATION_REVIEW_FLOW)
  const query = useQuery({
    queryKey: ['reviews-before-publish', address, collectionId],
    queryFn: async () => {
      const page = await fetchPage(address!, collectionId!, 1, 1)
      return page.available ? page.reviewsUsedToday : null
    },
    enabled: !!address && !!collectionId && enabled && flag.enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  })
  return query.data ?? null
}

/**
 * Enough of the newest events to tell the stage: a day's informational runs (five, a start and an outcome each) and
 * the assignments, changes and comments around them sit on top of the telling one.
 */
const RECENT_EVENTS_LIMIT = 30

/** The newest few events, for list rows that need the stage and nothing else; `null` without a timeline. */
export function useRecentCollectionEvents(
  address: string | undefined,
  collectionId: string | undefined,
  enabled: boolean
) {
  const flag = useFeatureFlag(FeatureFlag.AUTO_CURATION_REVIEW_FLOW)
  const query = useQuery({
    queryKey: [...collectionEventsKey(address, collectionId), 'recent'],
    queryFn: async (): Promise<CollectionEvent[] | null> => {
      const page = await fetchPage(address!, collectionId!, 1, RECENT_EVENTS_LIMIT)
      return page.available ? page.results : null
    },
    enabled: !!address && !!collectionId && enabled && flag.enabled,
    staleTime: 30_000
  })
  return { ...query, flagEnabled: flag.enabled }
}

function useRefreshReview(address: string | undefined) {
  const queryClient = useQueryClient()
  return (collectionId: string) => refreshReview(queryClient, address, collectionId)
}

export type RequestValidationVariables = { collection: Collection; reviewsUsedToday: number }

/** The creator's "Review again". 409 and 429 are answers the creator can act on, not failures to report. */
export function useRequestValidation(address: string | undefined) {
  const refresh = useRefreshReview(address)
  return useMutation({
    mutationFn: ({ collection }: RequestValidationVariables) => {
      if (!address) throw new Error('Wallet disconnected')
      return requestCollectionValidation(address, collection.id)
    },
    onSuccess: (_, { collection, reviewsUsedToday }) => {
      track('Request validation', {
        collectionId: collection.id,
        attempts_left: Math.max(0, VALIDATION_ATTEMPTS_PER_DAY - reviewsUsedToday - 1)
      })
      refresh(collection.id)
    },
    onError: (error, { collection }) => {
      track('Request validation error', { collectionId: collection.id, error: errorCode(error) })
      const expected = error instanceof ValidationLimitError || isReviewConflict(error) || isCollectionBusy(error)
      if (expected) refresh(collection.id)
      else captureError(error, { flow: 'curation_validate', collectionId: collection.id })
    }
  })
}

export type AppealVariables = { collection: Collection; note?: string }

/** The creator's "Request curator review": sends the rejection back to the committee. */
export function useAppealCuration(address: string | undefined) {
  const refresh = useRefreshReview(address)
  return useMutation({
    mutationFn: ({ collection, note }: AppealVariables) => {
      if (!address) throw new Error('Wallet disconnected')
      return note
        ? appealCollectionCuration(address, collection.id, note)
        : appealCollectionCuration(address, collection.id)
    },
    onSuccess: (_, { collection, note }) => {
      track('Appeal curation', { collectionId: collection.id, has_note: !!note })
      refresh(collection.id)
    },
    onError: (error, { collection }) => {
      track('Appeal curation error', { collectionId: collection.id, error: errorCode(error) })
      if (isReviewConflict(error) || isCollectionBusy(error)) refresh(collection.id)
      else captureError(error, { flow: 'curation_appeal', collectionId: collection.id })
    }
  })
}

export type CommentVariables = {
  collection: Collection
  message: string
  itemId?: string
  /** Which side of the review is writing. */
  role: ReviewParty
}

/** Writes a comment on the collection's review timeline, for the creator's side and the committee alike. */
export function usePostComment(address: string | undefined) {
  const refresh = useRefreshReview(address)
  return useMutation({
    mutationFn: ({ collection, message, itemId }: CommentVariables) => {
      if (!address) throw new Error('Wallet disconnected')
      return postCollectionComment(address, collection.id, itemId ? { message, itemId } : { message })
    },
    onSuccess: (_, { collection, role, itemId, message }) => {
      track('Post review comment', { collectionId: collection.id, role, has_item: !!itemId, length: message.length })
      refresh(collection.id)
    },
    onError: (error, { collection, role }) => {
      track('Post review comment error', { collectionId: collection.id, role, error: errorCode(error) })
      // A 409 is the review closing under the writer (approved meanwhile): fresh state hides the composer.
      if (isCollectionBusy(error) || isReviewConflict(error)) refresh(collection.id)
      else captureError(error, { flow: 'curation_comment', collectionId: collection.id })
    }
  })
}
