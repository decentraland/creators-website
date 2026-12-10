import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CloseIcon, WarningAmberOutlinedIcon as WarningIcon } from '~/components/Icons'
import { useTranslation } from '~/intl'
import { track } from '~/lib/analytics'
import { dismissCancelledListingsNotice, isCancelledListingsNoticeDismissed } from '~/lib/cancelledListingsNotice'
import styles from './CancelledListingsNotice.module.css'

type Props = {
  address: string
  /** The collection the notice is about; the collections list when absent. */
  collectionId?: string
  /** The cancelled listings it tells about: a new one brings a dismissed notice back. */
  listingIds: string[]
  title: string
  description: string
  /** One `<li>` per collection or item. */
  children: ReactNode
  testId: string
}

/** The dismissible notice about listings the marketplace upgrade cancelled; renders nothing once dismissed. */
export function CancelledListingsNotice({
  address,
  collectionId,
  listingIds,
  title,
  description,
  children,
  testId
}: Props) {
  const { t } = useTranslation()
  const scope = collectionId ?? 'collections'
  const [dismissedFor, setDismissedFor] = useState<string[] | null>(null)
  const hidden = useMemo(
    () =>
      listingIds.length === 0 ||
      dismissedFor === listingIds ||
      isCancelledListingsNoticeDismissed(address, scope, listingIds),
    [address, scope, listingIds, dismissedFor]
  )
  const page = collectionId ? 'collection' : 'collections'
  const count = listingIds.length

  // A re-listed item shrinks the list; only a listing not shown yet counts as another impression.
  const tracked = useRef(new Set<string>())
  useEffect(() => {
    if (hidden || listingIds.every(id => tracked.current.has(id))) return
    listingIds.forEach(id => tracked.current.add(id))
    track('Cancelled listings notice', { page, collectionId, count: listingIds.length })
  }, [hidden, page, collectionId, listingIds])

  if (hidden) return null

  function dismiss() {
    dismissCancelledListingsNotice(address, scope, listingIds)
    track('Dismiss cancelled listings notice', { page, collectionId, count })
    setDismissedFor(listingIds)
  }

  return (
    <section className={styles.root} data-testid={testId} aria-label={title}>
      <div className={styles.header}>
        <WarningIcon fontSize="small" aria-hidden />
        <div className={styles.copy}>
          <h2 className={styles.title}>{title}</h2>
          <p className={styles.description}>{description}</p>
        </div>
        <button
          type="button"
          className={styles.dismiss}
          aria-label={t('cancelled_listings.dismiss')}
          data-testid={`${testId}-dismiss`}
          onClick={dismiss}
        >
          <CloseIcon fontSize="small" />
        </button>
      </div>
      <ul className={styles.list}>{children}</ul>
    </section>
  )
}
