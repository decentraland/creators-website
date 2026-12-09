// Item listings the marketplace cancelled by bumping the V1/V2 contracts' signature index, from
// marketplace-server's GET /v1/cancelled-trades. The server answers only the signer's trades still pending
// re-creation, so an item listed again drops out of it.
import { TradeAssetType } from '@dcl/schemas'
import { config } from '~/config'
import { signedFetch } from '~/lib/auth'
import { type SalePrice } from '~/lib/sales'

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
const USD_WEI_PER_CREDIT = 10n ** 17n
const WEI = /^\d+$/
const AUTH_METADATA = { signer: 'dcl:builder' }

function toPrice(price: WireCancelledTrade['price']): SalePrice | null {
  if (!price || !WEI.test(price.amount)) return null
  const amount = BigInt(price.amount)
  if (price.assetType === TradeAssetType.USD_PEGGED_MANA) {
    // marketplace-server rounds a USD price up to whole credits, so the creator sees the same number here.
    return { kind: 'credits', credits: Number((amount + USD_WEI_PER_CREDIT - 1n) / USD_WEI_PER_CREDIT) }
  }
  if (price.assetType === TradeAssetType.ERC20)
    return amount === 0n ? { kind: 'free' } : { kind: 'mana', manaWei: amount }
  return null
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
  if (!response.ok || !Array.isArray(body?.data) || typeof body.total !== 'number') {
    throw new Error(`marketplace-server cancelled trades unavailable (${response.status})`)
  }
  return { data: body.data as WireCancelledTrade[], total: body.total }
}

/** Every item listing of `address` the bump cancelled that is still to be re-created, across all pages. */
export async function fetchCancelledListings(address: string): Promise<CancelledListing[]> {
  // Keyed by id: a page can shift while the next one is requested.
  const byId = new Map<string, CancelledListing>()
  let skip = 0
  for (;;) {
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
    if (page.data.length === 0 || skip >= page.total) return [...byId.values()]
  }
}

/** The contracts with cancelled listings, most cancellations first. */
export function cancelledContracts(listings: CancelledListing[]): { contractAddress: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const listing of listings) counts.set(listing.contractAddress, (counts.get(listing.contractAddress) ?? 0) + 1)
  return [...counts].map(([contractAddress, count]) => ({ contractAddress, count })).sort((a, b) => b.count - a.count)
}

/** Drops the listings of one item, once it is on sale again. */
export function withoutItem(listings: CancelledListing[], contractAddress: string, itemId: string): CancelledListing[] {
  const contract = contractAddress.toLowerCase()
  return listings.filter(listing => listing.contractAddress !== contract || listing.itemId !== itemId)
}
