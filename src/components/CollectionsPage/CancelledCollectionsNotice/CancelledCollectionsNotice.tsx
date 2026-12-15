import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRightIcon } from '~/components/Icons'
import { CancelledListingsNotice } from '~/components/CancelledListingsNotice'
import { useCollectionsByContract } from '~/hooks/useCancelledListings'
import { useTranslation } from '~/intl'
import { cancelledCollectionRows, cancelledContracts, type CancelledListing } from '~/lib/cancelledListings'
import styles from './CancelledCollectionsNotice.module.css'

type Props = {
  address: string
  listings: CancelledListing[]
}

/** Names the wallet's collections with listings the marketplace upgrade cancelled, each linking to its page. */
export function CancelledCollectionsNotice({ address, listings }: Props) {
  const { t } = useTranslation()
  const contracts = useMemo(() => cancelledContracts(listings).map(group => group.contractAddress), [listings])
  const collections = useCollectionsByContract(address, contracts)
  // Shown once every lookup settled, so the count matches the list.
  const { rows, listingIds } = useMemo(
    () => cancelledCollectionRows(listings, collections ?? [], address),
    [listings, collections, address]
  )

  return (
    <CancelledListingsNotice
      address={address}
      listingIds={listingIds}
      title={t('cancelled_listings.collections.title', { count: listingIds.length })}
      description={t('cancelled_listings.collections.description')}
      testId="cancelled-collections-notice"
    >
      {rows.map(({ collection, count }) => (
        <li key={collection.id}>
          <Link
            className={styles.row}
            to={`/collections/${collection.id}`}
            data-testid="cancelled-collection-link"
            data-collection-id={collection.id}
          >
            <span className={styles.name}>{collection.name}</span>
            <span className={styles.count}>{t('cancelled_listings.collections.listings', { count })}</span>
            <ChevronRightIcon fontSize="small" aria-hidden />
          </Link>
        </li>
      ))}
    </CancelledListingsNotice>
  )
}
