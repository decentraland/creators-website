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
  /** `reasons`: nothing to fix first, only why a curator reviews the items. */
  variant?: 'issues' | 'reasons'
  /** Hidden for viewers who cannot appeal. */
  onRequestReview?: () => void
  onClose: () => void
}

/** The validator's findings per item, in the same dress as the browser's checks before publishing. */
export function AutomatedIssuesModal({ results, variant = 'issues', onRequestReview, onClose }: IssuesProps) {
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
        .map(({ item, issues, unchecked, curatorReasons = [] }) => ({
          item,
          issues: [
            ...curatorReasons.map(({ code, file }) => ({
              code,
              severity: ValidationSeverity.WARNING,
              title: t(`review_flow.reasons.${code}.title`),
              message: t(`review_flow.reasons.${code}.message`, { file: file ?? '' })
            })),
            ...issues,
            ...(unchecked
              ? [
                  {
                    code: unchecked,
                    severity: ValidationSeverity.WARNING,
                    message: t(
                      unchecked === 'unsupported' ? 'findings.item_unsupported' : 'review_flow.issues.unchecked'
                    )
                  }
                ]
              : [])
          ]
        })),
    [results, t]
  )
  const isReasons = variant === 'reasons'
  const title = t(isReasons ? 'review_flow.reasons.title' : 'review_flow.issues.title')
  const intro = isReasons
    ? 'review_flow.reasons.intro'
    : automaticApproval
      ? 'review_flow.issues.intro_approval'
      : 'review_flow.issues.intro'
  return (
    <Modal title={title} size="large" hideTitle showClose onClose={onClose} testId="automated-issues-modal">
      <div
        className={issues.content}
        data-variant={isReasons ? 'reasons' : 'errors_blocking'}
        data-testid="automated-issues-content"
      >
        <div className={issues.header}>
          <span className={issues.headerIcon} data-variant={isReasons ? undefined : 'errors'} aria-hidden>
            <ErrorIcon />
          </span>
          <h2 className={issues.title} data-testid="automated-issues-title">
            {title}
          </h2>
        </div>
        <p className={issues.intro}>{t(intro)}</p>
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
