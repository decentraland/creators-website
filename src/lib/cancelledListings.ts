// Item listings the marketplace cancelled by bumping the V1/V2 contracts' signature index, from
// marketplace-server's GET /v1/cancelled-trades. The server answers only the signer's trades still pending
// re-creation, so an item listed again drops out of it.
import { TradeAssetType } from '@dcl/schemas'
import { config } from '~/config'
import { signedFetch } from '~/lib/auth'
import { canSellCollectionItems, type Collection } from '~/lib/collections'
import { HttpError } from '~/lib/http'
import { type Item } from '~/lib/items'
import { roundManaToInput, usdWeiToCredits, type SalePrice } from '~/lib/sales'

/** A primary listing cancelled by the signature-index bump, with the price it asked for. */
export type CancelledListing = {
  id: string
  /** The collection's contract, lower-cased. */
  contractAddress: string
  /** The on-chain item id, which is the builder item's `tokenId`. */
  itemId: string
  /** Null when the server could not read the price back. */
  price: SalePrice | null
}

type WireCancelledTrade = {
  id: string
  asset: { contractAddress: string; itemId: string | null }
  price: { assetType: TradeAssetType; amount: string } | null
}

const PAGE_SIZE = 100
// Bounds the walk for a wallet with an implausible number of cancelled listings.
const MAX_PAGES = 20
const WEI = /^\d+$/
const AUTH_METADATA = { signer: 'dcl:builder' }

// The sell form takes MANA with two decimals: the notice shows the price rounded the same way, so it is the
// price the form prefills and re-lists.
function toPrice(price: WireCancelledTrade['price']): SalePrice | null {
  if (!price || !WEI.test(price.amount)) return null
  const amount = BigInt(price.amount)
  if (price.assetType !== TradeAssetType.USD_PEGGED_MANA && price.assetType !== TradeAssetType.ERC20) return null
  if (amount === 0n) return { kind: 'free' }
  return price.assetType === TradeAssetType.USD_PEGGED_MANA
    ? { kind: 'credits', credits: usdWeiToCredits(amount) }
    : { kind: 'mana', manaWei: roundManaToInput(amount) }
}

function isWireTrade(value: unknown): value is WireCancelledTrade {
  const trade = value as WireCancelledTrade | null
  return (
    typeof trade?.id === 'string' &&
    typeof trade.asset?.contractAddress === 'string' &&
    (trade.asset.itemId === null || typeof trade.asset.itemId === 'string') &&
    (trade.price === null || typeof trade.price?.amount === 'string')
  )
}

async function fetchPage(address: string, skip: number): Promise<{ data: WireCancelledTrade[]; total: number }> {
  const query = new URLSearchParams({
    reason: 'contract_signature_index_bump',
    type: 'public_item_order',
    first: String(PAGE_SIZE),
    skip: String(skip)
  })
  const response = await signedFetch(
    address,
    config.get('MARKETPLACE_SERVER_URL'),
    `/v1/cancelled-trades?${query}`,
    {},
    AUTH_METADATA
  )
  const body = (await response.json().catch(() => null)) as { data?: unknown; total?: unknown } | null
  // A schema mismatch is reported as the server's: the query only reports HTTP errors.
  if (!response.ok || !Array.isArray(body?.data) || !body.data.every(isWireTrade) || typeof body.total !== 'number') {
    throw new HttpError('marketplace-server cancelled trades unavailable', response.status)
  }
  return { data: body.data, total: body.total }
}

/** Every item listing of `address` the bump cancelled that is still to be re-created, across all pages. */
export async function fetchCancelledListings(address: string): Promise<CancelledListing[]> {
  // Keyed by id: a page can shift while the next one is requested.
  const byId = new Map<string, CancelledListing>()
  let skip = 0
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await fetchPage(address, skip)
    for (const trade of page.data) {
      if (!trade.asset.itemId) continue
      byId.set(trade.id, {
        id: trade.id,
        contractAddress: trade.asset.contractAddress.toLowerCase(),
        itemId: trade.asset.itemId,
        price: toPrice(trade.price)
      })
    }
    skip += page.data.length
    // An empty page ends it even if the total is stale.
    if (page.data.length === 0 || skip >= page.total) break
  }
  return [...byId.values()]
}

/** The contracts with cancelled listings, most cancellations first. */
export function cancelledContracts(listings: CancelledListing[]): { contractAddress: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const listing of listings) counts.set(listing.contractAddress, (counts.get(listing.contractAddress) ?? 0) + 1)
  return [...counts].map(([contractAddress, count]) => ({ contractAddress, count })).sort((a, b) => b.count - a.count)
}

/**
 * The rows of the collections list's notice: the wallet's collections at the cancelled listings' contracts that it
 * can sell from (the collection page offers the re-listing to the owner only), most cancellations first, and the
 * listings they account for.
 */
export function cancelledCollectionRows(
  listings: CancelledListing[],
  collections: Collection[],
  address: string
): { rows: { collection: Collection; count: number }[]; listingIds: string[] } {
  const byContract = new Map(
    collections.flatMap(collection =>
      collection.contractAddress && canSellCollectionItems(collection, address)
        ? [[collection.contractAddress.toLowerCase(), collection] as const]
        : []
    )
  )
  const rows = cancelledContracts(listings).flatMap(({ contractAddress, count }) => {
    const collection = byContract.get(contractAddress)
    return collection ? [{ collection, count }] : []
  })
  const listingIds = listings.filter(listing => byContract.has(listing.contractAddress)).map(listing => listing.id)
  return { rows, listingIds }
}

/** The collection's items with a cancelled listing, matched by contract and `tokenId`, in the listings' order. */
export function cancelledItemRows(
  listings: CancelledListing[],
  contractAddress: string | undefined | null,
  items: Item[]
): { listing: CancelledListing; item: Item }[] {
  const contract = contractAddress?.toLowerCase()
  if (!contract) return []
  const byTokenId = new Map(items.flatMap(item => (item.tokenId ? [[item.tokenId, item] as const] : [])))
  return listings.flatMap(listing => {
    const item = listing.contractAddress === contract ? byTokenId.get(listing.itemId) : undefined
    return item ? [{ listing, item }] : []
  })
}

/** Drops the listings of one item, once it is on sale again. */
export function withoutItem(listings: CancelledListing[], contractAddress: string, itemId: string): CancelledListing[] {
  const contract = contractAddress.toLowerCase()
  return listings.filter(listing => listing.contractAddress !== contract || listing.itemId !== itemId)
}
