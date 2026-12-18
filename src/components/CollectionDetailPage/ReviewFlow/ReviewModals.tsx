import { useMemo, useState } from 'react'
import { InfoOutlinedIcon as InfoIcon, ReportProblemOutlinedIcon as ErrorIcon } from '~/components/Icons'
import reviewArt from '~/assets/publish-success.png'
import limitArt from '~/assets/review-limit.png'
import { ConfirmModal } from '~/components/ConfirmModal'
import { NoteField } from '~/components/NoteField'
import { SuccessModal } from '~/components/SuccessModal'
import { Tooltip } from '~/components/Tooltip'
import { useTranslation } from '~/intl'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import { FeatureFlag } from '~/lib/featureFlags'
import { NOTE_MAX_LENGTH, VALIDATION_ATTEMPTS_PER_DAY, getValidationResetIn } from '~/lib/events'
import styles from './ReviewFlow.module.css'

type AttemptsProps = { used: number; testId: string }

/** "Automated reviews: N of 5 used today", under the copy of the review modals, with how the limit works. */
function Attempts({ used, testId }: AttemptsProps) {
  const { t } = useTranslation()
  return (
    <div className={styles.attempts}>
      <span data-testid={testId}>
        {t('review_flow.attempts', {
          used: Math.min(used, VALIDATION_ATTEMPTS_PER_DAY),
          max: VALIDATION_ATTEMPTS_PER_DAY
        })}
      </span>
      <Tooltip
        content={t('review_flow.attempts_tooltip', { max: VALIDATION_ATTEMPTS_PER_DAY })}
        testId={`${testId}-tooltip`}
      >
        <InfoIcon fontSize="inherit" aria-label={t('review_flow.attempts_info')} />
      </Tooltip>
    </div>
  )
}

/** A pass waits for a curator (`passed`), or is approved automatically (`approving`, then `approved`). */
export type ReviewingOutcome = 'passed' | 'approving' | 'approved'

type ReviewingProps = {
  attemptsUsed: number | null
  /** How far the review got while the modal was open; `null` while it runs. */
  outcome: ReviewingOutcome | null
  onDone: () => void
}

/** The automated review is running, the creator can close and wait, or stay and see it pass. */
export function ReviewingModal({ attemptsUsed, outcome, onDone }: ReviewingProps) {
  const { t } = useTranslation()
  const automaticApproval = useFeatureFlag(FeatureFlag.AUTOMATIC_APPROVAL).enabled
  return (
    <SuccessModal
      title={t(`review_flow.${outcome ?? 'reviewing'}.title`)}
      description={t(
        outcome
          ? `review_flow.${outcome}.description`
          : automaticApproval
            ? 'review_flow.reviewing.description_approval'
            : 'review_flow.reviewing.description'
      )}
      note={attemptsUsed !== null && <Attempts used={attemptsUsed} testId="reviewing-attempts" />}
      art={reviewArt}
      onDone={onDone}
      testId="reviewing-modal"
    />
  )
}

/** The server could not finish the review by itself: a curator takes over, no action needed. */
export function AdditionalReviewModal({ approvalFailed, onDone }: { approvalFailed: boolean; onDone: () => void }) {
  const { t } = useTranslation()
  return (
    <SuccessModal
      title={t('review_flow.additional.title')}
      description={t(`review_flow.additional.${approvalFailed ? 'description_approval' : 'description'}`)}
      art={reviewArt}
      onDone={onDone}
      testId="additional-review-modal"
    />
  )
}

/** The appeal went through: a curator will look at the collection. */
export function SentForReviewModal({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  return (
    <SuccessModal
      title={t('review_flow.sent.title')}
      description={t('review_flow.sent.description')}
      art={reviewArt}
      onDone={onDone}
      testId="sent-for-review-modal"
    />
  )
}

type RequestProps = {
  /** After a curator's request for fixes: the creator made them and asks for the next review. */
  afterFixes?: boolean
  busy: boolean
  error: string | null
  onConfirm: (note: string) => void
  onClose: () => void
}

/** Confirms the appeal before sending the rejected collection to a curator. */
export function RequestCuratorReviewModal({ afterFixes, busy, error, onConfirm, onClose }: RequestProps) {
  const { t } = useTranslation()
  const [note, setNote] = useState('')
  return (
    <ConfirmModal
      icon={<ErrorIcon />}
      title={t(afterFixes ? 'collection_detail_page.request_review.title' : 'review_flow.request.title')}
      description={t(
        afterFixes ? 'collection_detail_page.request_review.description' : 'review_flow.request.description'
      )}
      error={error}
      busy={busy}
      onClose={onClose}
      cancel={{ label: t('review_flow.request.cancel'), onClick: onClose, testId: 'request-review-cancel' }}
      confirm={{
        label: t('review_flow.request.confirm'),
        onClick: () => onConfirm(note.trim()),
        testId: 'request-review-confirm'
      }}
      testId="request-review-modal"
    >
      <div className={styles.requestNote}>
        <NoteField
          label={t(afterFixes ? 'collection_detail_page.push_note.label' : 'review_flow.request.note')}
          value={note}
          onChange={setNote}
          maxLength={NOTE_MAX_LENGTH}
          placeholder={t(
            afterFixes ? 'collection_detail_page.push_note.placeholder' : 'review_flow.request.note_placeholder'
          )}
          disabled={busy}
          testId="request-review-note"
        />
      </div>
    </ConfirmModal>
  )
}

type LimitProps = {
  attemptsUsed: number
  busy?: boolean
  error?: string | null
  /** Only when the collection was rejected: a curator can't review submitted changes ahead of the queue. */
  onRequestReview?: () => void
  /** Before sending changes: they still go, to a curator instead of the automated review. */
  onContinue?: () => void
  onClose: () => void
}

/** The day's automated reviews are spent: wait, ask a curator instead, or send changes to a curator. */
export function DailyLimitModal({ attemptsUsed, busy, error, onRequestReview, onContinue, onClose }: LimitProps) {
  const { t } = useTranslation()
  const reset = useMemo(() => getValidationResetIn(), [])
  return (
    <ConfirmModal
      art={{ src: limitArt }}
      title={t('review_flow.limit.title')}
      description={t(
        onContinue || onRequestReview ? 'review_flow.limit.description' : 'review_flow.limit.description_wait',
        {
          max: VALIDATION_ATTEMPTS_PER_DAY,
          time: t(`review_flow.limit.reset_${reset.unit}`, { count: reset.count })
        }
      )}
      error={error}
      busy={busy}
      onClose={onClose}
      cancel={{ label: t('review_flow.limit.not_now'), onClick: onClose, testId: 'daily-limit-not-now' }}
      confirm={
        onContinue
          ? { label: t('review_flow.limit.request'), onClick: onContinue, testId: 'daily-limit-continue' }
          : onRequestReview
            ? { label: t('review_flow.limit.request'), onClick: onRequestReview, testId: 'daily-limit-request' }
            : undefined
      }
      size="medium"
      spreadActions
      testId="daily-limit-modal"
    >
      <div className={styles.limitAttempts}>
        <Attempts used={attemptsUsed} testId="daily-limit-attempts" />
      </div>
    </ConfirmModal>
  )
}
