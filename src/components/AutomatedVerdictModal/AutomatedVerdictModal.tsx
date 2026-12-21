import { useMemo } from 'react'
import { useIntl } from 'react-intl'
import {
  CheckCircleOutlineIcon as PassedIcon,
  ErrorOutlineIcon as WarningIcon,
  HelpOutlineIcon as UncheckedIcon,
  ReportProblemOutlinedIcon as IssuesIcon
} from '~/components/Icons'
import { useTranslation } from '~/intl'
import { Modal } from '~/components/Modal'
import { ItemValidationCard } from '~/components/ValidationBadge'
import { getContentsStorageUrl } from '~/lib/builder'
import {
  countFailedItems,
  groupVerdictItems,
  isNeedsCuratorKind,
  toCuratorIssues,
  type CuratorVerdict,
  type ValidationItemResult
} from '~/lib/events'
import { type Item } from '~/lib/items'
import { formatTimeAgo } from '~/lib/time'
import styles from './AutomatedVerdictModal.module.css'

type Props = {
  verdict: CuratorVerdict
  /** The creator asked for a curator after the automated review. */
  requestedByCreator?: boolean
  /** Why the server declined to approve this pass by itself. */
  declined?: string
  items: Item[]
  onClose: () => void
}

/** One automated run's results for the curator: failed items open first, the rest folded by outcome. */
export function AutomatedVerdictModal({ verdict, requestedByCreator = false, declined, items, onClose }: Props) {
  const { t } = useTranslation()
  const intl = useIntl()
  const results = verdict.payload.items
  const outcome = verdict.outcome
  const groups = useMemo(() => groupVerdictItems(results), [results])
  const failedRun = verdict.type === 'review.automated_error'
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items])
  // A section only helps tell outcomes apart: one item, or items that all share an outcome, are listed as they are.
  const flat =
    results.length === 1 ||
    [groups.failed, groups.unchecked, groups.curator, groups.passed].filter(g => g.length).length === 1
  const bannerOutcome =
    outcome === 'passed' && (declined !== undefined || groups.curator.length > 0) ? 'passed_curator' : outcome

  const row = (result: ValidationItemResult) => (
    <ItemRow
      key={result.itemId}
      result={result}
      item={byId.get(result.itemId)}
      defaultOpen={results.length === 1 || result.passed === false || !!result.needsCurator}
    />
  )

  return (
    <Modal
      title={t('automated_verdict.title')}
      onClose={onClose}
      size="medium"
      compact
      testId="automated-verdict-modal"
    >
      <div className={styles.body}>
        <div className={styles.banner} data-outcome={bannerOutcome} data-testid="automated-verdict-headline">
          <p className={styles.bannerLine}>
            {bannerOutcome === 'passed' ? (
              <PassedIcon aria-hidden />
            ) : outcome === 'rejected' ? (
              <IssuesIcon aria-hidden />
            ) : (
              <UncheckedIcon aria-hidden />
            )}
            <span>
              {bannerOutcome === 'passed_curator'
                ? t('automated_verdict.banner_passed_curator')
                : outcome === 'passed'
                  ? t('automated_verdict.banner_passed')
                  : outcome === 'rejected' || (failedRun && groups.failed.length > 0)
                    ? t('automated_verdict.banner_issues', { failed: countFailedItems(results), total: results.length })
                    : failedRun
                      ? t('automated_verdict.unchecked_group', { count: groups.unchecked.length })
                      : t('automated_verdict.status_unsupported')}
            </span>
            <span className={styles.time}>{formatTimeAgo(verdict.createdAt, intl.locale)}</span>
          </p>
          {bannerOutcome === 'passed_curator' && declined && (
            <p className={styles.reason} data-testid="automated-verdict-declined">
              {declined}
            </p>
          )}
          {requestedByCreator && (
            <p className={styles.reason} data-testid="automated-verdict-reason">
              {t('automated_verdict.reason_requested')}
            </p>
          )}
        </div>
        <div className={styles.items} data-testid="automated-verdict-items">
          {flat ? (
            results.map(row)
          ) : (
            <>
              {groups.failed.map(row)}
              {groups.unchecked.length > 0 && (
                <details className={styles.group} data-testid="automated-verdict-unchecked">
                  <summary className={styles.groupSummary}>
                    {t('automated_verdict.unchecked_group', { count: groups.unchecked.length })}
                  </summary>
                  <div className={styles.groupItems}>{groups.unchecked.map(row)}</div>
                </details>
              )}
              {groups.curator.length > 0 && (
                <details className={styles.group} open data-testid="automated-verdict-curator">
                  <summary className={styles.groupSummary}>
                    {t('automated_verdict.curator_group', { count: groups.curator.length })}
                  </summary>
                  <div className={styles.groupItems}>{groups.curator.map(row)}</div>
                </details>
              )}
              {groups.passed.length > 0 && (
                <details className={styles.group} data-testid="automated-verdict-passed">
                  <summary className={styles.groupSummary}>
                    {t('automated_verdict.passed_group', { count: groups.passed.length })}
                  </summary>
                  <div className={styles.groupItems}>{groups.passed.map(row)}</div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}

type RowProps = { result: ValidationItemResult; item?: Item; defaultOpen: boolean }

/** One item as a box, its outcome as icons at the end of its row. */
function ItemRow({ result, item, defaultOpen }: RowProps) {
  const { t } = useTranslation()
  const issues = useMemo(() => toCuratorIssues(result.findings, item?.contents), [result.findings, item?.contents])
  const errors = useMemo(() => result.findings.filter(finding => finding.severity === 'error').length, [result])
  const warnings = result.findings.length - errors
  const visualRows = useMemo(
    () =>
      (result.visualSummary ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean),
    [result.visualSummary]
  )
  const thumbnail = item?.contents[item.thumbnail]
  const outcome =
    result.passed === true
      ? result.needsCurator
        ? 'passed_curator'
        : 'passed'
      : result.passed === false
        ? 'failed'
        : 'unchecked'
  const unchecked = result.needsCurator
    ? t(
        `automated_verdict.needs_curator_kind.${isNeedsCuratorKind(result.needsCurator.kind) ? result.needsCurator.kind : 'other'}`
      )
    : t(result.unsupported ? 'findings.item_unsupported' : 'findings.item_unchecked')
  const testId = `automated-verdict-items-${result.itemId}`

  const error = result.passed === null ? result.error : undefined
  const showCard = issues.length > 0 || outcome !== 'unchecked'
  const summary = (
    <>
      {thumbnail ? (
        <img className={styles.thumb} src={getContentsStorageUrl(thumbnail)} alt="" />
      ) : (
        <span className={styles.thumbPlaceholder} />
      )}
      <span className={styles.itemName}>
        {item?.name ?? t('findings.unknown_item', { id: result.itemId.slice(0, 8) })}
      </span>
      <span className={styles.status} data-testid={`${testId}-status`}>
        {outcome === 'unchecked' || outcome === 'passed_curator' ? (
          <span className={styles.count} data-kind="unchecked" title={unchecked} aria-label={unchecked}>
            <UncheckedIcon fontSize="small" />
          </span>
        ) : errors === 0 && warnings === 0 ? (
          <span
            className={styles.count}
            data-kind="passed"
            title={t('findings.item_passed')}
            aria-label={t('findings.item_passed')}
          >
            <PassedIcon fontSize="small" />
          </span>
        ) : (
          <>
            {errors > 0 && (
              <span
                className={styles.count}
                data-kind="error"
                title={t('automated_verdict.errors', { count: errors })}
                aria-label={t('automated_verdict.errors', { count: errors })}
              >
                <IssuesIcon fontSize="small" />
                {errors}
              </span>
            )}
            {warnings > 0 && (
              <span
                className={styles.count}
                data-kind="warning"
                title={t('automated_verdict.warnings', { count: warnings })}
                aria-label={t('automated_verdict.warnings', { count: warnings })}
              >
                <WarningIcon fontSize="small" />
                {warnings}
              </span>
            )}
          </>
        )}
      </span>
    </>
  )

  if (!error && visualRows.length === 0 && !showCard) {
    return (
      <div className={styles.item} data-outcome={outcome} data-testid={testId}>
        <div className={styles.itemSummary} data-static>
          {summary}
        </div>
      </div>
    )
  }

  return (
    <details className={styles.item} open={defaultOpen || undefined} data-outcome={outcome} data-testid={testId}>
      <summary className={styles.itemSummary}>{summary}</summary>
      <div className={styles.itemBody}>
        {error && <p className={styles.note}>{t('findings.item_error', { error })}</p>}
        {result.needsCurator && (
          <p className={styles.note} data-testid={`${testId}-needs-curator`}>
            <span className={styles.noteTitle}>{unchecked}</span>
            {/* An unfinished check's reason is the validator's raw error, which isn't written for curators. */}
            {result.needsCurator.kind !== 'incomplete' && result.needsCurator.reason}
          </p>
        )}
        {visualRows.length > 0 && (
          <div className={styles.visual} data-testid="automated-verdict-items-visual-summary">
            <span className={styles.visualTitle}>{t('findings.visual_summary')}</span>
            {visualRows.map((line, index) => (
              <p className={styles.visualLine} key={index}>
                {line}
              </p>
            ))}
          </div>
        )}
        {showCard && <ItemValidationCard issues={issues} testId={testId} />}
      </div>
    </details>
  )
}
