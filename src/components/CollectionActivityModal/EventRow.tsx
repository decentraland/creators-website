import { useMemo } from 'react'
import { useIntl } from 'react-intl'
import { useTranslation } from '~/intl'
import { AutomatedReviewIcon } from '~/components/AutomatedReviewIcon'
import { ProfileBadge } from '~/components/ProfileBadge'
import {
  APPROVAL_DECLINED_EVENT_TYPE,
  COLLECTION_EVENT_TYPES,
  countFailedItems,
  isApprovalFailedHandoff,
  isRejectReasonCode,
  isLimitReachedHandoff,
  isUnsupportedItemsReview,
  isValidationTrigger,
  type CollectionEvent,
  isFinalValidationError
} from '~/lib/events'
import { shortenAddress } from '~/lib/address'
import { type Item } from '~/lib/items'
import { formatTimeAgo } from '~/lib/time'
import { useProfile } from '~/hooks/useProfile'
import styles from './CollectionActivityModal.module.css'

type Props = {
  event: CollectionEvent
  items: Item[]
  /** Committee members read that a run failed; creators that it restarted. */
  isCurator: boolean
  /** A pass the server did not go on to approve by itself. */
  leftToCurator?: boolean
  /** Set when the run has findings the viewer can open. */
  onShowFindings?: () => void
  /** They are why a curator reviews the items, not problems found. */
  isReasons?: boolean
}

/** Types whose line reads as "{actor} did X"; the rest are system sentences without a subject. */
const ACTOR_LED = new Set([
  'collection.published',
  'review.appeal_requested',
  'review.assigned',
  'review.approved',
  'review.rejected',
  'changes.submitted',
  'review.comment',
  'collection.disabled'
])

const OUTCOMES: Record<string, 'passed' | 'rejected' | undefined> = {
  'review.automated_passed': 'passed',
  'review.approved': 'passed',
  'review.automated_rejected': 'rejected',
  'review.rejected': 'rejected'
}

function AssigneeName({ address }: { address: string }) {
  const { data: profile } = useProfile(address)
  return <>{profile?.name || shortenAddress(address)}</>
}

export function EventRow({ event, items, isCurator, leftToCurator = false, onShowFindings, isReasons = false }: Props) {
  const { t } = useTranslation()
  const intl = useIntl()
  const { payload } = event
  const reasons = useMemo(() => (payload.rejectionReasons ?? []).filter(isRejectReasonCode), [payload.rejectionReasons])
  // The system's reason, for the curator who takes over; the server sends it to the committee only.
  const failureDetail = !isCurator
    ? undefined
    : isApprovalFailedHandoff(event)
      ? payload.detail
      : event.type === APPROVAL_DECLINED_EVENT_TYPE
        ? payload.reason
        : undefined
  const known = (COLLECTION_EVENT_TYPES as readonly string[]).includes(event.type)

  function line() {
    switch (event.type) {
      case 'review.automated_started':
        return t(`activity_modal.event.review.automated_started${payload.informational ? '_informational' : ''}`, {
          trigger: t(`activity_modal.trigger.${isValidationTrigger(payload.trigger) ? payload.trigger : 'publish'}`)
        })
      case 'review.automated_passed':
        if (leftToCurator) return t('activity_modal.event.review.automated_passed_curator')
        return t(`activity_modal.event.review.automated_passed${payload.informational ? '_informational' : ''}`)
      case 'review.automated_rejected':
        return t(`activity_modal.event.review.automated_rejected${payload.informational ? '_informational' : ''}`, {
          count: countFailedItems(Array.isArray(payload.items) ? payload.items : [])
        })
      case 'review.automated_error':
        if (isFinalValidationError(event)) return t('activity_modal.event.review.automated_error_final')
        return t(
          isCurator
            ? 'activity_modal.event.review.automated_error_curator'
            : 'activity_modal.event.review.automated_error'
        )
      case 'review.human_required':
        if (isUnsupportedItemsReview(event)) return t('activity_modal.event.review.human_required_unsupported')
        if (isApprovalFailedHandoff(event))
          return t(
            isCurator
              ? 'activity_modal.event.review.human_required_approval_failed_curator'
              : 'activity_modal.event.review.human_required_approval_failed'
          )
        if (isLimitReachedHandoff(event)) return t('activity_modal.event.review.human_required_limit')
        if (isFinalValidationError(event)) return t('activity_modal.event.review.automated_error_final')
        return t('activity_modal.event.review.human_required')
      case 'review.assigned':
        return payload.assignee
          ? intl.formatMessage(
              { id: 'activity_modal.event.review.assigned' },
              { assignee: <AssigneeName key="assignee" address={payload.assignee} /> }
            )
          : t('activity_modal.event.review.unassigned')
      case 'changes.submitted':
        return t('activity_modal.event.changes.submitted', { count: payload.itemIds?.length ?? 0 })
      default:
        return known ? t(`activity_modal.event.${event.type}`) : t('activity_modal.event.unknown', { type: event.type })
    }
  }

  // Every decision on the collection, automated or a curator's, leads with the same pass/fail mark.
  const outcome = OUTCOMES[event.type]
  const actor =
    event.actorAddress && (event.actor === 'creator' || event.actor === 'curator') ? (
      <ProfileBadge address={event.actorAddress} testId="activity-actor" />
    ) : (
      <span className={styles.actor} data-testid="activity-actor">
        {t(event.actor === 'validator' ? 'activity_modal.actor.validator' : 'activity_modal.actor.system')}
      </span>
    )
  const quote = payload.rejectionMessage ?? payload.message ?? payload.note
  const aboutItem = useMemo(
    () => (payload.itemId ? items.find(item => item.id === payload.itemId) : undefined),
    [payload.itemId, items]
  )

  return (
    <li className={styles.row} data-testid="activity-event" data-type={event.type}>
      <div className={styles.line}>
        {outcome && <AutomatedReviewIcon status={outcome} />}
        {ACTOR_LED.has(event.type) && actor}
        <span data-testid="activity-line">{line()}</span>
      </div>
      <time
        className={styles.time}
        dateTime={new Date(event.createdAt).toISOString()}
        title={intl.formatDate(event.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
      >
        {formatTimeAgo(event.createdAt, intl.locale)}
      </time>
      {(reasons.length > 0 || quote || failureDetail || onShowFindings) && (
        <div className={styles.details}>
          {aboutItem && (
            <span className={styles.itemTag} data-testid="activity-item">
              {aboutItem.name}
            </span>
          )}
          {reasons.length > 0 && (
            <ul className={styles.reasons} data-testid="activity-reasons">
              {reasons.map(code => (
                <li className={styles.reason} key={code}>
                  {t(`reject_reason.${code}`)}
                </li>
              ))}
            </ul>
          )}
          {quote && (
            <blockquote className={styles.quote} data-testid="activity-quote">
              {quote}
            </blockquote>
          )}
          {failureDetail && (
            <p className={styles.quote} data-testid="activity-failure-detail">
              {failureDetail}
            </p>
          )}
          {onShowFindings && (
            <button
              className={styles.toggle}
              type="button"
              data-testid="activity-toggle-findings"
              onClick={onShowFindings}
            >
              {t(isReasons ? 'review_flow.reasons.see' : 'activity_modal.show_findings')}
            </button>
          )}
        </div>
      )}
    </li>
  )
}
