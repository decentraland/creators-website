import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChatBubbleOutlineIcon as CommentIcon,
  CheckCircleOutlineIcon as CheckIcon,
  ErrorOutlineIcon as ErrorIcon,
  InfoOutlinedIcon as InfoIcon,
  SyncIcon
} from '~/components/Icons'
import { useTranslation } from '~/intl'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import { FeatureFlag } from '~/lib/featureFlags'
import { Button } from '~/components/Button'
import { CollectionActivityModal } from '~/components/CollectionActivityModal'
import { Tooltip } from '~/components/Tooltip'
import { useAppealCuration, useRequestValidation } from '~/hooks/useCollectionEvents'
import { track } from '~/lib/analytics'
import {
  ValidationLimitError,
  isAppealAlreadyOpen,
  isCollectionBusy,
  isReviewConflict,
  isValidationRunning
} from '~/lib/builder'
import { type Collection } from '~/lib/collections'
import {
  getReviewStage,
  hasReviewConversation,
  isRejectedStage,
  isReviewLocked,
  ReviewStage,
  type CollectionCuration
} from '~/lib/curation'
import {
  countUnansweredComments,
  getAutomatedIssuesByItem,
  getCuratorReasons,
  getLatestVerdict,
  getUnansweredComment,
  VALIDATION_ATTEMPTS_PER_DAY,
  getVerdictChecks,
  hasChangesSinceVerdict,
  hasOpenAppeal,
  isApprovalFailedHandoff,
  isFinalValidationError,
  isLimitReachedHandoff,
  isUnsupportedItemsReview,
  isValidationInProgress,
  latestStageEvent,
  type CollectionEvent
} from '~/lib/events'
import { hasUpdatesSinceRejection } from '~/lib/itemSync'
import { type Item } from '~/lib/items'
import { useNotifications } from '~/lib/notifications'
import {
  AdditionalReviewModal,
  DailyLimitModal,
  RequestCuratorReviewModal,
  ReviewingModal,
  type ReviewingOutcome,
  SentForReviewModal
} from './ReviewModals'
import { AutomatedIssuesModal } from '~/components/AutomatedIssuesModal'
import { ConfirmModal } from '~/components/ConfirmModal'
import {
  dismissReviewNotice,
  markReviewModalSeen,
  wasReviewModalSeen,
  wasReviewNoticeDismissed
} from '~/lib/reviewModalMemory'
import { type ItemCheck } from '~/lib/validation'
import styles from './ReviewFlow.module.css'

/** What the running modal turns into once the review got past the validator. */
const REVIEWING_OUTCOMES: Partial<Record<ReviewStage, ReviewingOutcome>> = {
  [ReviewStage.AWAITING_CURATOR]: 'passed',
  [ReviewStage.AUTO_APPROVING]: 'approving',
  [ReviewStage.APPROVED]: 'approved'
}

/** What the page asks for: a modal (right after publishing, or at the daily limit), another automated review, or a curator's. */
export type ReviewFlowRequest = 'reviewing' | 'limit' | 'validate' | 'appeal' | 'issues' | 'activity'

type ReviewModal = Exclude<ReviewFlowRequest, 'appeal'> | 'request' | 'sent' | 'additional' | 'reasons'

type Props = {
  collection: Collection
  address: string
  curation: CollectionCuration | null
  /** `null` while the timeline is unavailable: no notice shows then, as without auto curation. */
  events: CollectionEvent[] | null
  /** Across every collection of the creator, as the server counts them. */
  reviewsUsedToday: number
  /** The day's count before this publication, shown with the new run until the published collection's timeline loads. */
  reviewsBeforePublish?: number | null
  items: Item[]
  /** Owner or collaborator: may review again and ask for a curator. */
  canManage: boolean
  request: ReviewFlowRequest | null
  onRequestHandled: () => void
  /** Only the modals the page asks for, for pages that show the review state their own way (the item editor). */
  modalsOnly?: boolean
}

/**
 * What the creator sees about a published collection's review: a one-line notice per stage, the modals the
 * review opens by itself (running, rejected, handed to a curator) and the ones the creator opens (ask a curator).
 */
export function ReviewFlow({
  collection,
  address,
  curation,
  events,
  reviewsUsedToday,
  reviewsBeforePublish = null,
  items,
  canManage,
  request,
  onRequestHandled,
  modalsOnly = false
}: Props) {
  const { t } = useTranslation()
  const automaticApproval = useFeatureFlag(FeatureFlag.AUTOMATIC_APPROVAL).enabled
  const showToast = useNotifications(state => state.showToast)
  const requestValidation = useRequestValidation(address)
  const appeal = useAppealCuration(address)
  const [modal, setModal] = useState<ReviewModal | null>(null)
  // A run started here is counted before the refreshed timeline lists it.
  const [startedRuns, setStartedRuns] = useState<number | null>(null)
  // The stage event the running modal opened on: until the refreshed timeline lists the new run, it is the last run's outcome.
  const [outcomeBefore, setOutcomeBefore] = useState<string | undefined>(undefined)

  const timeline = useMemo(() => events ?? [], [events])
  const stage = useMemo(() => getReviewStage(collection, curation, events), [collection, curation, events])
  const verdict = useMemo(() => getLatestVerdict(timeline), [timeline])
  const automatedResults = useMemo<ItemCheck[]>(() => {
    const byItem = getAutomatedIssuesByItem(timeline, items)
    return items.filter(item => byItem.has(item.id)).map(item => ({ item, issues: byItem.get(item.id)! }))
  }, [timeline, items])
  // The modal keeps what the run found after an item is saved: the item editor still opens it while the creator fixes.
  const verdictFindings = useMemo(
    () => (verdict?.payload.verdict === 'rejected' ? getVerdictChecks(verdict.payload, items) : []),
    [verdict, items]
  )
  const attemptsUsed = reviewsUsedToday
  const running = useMemo(() => isValidationInProgress(timeline), [timeline])
  const appealOpen = useMemo(() => hasOpenAppeal(timeline), [timeline])
  const cause = useMemo(() => latestStageEvent(timeline), [timeline])
  const curatorReasons = useMemo(() => getCuratorReasons(cause, timeline, items), [cause, timeline, items])
  const curatorComments = useMemo(() => countUnansweredComments(timeline, 'creator'), [timeline])
  const commentAfterStage = useMemo(() => {
    const comment = getUnansweredComment(timeline, 'creator')
    return !!comment && (!cause || timeline.indexOf(comment) < timeline.indexOf(cause))
  }, [timeline, cause])

  const open = useCallback(
    (next: ReviewModal) => {
      setModal(next)
      track('Review Modal Opened', { collectionId: collection.id, stage, modal: next })
    },
    [collection.id, stage]
  )

  const { mutate: startValidation } = requestValidation
  const validateAgain = useCallback(() => {
    if (running) {
      showToast(t('review_flow.running'), { type: 'warn' })
      return
    }
    startValidation(
      { collection, reviewsUsedToday },
      {
        onSuccess: () => {
          setStartedRuns(reviewsUsedToday + 1)
          setOutcomeBefore(cause?.id)
          open('reviewing')
        },
        onError: error => {
          if (error instanceof ValidationLimitError) {
            open('limit')
            return
          }
          setModal(null)
          if (isValidationRunning(error)) showToast(t('review_flow.running'), { type: 'warn' })
          else if (isReviewConflict(error)) showToast(t('review_flow.nothing_to_validate'), { type: 'warn' })
          else if (isCollectionBusy(error)) showToast(t('review_flow.busy'), { type: 'warn' })
          else showToast(t('review_flow.validation_error'), { type: 'error' })
        }
      }
    )
  }, [running, reviewsUsedToday, cause?.id, collection, startValidation, showToast, t, open])

  const requestReview = useCallback(() => {
    if (appealOpen) {
      showToast(t('review_flow.appeal_open'), { type: 'warn' })
      return
    }
    open('request')
  }, [appealOpen, showToast, t, open])

  useEffect(() => {
    if (!request) return
    if (request === 'validate') {
      if (running) showToast(t('review_flow.running'), { type: 'warn' })
      else open('validate')
    } else if (request === 'appeal') requestReview()
    else {
      // A first review: whatever the timeline tells is this run's.
      if (request === 'reviewing') {
        setStartedRuns(null)
        setOutcomeBefore(undefined)
      }
      open(request)
    }
    onRequestHandled()
  }, [request, running, open, requestReview, onRequestHandled, showToast, t])

  // The verdict and the hand-off announce themselves once; the notice reopens the findings any time.
  // While the creator watches the running modal, the outcome takes its place.
  const runEnded = modal === 'reviewing' && !running && !!cause && cause.id !== outcomeBefore
  const runRejected = runEnded && cause.id === verdict?.id && verdictFindings.length > 0
  // A rejection can leave nothing to list (its items were deleted); until the items load, it only looks that way.
  const rejectedWithoutFindings =
    runEnded &&
    cause.id === verdict?.id &&
    verdict.payload.verdict === 'rejected' &&
    stage === ReviewStage.REJECTED_BY_VALIDATOR &&
    items.length > 0 &&
    verdictFindings.length === 0
  useEffect(() => {
    if (!canManage) return
    if (rejectedWithoutFindings) {
      setModal(null)
      return
    }
    if (modal === 'reviewing') {
      if (!runRejected && !(runEnded && stage === ReviewStage.NEEDS_CURATOR)) return
    } else if (modal || modalsOnly) return
    const watching = modal === 'reviewing'
    if (stage === ReviewStage.REJECTED_BY_VALIDATOR && verdict && (watching || automatedResults.length > 0)) {
      const key = `verdict:${verdict.id}`
      // Another tab may have shown it already; this one still has the running modal open.
      if (!watching && wasReviewModalSeen(collection.id, key)) return
      markReviewModalSeen(collection.id, key)
      open('issues')
    } else if (stage === ReviewStage.NEEDS_CURATOR && cause && !isLimitReachedHandoff(cause)) {
      const key = `handoff:${cause.id}`
      if (!watching && wasReviewModalSeen(collection.id, key)) return
      markReviewModalSeen(collection.id, key)
      open('additional')
    }
  }, [
    modal,
    runEnded,
    runRejected,
    rejectedWithoutFindings,
    canManage,
    modalsOnly,
    stage,
    verdict,
    automatedResults.length,
    cause,
    collection.id,
    open
  ])

  // Once a curator's feedback was read, its notice goes away: the feedback stays in the activity and the editor.
  const noticeKey =
    stage === ReviewStage.REJECTED_BY_CURATOR && curation ? `fixes:${curation.id}:${curation.updatedAt}` : null
  const [, setDismissed] = useState(0)
  // The validator's rejection keeps its notice until an item is saved or added: then the page asks for the next review.
  const contentChanged = useMemo(
    () => stage === ReviewStage.REJECTED_BY_VALIDATOR && hasChangesSinceVerdict(timeline, items),
    [stage, timeline, items]
  )
  const noticeDismissed = contentChanged || (noticeKey !== null && wasReviewNoticeDismissed(collection.id, noticeKey))

  const close = () => {
    if (noticeKey && modal === 'activity') {
      dismissReviewNotice(collection.id, noticeKey)
      setDismissed(count => count + 1)
    }
    setModal(null)
    appeal.reset()
  }

  function confirmReview(note: string) {
    appeal.mutate({ collection, note: note || undefined }, { onSuccess: () => open('sent') })
  }

  /** From the limit modal: its copy already says what a curator review means, so it asks without a second dialog. */
  function requestReviewNow() {
    if (appealOpen) {
      showToast(t('review_flow.appeal_open'), { type: 'warn' })
      return
    }
    confirmReview('')
  }

  const appealError = isAppealAlreadyOpen(appeal.error)
    ? t('review_flow.appeal_open')
    : isCollectionBusy(appeal.error)
      ? t('review_flow.busy')
      : appeal.isError
        ? t('review_flow.appeal_error')
        : null
  // Only a rejection can be sent to a curator; the limit modal on submitted changes just says to wait.
  const canAppeal = canManage && isRejectedStage(stage)

  function countRunsToday(): number | null {
    if (startedRuns !== null) return Math.max(attemptsUsed, startedRuns)
    if (events) return attemptsUsed
    return reviewsBeforePublish !== null ? reviewsBeforePublish + 1 : null
  }

  const modals = (
    <>
      {modal === 'reviewing' && (
        <ReviewingModal
          attemptsUsed={countRunsToday()}
          outcome={(runEnded && stage && REVIEWING_OUTCOMES[stage]) || null}
          onDone={close}
        />
      )}
      {modal === 'validate' && (
        <ConfirmModal
          icon={<SyncIcon />}
          title={t('collection_detail_page.request_review.title')}
          description={t(
            automaticApproval
              ? 'collection_detail_page.request_review.description_automated_approval'
              : 'collection_detail_page.request_review.description_automated'
          )}
          busy={requestValidation.isPending}
          onClose={close}
          cancel={{
            label: t('collection_detail_page.request_review.cancel'),
            onClick: close,
            testId: 'validate-again-cancel'
          }}
          confirm={{
            label: t('collection_detail_page.request_review.confirm'),
            onClick: validateAgain,
            testId: 'validate-again-confirm'
          }}
          testId="validate-again-modal"
        />
      )}
      {modal === 'issues' && (
        <AutomatedIssuesModal
          results={verdictFindings}
          onRequestReview={canManage ? requestReview : undefined}
          onClose={close}
        />
      )}
      {modal === 'reasons' && <AutomatedIssuesModal variant="reasons" results={curatorReasons} onClose={close} />}
      {modal === 'request' && (
        <RequestCuratorReviewModal
          afterFixes={stage === ReviewStage.REJECTED_BY_CURATOR}
          busy={appeal.isPending}
          error={appealError}
          onConfirm={confirmReview}
          onClose={close}
        />
      )}
      {modal === 'sent' && <SentForReviewModal onDone={close} />}
      {modal === 'limit' && (
        <DailyLimitModal
          // Only the server's refusal opens it, and the cached count may not include the other collections' runs yet.
          attemptsUsed={Math.max(attemptsUsed, VALIDATION_ATTEMPTS_PER_DAY)}
          busy={appeal.isPending}
          error={appealError}
          onRequestReview={canAppeal ? requestReviewNow : undefined}
          onClose={close}
        />
      )}
      {modal === 'additional' && (
        <AdditionalReviewModal approvalFailed={isApprovalFailedHandoff(cause)} onDone={close} />
      )}
      {modal === 'activity' && (
        <CollectionActivityModal
          collection={collection}
          address={address}
          items={items}
          commentAs={canManage && hasReviewConversation(curation) ? 'creator' : undefined}
          onRequestReview={canManage && stage === ReviewStage.REJECTED_BY_VALIDATOR ? requestReview : undefined}
          onClose={close}
        />
      )}
    </>
  )

  if (modalsOnly || !collection.isPublished) return modals

  let text: string | null = null
  let tone: 'info' | 'success' | 'error' | undefined
  switch (stage) {
    case ReviewStage.AUTOMATED_REVIEWING:
      text = t('review_flow.notice.automated_reviewing')
      tone = 'info'
      break
    case ReviewStage.AUTO_APPROVING:
      text = t('review_flow.notice.auto_approving')
      tone = 'info'
      break
    case ReviewStage.AWAITING_CURATOR: {
      // After a curator's rejection the validator only informs, so whatever it says is not the creator's outcome.
      const passed = cause?.type === 'review.automated_passed'
      // With automatic approval, a pass that waits for a curator has items the validator could not clear on its own.
      text = t(
        passed
          ? automaticApproval
            ? 'review_flow.notice.awaiting_curator_items'
            : 'review_flow.notice.awaiting_curator'
          : 'review_flow.notice.human_review'
      )
      tone = passed ? 'success' : 'info'
      break
    }
    case ReviewStage.NEEDS_CURATOR:
      // The creator chose the curator at the daily limit: the Under review pill says it, as after an appeal.
      if (isLimitReachedHandoff(cause)) break
      text = t(
        // With reasons to read, nothing failed: the items always go to a curator.
        (isUnsupportedItemsReview(cause) && curatorReasons.length === 0) || isFinalValidationError(cause)
          ? 'review_flow.notice.needs_curator'
          : 'review_flow.notice.human_review'
      )
      tone = 'info'
      break
    case ReviewStage.REJECTED_BY_VALIDATOR:
      text = t('review_flow.notice.rejected_by_validator')
      tone = 'error'
      break
    case ReviewStage.REJECTED_BY_CURATOR:
      text = t('review_flow.notice.rejected_by_curator')
      tone = 'error'
      break
  }
  // The newer of the stage's outcome and the curator's unanswered comment leads the notice; the count stays either way.
  const commentIsNewer = curatorComments > 0 && commentAfterStage
  const withCurator = stage === ReviewStage.AWAITING_CURATOR || stage === ReviewStage.NEEDS_CURATOR
  // A read or outdated rejection leaves only the comments hint, if a curator wrote since; an older comment brings the outcome back.
  const outcomeHidden = noticeDismissed && (curatorComments === 0 || commentIsNewer)
  if (outcomeHidden || (withCurator && canManage && commentIsNewer)) {
    text = null
    tone = 'info'
  }
  if (!text && curatorComments === 0) return modals

  // The findings modal carries the creator's next steps, so the notice only opens it.
  const hasIssues = !outcomeHidden && stage === ReviewStage.REJECTED_BY_VALIDATOR && verdictFindings.length > 0
  // Why it waits for a curator, while the notice says so.
  const hasReasons = text !== null && withCurator && curatorReasons.length > 0
  // A curator's reasons and message are read in the activity, and the next review is asked for from the page.
  const curatorFixes = !outcomeHidden && stage === ReviewStage.REJECTED_BY_CURATOR
  // Reading the feedback comes first; once items were updated, asking for the review does.
  const fixesMade = curatorFixes && hasUpdatesSinceRejection(curation, items)
  // Only a curator's unanswered comments are flagged here; writing first is done from the activity.
  const canReply = canManage && events !== null && curatorComments > 0
  const commentsHint = t('review_flow.notice.curator_comments', { count: curatorComments })
  const otherAction = hasIssues || hasReasons || curatorFixes

  return (
    <>
      <div
        className={styles.notice}
        data-testid="review-notice"
        data-stage={(!outcomeHidden && stage) || undefined}
        data-tone={tone ?? 'info'}
      >
        <p className={styles.noticeText}>
          {tone === 'error' ? (
            <ErrorIcon fontSize="small" aria-hidden />
          ) : tone === 'success' ? (
            <CheckIcon fontSize="small" aria-hidden />
          ) : (
            <InfoIcon fontSize="small" aria-hidden />
          )}
          <span>{text ?? commentsHint}</span>
        </p>
        {isReviewLocked(stage) && (
          <span className={styles.noticeSpinner} data-testid="review-notice-spinner" aria-hidden />
        )}
        {(otherAction || canReply) && (
          <div className={styles.noticeActions}>
            {/* Next to another action the count itself opens the comments, so the notice keeps one button. */}
            {canReply && otherAction && (
              <Tooltip
                content={t('review_flow.view_comments', { count: curatorComments })}
                asChild
                testId="review-comment-count-tooltip"
              >
                <button
                  type="button"
                  className={styles.commentCount}
                  data-testid="review-comment-count"
                  aria-label={commentsHint}
                  onClick={() => open('activity')}
                >
                  <CommentIcon fontSize="small" aria-hidden />
                  {curatorComments}
                </button>
              </Tooltip>
            )}
            {hasIssues && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="review-see-issues"
                onClick={() => open('issues')}
              >
                {t('review_flow.issues.see')}
              </Button>
            )}
            {hasReasons && (
              <Button
                type="button"
                variant="dark"
                size="sm"
                data-testid="review-see-reasons"
                onClick={() => open('reasons')}
              >
                {t('review_flow.reasons.see')}
              </Button>
            )}
            {curatorFixes && (
              <Button
                type="button"
                variant={fixesMade ? 'dark' : 'primary'}
                size="sm"
                data-testid="review-view-feedback"
                onClick={() => open('activity')}
              >
                {t('review_flow.issues.see')}
              </Button>
            )}
            {canReply && !otherAction && (
              <>
                <Tooltip content={commentsHint} describeChild asChild testId="review-comment-count-tooltip">
                  <span className={styles.commentCount} tabIndex={0} data-testid="review-comment-count">
                    <CommentIcon fontSize="small" aria-hidden />
                    {curatorComments}
                  </span>
                </Tooltip>
                <Button
                  type="button"
                  variant="dark"
                  size="sm"
                  data-testid="review-reply"
                  onClick={() => open('activity')}
                >
                  {t('review_flow.view_comments', { count: curatorComments })}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {modals}
    </>
  )
}
