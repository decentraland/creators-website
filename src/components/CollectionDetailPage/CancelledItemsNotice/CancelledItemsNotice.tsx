import { useMemo } from 'react'
import { Button } from '~/components/Button'
import { CancelledListingsNotice } from '~/components/CancelledListingsNotice'
import { CurrencyAmount } from '~/components/CurrencyAmount'
import { ItemThumbnail } from '~/components/ItemThumbnail'
import { useTranslation } from '~/intl'
import { track } from '~/lib/analytics'
import { getContentsStorageUrl } from '~/lib/builder'
import { type CancelledListing } from '~/lib/cancelledListings'
import { type Collection } from '~/lib/collections'
import { type Item } from '~/lib/items'
import { formatCredits, formatMana } from '~/lib/publishFee'
import { type SalePrice } from '~/lib/sales'
import styles from './CancelledItemsNotice.module.css'

type Props = {
  address: string
  collection: Collection
  items: Item[]
  listings: CancelledListing[]
  onRelist: (item: Item, price: SalePrice | null) => void
}

/** The collection's items whose listings the marketplace upgrade cancelled, each with its previous price and a way to re-list it. */
export function CancelledItemsNotice({ address, collection, items, listings, onRelist }: Props) {
  const { t } = useTranslation()
  const rows = useMemo(() => {
    const contract = collection.contractAddress?.toLowerCase()
    const byTokenId = new Map(items.flatMap(item => (item.tokenId ? [[item.tokenId, item] as const] : [])))
    return listings.flatMap(listing => {
      const item = listing.contractAddress === contract ? byTokenId.get(listing.itemId) : undefined
      return item ? [{ listing, item }] : []
    })
  }, [collection.contractAddress, items, listings])
  const listingIds = useMemo(() => rows.map(row => row.listing.id), [rows])

  function renderPrice(price: SalePrice) {
    switch (price.kind) {
      case 'free':
        return t('collection_detail_page.price.free')
      case 'credits':
        return <CurrencyAmount currency="credits">{formatCredits(price.credits)}</CurrencyAmount>
      case 'mana':
        return <CurrencyAmount currency="mana">{formatMana(price.manaWei)}</CurrencyAmount>
    }
  }

  return (
    <CancelledListingsNotice
      address={address}
      collectionId={collection.id}
      listingIds={listingIds}
      title={t('cancelled_listings.collection.title', { count: listingIds.length })}
      description={t('cancelled_listings.collection.description')}
      testId="cancelled-items-notice"
    >
      {rows.map(({ listing, item }) => {
        const thumbnail = item.contents[item.thumbnail]
        return (
          <li className={styles.row} key={listing.id} data-testid="cancelled-item" data-item-id={item.id}>
            <ItemThumbnail
              className={styles.thumbnail}
              src={thumbnail ? getContentsStorageUrl(thumbnail) : null}
              rarity={item.rarity}
            />
            <div className={styles.details}>
              <span className={styles.name}>{item.name}</span>
              {listing.price && (
                <span className={styles.price} data-testid="cancelled-item-price">
                  {t('cancelled_listings.collection.previous_price')} {renderPrice(listing.price)}
                </span>
              )}
            </div>
            <Button
              type="button"
              size="sm"
              className={styles.action}
              data-testid="cancelled-item-relist"
              onClick={() => {
                track('Relist cancelled listing', { collectionId: collection.id, itemId: item.id })
                onRelist(item, listing.price)
              }}
            >
              {t('cancelled_listings.collection.put_on_sale')}
            </Button>
          </li>
        )
      })}
    </CancelledListingsNotice>
  )
}
