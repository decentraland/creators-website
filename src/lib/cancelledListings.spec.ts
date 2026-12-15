import { afterEach, describe, expect, it, vi } from 'vitest'
import { signedFetch } from './auth'
import {
  cancelledCollectionRows,
  cancelledContracts,
  cancelledItemRows,
  fetchCancelledListings,
  withoutItem,
  type CancelledListing
} from './cancelledListings'
import { type Collection } from './collections'
import { HttpError } from './http'
import { type Item } from './items'

vi.mock('./auth', () => ({ signedFetch: vi.fn() }))

const ADDRESS = '0x00000000000000000000000000000000000000aa'
const CONTRACT = '0x00000000000000000000000000000000000000CC'
const mockedFetch = vi.mocked(signedFetch)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function trade(id: string, itemId: string | null, price: { assetType: number; amount: string } | null) {
  return { id, type: 'public_item_order', asset: { contractAddress: CONTRACT, itemId, tokenId: null }, price }
}

afterEach(() => mockedFetch.mockReset())

describe('fetchCancelledListings', () => {
  it('asks for the signer’s item orders cancelled by the signature-index bump, signed', async () => {
    mockedFetch.mockResolvedValue(jsonResponse({ data: [], total: 0 }))
    await expect(fetchCancelledListings(ADDRESS)).resolves.toEqual([])

    const [address, baseUrl, path] = mockedFetch.mock.calls[0]
    expect(address).toBe(ADDRESS)
    expect(baseUrl).toBe('https://marketplace-api.decentraland.zone')
    const url = new URL(path, baseUrl)
    expect(url.pathname).toBe('/v1/cancelled-trades')
    expect(url.searchParams.get('reason')).toBe('contract_signature_index_bump')
    expect(url.searchParams.get('type')).toBe('public_item_order')
  })

  it('reads the previous price in credits, MANA or as a giveaway', async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({
        data: [
          trade('t1', '0', { assetType: 2, amount: '2500000000000000000' }),
          trade('t2', '1', { assetType: 1, amount: '12500000000000000000' }),
          trade('t3', '2', { assetType: 1, amount: '0' }),
          trade('t4', '3', null),
          trade('t5', '4', { assetType: 2, amount: '0' })
        ],
        total: 5
      })
    )
    const listings = await fetchCancelledListings(ADDRESS)

    expect(listings).toEqual([
      { id: 't1', contractAddress: CONTRACT.toLowerCase(), itemId: '0', price: { kind: 'credits', credits: 25 } },
      {
        id: 't2',
        contractAddress: CONTRACT.toLowerCase(),
        itemId: '1',
        price: { kind: 'mana', manaWei: 12500000000000000000n }
      },
      { id: 't3', contractAddress: CONTRACT.toLowerCase(), itemId: '2', price: { kind: 'free' } },
      { id: 't4', contractAddress: CONTRACT.toLowerCase(), itemId: '3', price: null },
      { id: 't5', contractAddress: CONTRACT.toLowerCase(), itemId: '4', price: { kind: 'free' } }
    ])
  })

  it('rounds a MANA price to the two decimals the sell form takes', async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({
        data: [
          trade('t1', '0', { assetType: 1, amount: '1239000000000000000' }),
          trade('t2', '1', { assetType: 1, amount: '1999000000000000000' })
        ],
        total: 2
      })
    )
    const listings = await fetchCancelledListings(ADDRESS)
    expect(listings.map(listing => listing.price)).toEqual([
      { kind: 'mana', manaWei: 1_240_000_000_000_000_000n },
      { kind: 'mana', manaWei: 2_000_000_000_000_000_000n }
    ])
  })

  it('rounds a USD price up to whole credits, as the marketplace does', async () => {
    mockedFetch.mockResolvedValue(
      jsonResponse({ data: [trade('t1', '0', { assetType: 2, amount: '2500000000000000001' })], total: 1 })
    )
    const [listing] = await fetchCancelledListings(ADDRESS)
    expect(listing.price).toEqual({ kind: 'credits', credits: 26 })
  })

  it('loads every page and skips orders that name no item', async () => {
    const first = Array.from({ length: 100 }, (_, i) => trade(`t${i}`, String(i), null))
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ data: first, total: 102 }))
      .mockResolvedValueOnce(
        jsonResponse({ data: [trade('t100', '100', null), trade('t101', null, null)], total: 102 })
      )
    const listings = await fetchCancelledListings(ADDRESS)

    expect(listings).toHaveLength(101)
    expect(new URL(mockedFetch.mock.calls[1][2], 'https://x').searchParams.get('skip')).toBe('100')
  })

  it('stops at an empty page even when the total says there is more', async () => {
    mockedFetch
      .mockResolvedValueOnce(jsonResponse({ data: [trade('t1', '1', null)], total: 5 }))
      .mockResolvedValueOnce(jsonResponse({ data: [], total: 5 }))
    await expect(fetchCancelledListings(ADDRESS)).resolves.toHaveLength(1)
    expect(mockedFetch).toHaveBeenCalledTimes(2)
  })

  it('stops after a bounded number of pages', async () => {
    let n = 0
    mockedFetch.mockImplementation(async () =>
      jsonResponse({ data: Array.from({ length: 100 }, () => trade(`t${n++}`, '1', null)), total: 1_000_000 })
    )
    await expect(fetchCancelledListings(ADDRESS)).resolves.toHaveLength(2000)
    expect(mockedFetch).toHaveBeenCalledTimes(20)
  })

  it('fails when the server refuses or answers something else', async () => {
    mockedFetch.mockResolvedValueOnce(jsonResponse({ ok: false, message: 'Unauthorized' }, 401))
    await expect(fetchCancelledListings(ADDRESS)).rejects.toThrow(expect.objectContaining({ status: 401 }))
    mockedFetch.mockResolvedValueOnce(jsonResponse({}, 503))
    await expect(fetchCancelledListings(ADDRESS)).rejects.toBeInstanceOf(HttpError)

    mockedFetch.mockResolvedValueOnce(jsonResponse({ ok: true, data: { data: [] } }))
    await expect(fetchCancelledListings(ADDRESS)).rejects.toThrow(/unavailable/)

    // A trade the client can't read is a schema mismatch to report, not a crash.
    mockedFetch.mockResolvedValueOnce(jsonResponse({ data: [{ id: 't1', asset: null, price: null }], total: 1 }))
    await expect(fetchCancelledListings(ADDRESS)).rejects.toBeInstanceOf(HttpError)
  })
})

const listing = (id: string, contractAddress: string, itemId: string): CancelledListing => ({
  id,
  contractAddress,
  itemId,
  price: null
})

describe('cancelledContracts', () => {
  it('counts the cancelled listings per collection contract, most first', () => {
    const listings = [listing('a', '0x1', '0'), listing('b', '0x2', '0'), listing('c', '0x2', '1')]
    expect(cancelledContracts(listings)).toEqual([
      { contractAddress: '0x2', count: 2 },
      { contractAddress: '0x1', count: 1 }
    ])
  })
})

describe('withoutItem', () => {
  it('drops the listings of the item put on sale again, whatever the address casing', () => {
    const listings = [listing('a', '0xab', '0'), listing('b', '0xab', '1'), listing('c', '0xcd', '0')]
    expect(withoutItem(listings, '0xAB', '0').map(l => l.id)).toEqual(['b', 'c'])
  })
})

describe('cancelledCollectionRows', () => {
  const collection = (id: string, contractAddress: string, owner = ADDRESS) =>
    ({ id, contractAddress, owner }) as Collection

  it('names the collections the wallet sells from, with their counts, and the listings they account for', () => {
    const listings = [
      listing('a', '0x1', '0'),
      listing('b', '0x2', '0'),
      listing('c', '0x2', '1'),
      listing('d', '0x3', '0')
    ]
    const collections = [
      collection('one', '0x1'),
      collection('two', '0X2'),
      collection('managed', '0x3', '0x00000000000000000000000000000000000000bb')
    ]

    const { rows, listingIds } = cancelledCollectionRows(listings, collections, ADDRESS.toUpperCase())
    expect(rows.map(row => [row.collection.id, row.count])).toEqual([
      ['two', 2],
      ['one', 1]
    ])
    expect(listingIds).toEqual(['a', 'b', 'c'])
  })
})

describe('cancelledItemRows', () => {
  it('matches the collection’s items by contract and token id', () => {
    const hat = { id: 'i1', tokenId: '3' } as Item
    const draft = { id: 'i2', tokenId: undefined } as Item
    const listings = [listing('a', '0xab', '3'), listing('b', '0xab', '9'), listing('c', '0xcd', '3')]

    expect(cancelledItemRows(listings, '0xAB', [hat, draft])).toEqual([{ listing: listings[0], item: hat }])
    expect(cancelledItemRows(listings, undefined, [hat])).toEqual([])
  })
})
