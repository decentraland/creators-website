import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { type CancelledListing } from '~/lib/cancelledListings'
import { type Collection } from '~/lib/collections'
import { FeatureFlag } from '~/lib/featureFlags'
import { setFeatureFlags } from '~/test/featureFlags'

vi.mock('~/lib/featureFlags', async () => {
  const actual = await vi.importActual<typeof import('~/lib/featureFlags')>('~/lib/featureFlags')
  const mock = await import('~/test/featureFlags')
  return { ...actual, getIsFeatureEnabled: mock.getIsFeatureEnabled }
})
const api = vi.hoisted(() => ({ fetchCancelledListings: vi.fn(), fetchCollections: vi.fn() }))
vi.mock('~/lib/cancelledListings', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchCancelledListings: api.fetchCancelledListings
}))
vi.mock('~/lib/builder', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchCollections: api.fetchCollections
}))

const { markRelisted, useCancelledListings, useCollectionsByContract } = await import('./useCancelledListings')

const ADDRESS = '0x00000000000000000000000000000000000000aa'
const HATS = '0x00000000000000000000000000000000000000c1'
const SCARVES = '0x00000000000000000000000000000000000000c2'
const hats = { id: 'hats', contractAddress: HATS } as Collection
const listing = (id: string, itemId: string): CancelledListing => ({ id, contractAddress: HATS, itemId, price: null })

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, wrapper }
}

beforeEach(() => {
  setFeatureFlags(FeatureFlag.CANCELLED_ORDERS_BANNER, FeatureFlag.OFFCHAIN_PUBLIC_ITEM_ORDERS)
  api.fetchCancelledListings.mockReset().mockResolvedValue([listing('t1', '0'), listing('t2', '1')])
  api.fetchCollections.mockReset()
})

describe('useCancelledListings', () => {
  it('reads the wallet’s cancelled listings and drops an item once it is on sale again', async () => {
    const { client, wrapper } = setup()
    const { result } = renderHook(() => useCancelledListings(ADDRESS), { wrapper })
    await waitFor(() => expect(result.current.map(l => l.id)).toEqual(['t1', 't2']))

    act(() => markRelisted(client, ADDRESS, HATS.toUpperCase(), '0'))
    await waitFor(() => expect(result.current.map(l => l.id)).toEqual(['t2']))
  })

  it.each([FeatureFlag.CANCELLED_ORDERS_BANNER, FeatureFlag.OFFCHAIN_PUBLIC_ITEM_ORDERS])(
    'asks nothing with %s off',
    async flag => {
      setFeatureFlags(
        ...[FeatureFlag.CANCELLED_ORDERS_BANNER, FeatureFlag.OFFCHAIN_PUBLIC_ITEM_ORDERS].filter(f => f !== flag)
      )
      const { wrapper } = setup()
      const { result } = renderHook(() => useCancelledListings(ADDRESS), { wrapper })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(result.current).toEqual([])
      expect(api.fetchCancelledListings).not.toHaveBeenCalled()
    }
  )
})

describe('useCollectionsByContract', () => {
  it('waits for every lookup, then leaves out a failed one and a contract with no collection', async () => {
    let failScarves!: (error: Error) => void
    // One promise for the lookup and its retry.
    const scarves = new Promise((_, reject) => (failScarves = reject))
    api.fetchCollections.mockImplementation((_address: string, { contractAddress }: { contractAddress: string }) =>
      contractAddress === HATS ? Promise.resolve({ results: [hats], total: 1, page: 1, pages: 1, limit: 1 }) : scarves
    )
    const contracts = [HATS, SCARVES]
    const { wrapper } = setup()
    const { result } = renderHook(() => useCollectionsByContract(ADDRESS, contracts), { wrapper })

    await waitFor(() => expect(api.fetchCollections).toHaveBeenCalledTimes(2))
    expect(result.current).toBeNull()

    act(() => failScarves(new Error('down')))
    await waitFor(() => expect(result.current).toEqual([hats]))
  })
})
