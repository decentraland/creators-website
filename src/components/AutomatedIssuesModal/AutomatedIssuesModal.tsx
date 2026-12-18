import { useMemo } from 'react'
import { ReportProblemOutlinedIcon as ErrorIcon } from '~/components/Icons'
import { Button } from '~/components/Button'
import { Modal } from '~/components/Modal'
import { ItemValidationCard, toValidationSubject } from '~/components/ValidationBadge'
import { useTranslation } from '~/intl'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import { FeatureFlag } from '~/lib/featureFlags'
import { type VerdictCheck } from '~/lib/events'
import { ValidationSeverity } from '~/lib/validation'
import issues from '~/components/CollectionDetailPage/PublishCollectionModal/ValidationIssuesView.module.css'

type IssuesProps = {
  results: VerdictCheck[]
  /** Hidden for viewers who cannot appeal. */
  onRequestReview?: () => void
  onClose: () => void
}

/** The validator's findings per item, in the same dress as the browser's checks before publishing. */
export function AutomatedIssuesModal({ results, onRequestReview, onClose }: IssuesProps) {
  const { t } = useTranslation()
  const automaticApproval = useFeatureFlag(FeatureFlag.AUTOMATIC_APPROVAL).enabled
  // Items with findings lead; one the run left without a verdict says so as one more row.
  const sorted = useMemo(
    () =>
      [...results]
        .sort(
          (a, b) =>
            Number(a.issues.length === 0) - Number(b.issues.length === 0) || a.item.name.localeCompare(b.item.name)
        )
        .map(({ item, issues, unchecked }) => ({
          item,
          issues: unchecked
            ? [
                ...issues,
                {
                  code: unchecked,
                  severity: ValidationSeverity.WARNING,
                  message: t(unchecked === 'unsupported' ? 'findings.item_unsupported' : 'review_flow.issues.unchecked')
                }
              ]
            : issues
        })),
    [results, t]
  )
  return (
    <Modal
      title={t('review_flow.issues.title')}
      size="large"
      hideTitle
      showClose
      onClose={onClose}
      testId="automated-issues-modal"
    >
      <div className={issues.content} data-variant="errors_blocking" data-testid="automated-issues-content">
        <div className={issues.header}>
          <span className={issues.headerIcon} data-variant="errors" aria-hidden>
            <ErrorIcon />
          </span>
          <h2 className={issues.title} data-testid="automated-issues-title">
            {t('review_flow.issues.title')}
          </h2>
        </div>
        <p className={issues.intro}>
          {t(automaticApproval ? 'review_flow.issues.intro_approval' : 'review_flow.issues.intro')}
        </p>
        <div className={issues.list}>
          {sorted.map(result => (
            <ItemValidationCard
              key={result.item.id}
              subject={toValidationSubject(result.item)}
              issues={result.issues}
              testId={`automated-issues-${result.item.id}`}
            />
          ))}
        </div>
        <div className={issues.footer} data-single={onRequestReview ? undefined : ''}>
          {onRequestReview && (
            <Button
              type="button"
              variant="secondary"
              data-testid="automated-issues-request-review"
              onClick={onRequestReview}
            >
              {t('review_flow.issues.request')}
            </Button>
          )}
          <Button type="button" variant="primary" data-testid="automated-issues-back" onClick={onClose}>
            {t('review_flow.issues.back')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
