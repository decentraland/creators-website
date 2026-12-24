import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from '~/intl'
import { AutomatedIssuesModal } from '~/components/AutomatedIssuesModal'
import { AutomatedVerdictModal } from '~/components/AutomatedVerdictModal'
import { Button } from '~/components/Button'
import { Modal } from '~/components/Modal'
import { useCollectionEvents } from '~/hooks/useCollectionEvents'
import { useCommittee } from '~/hooks/useCommittee'
import { track } from '~/lib/analytics'
import { type Collection } from '~/lib/collections'
import {
  APPROVAL_DECLINED_EVENT_TYPE,
  type CollectionEvent,
  type ReviewParty,
  getCuratorApproval,
  getCuratorReasons,
  getLatestVerdict,
  getPassesLeftToCurator,
  getVerdictChecks,
  latestStageEvent,
  toCuratorVerdict
} from '~/lib/events'
import { type Item } from '~/lib/items'
import { CommentComposer } from './CommentComposer'
import { EventRow } from './EventRow'
import styles from './CollectionActivityModal.module.css'

type Props = {
  collection: Collection
  address: string
  /** The collection's items, when the caller has them, so findings show item names. */
  items?: Item[]
  /** The side the viewer writes as: the collection's role holders as its creator, the committee as a curator. Without it they only read. */
  commentAs?: ReviewParty
  /** Asks a curator from the findings of the run that rejected the collection, the latest one. */
  onRequestReview?: () => void
  onClose: () => void
}

/** A run left something for the curator to read: an item it failed, could not check or left to a curator. */
function hasUnpassedItems(event: CollectionEvent): boolean {
  return (
    Array.isArray(event.payload.items) && event.payload.items.some(item => item.passed !== true || item.needsCurator)
  )
}

/** The collection's review timeline, newest first, and the box creators and curators write to each other from. */
export function CollectionActivityModal({
  collection,
  address,
  items = [],
  commentAs,
  onRequestReview,
  onClose
}: Props) {
  const { t } = useTranslation()
  const { isCurator } = useCommittee(address)
  const query = useCollectionEvents(address, collection)
  const { isLoading, isAvailable, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, refetch } =
    query
  // The approval's start says nothing a creator acts on: its end, approved or failed, has its own row. A refusal to
  // approve is the committee's alone.
  const events = useMemo(
    () =>
      (query.events ?? []).filter(
        event =>
          event.type !== 'review.approval_requested' && (isCurator || event.type !== APPROVAL_DECLINED_EVENT_TYPE)
      ),
    [query.events, isCurator]
  )
  // A failed "Load more" keeps what is loaded on screen; only a failed first page empties the modal.
  const isError = query.isError && !isFetchNextPageError
  // Creators read a run's findings in the modal that announced them; curators in the one their review bar opens.
  const [findingsOf, setFindingsOf] = useState<CollectionEvent | null>(null)
  const checksByEvent = useMemo(
    () =>
      new Map(
        (query.events ?? [])
          .filter(event => event.type === 'review.automated_rejected')
          .map(event => [event.id, getVerdictChecks(event.payload, items)] as const)
          .filter(([, checks]) => checks.length > 0)
      ),
    [query.events, items]
  )
  // Only on the run the review stands on, like the notice: once a curator decided, they are no longer why it waits.
  const curatorReasons = useMemo(() => getCuratorReasons(query.events ?? [], items), [query.events, items])
  const reasonsEventId = useMemo(
    () => (curatorReasons.length > 0 ? latestStageEvent(query.events ?? [])?.id : undefined),
    [curatorReasons, query.events]
  )
  const passesLeftToCurator = useMemo(() => getPassesLeftToCurator(query.events ?? []), [query.events])
  const curatorVerdict = useMemo(
    () => (isCurator && findingsOf ? toCuratorVerdict(findingsOf) : null),
    [isCurator, findingsOf]
  )
  const latestVerdictId = useMemo(() => getLatestVerdict(query.events ?? [])?.id, [query.events])

  useEffect(() => {
    track('Open activity', { collectionId: collection.id })
  }, [collection.id])

  const composer = commentAs && isAvailable && (
    <CommentComposer collection={collection} address={address} role={commentAs} />
  )

  return (
    <Modal title={t('activity_modal.title')} onClose={onClose} size="large" testId="activity-modal">
      <div className={styles.body}>
        {isLoading ? (
          <ol className={styles.timeline} aria-busy="true" data-testid="activity-loading">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className={`${styles.skeletonRow} skeleton`} />
            ))}
          </ol>
        ) : isError ? (
          <>
            <p className={styles.state} data-testid="activity-error">
              {t('activity_modal.error')}
            </p>
            <div className={styles.stateActions}>
              <Button type="button" variant="secondary" onClick={() => void refetch()}>
                {t('activity_modal.retry')}
              </Button>
            </div>
          </>
        ) : !isAvailable ? (
          <p className={styles.state} data-testid="activity-unavailable">
            {t('activity_modal.unavailable')}
          </p>
        ) : events.length === 0 ? (
          <>
            {composer}
            <p className={styles.state} data-testid="activity-empty">
              {t('activity_modal.empty')}
            </p>
          </>
        ) : (
          <>
            {composer}
            <ol className={styles.timeline} data-testid="activity-timeline">
              {events.map(event => (
                <EventRow
                  key={event.id}
                  event={event}
                  items={items}
                  isCurator={isCurator}
                  leftToCurator={passesLeftToCurator.has(event.id)}
                  onShowFindings={
                    (isCurator ? hasUnpassedItems(event) : checksByEvent.has(event.id) || event.id === reasonsEventId)
                      ? () => setFindingsOf(event)
                      : undefined
                  }
                  isReasons={!isCurator && event.id === reasonsEventId}
                />
              ))}
            </ol>
            {isFetchNextPageError && (
              <p className={styles.state} data-testid="activity-load-more-error">
                {t('activity_modal.error')}
              </p>
            )}
            {hasNextPage && (
              <div className={styles.more}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={isFetchingNextPage}
                  data-testid="activity-load-more"
                  onClick={() => void fetchNextPage()}
                >
                  {t(isFetchNextPageError ? 'activity_modal.retry' : 'activity_modal.load_more')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {curatorVerdict ? (
        <AutomatedVerdictModal
          verdict={curatorVerdict}
          declined={getCuratorApproval(query.events ?? [], curatorVerdict)?.declined}
          items={items}
          onClose={() => setFindingsOf(null)}
        />
      ) : (
        findingsOf &&
        (checksByEvent.has(findingsOf.id) || findingsOf.id === reasonsEventId) && (
          <AutomatedIssuesModal
            results={checksByEvent.get(findingsOf.id) ?? curatorReasons}
            variant={checksByEvent.has(findingsOf.id) ? 'issues' : 'reasons'}
            onRequestReview={
              findingsOf.id === latestVerdictId && checksByEvent.has(findingsOf.id) ? onRequestReview : undefined
            }
            onClose={() => setFindingsOf(null)}
          />
        )
      )}
    </Modal>
  )
}
