import { useCallback, useMemo } from 'react'
import { useQueries, useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import { fetchCollections } from '~/lib/builder'
import { fetchCancelledListings, withoutItem, type CancelledListing } from '~/lib/cancelledListings'
import { findCollectionByContract, type Collection } from '~/lib/collections'
import { FeatureFlag } from '~/lib/featureFlags'

const KEY = 'cancelled-listings'
const NONE: CancelledListing[] = []

/**
 * The wallet's item listings cancelled by the marketplace's signature-index bump, behind its flag. Fetched once per
 * page load: until the indexer serves them the endpoint fails, and the notices then stay hidden instead of retrying
 * (the query cache reports the failure).
 */
export function useCancelledListings(address: string | undefined): CancelledListing[] {
  const flag = useFeatureFlag(FeatureFlag.CANCELLED_ORDERS_BANNER, { enabled: !!address })
  const query = useQuery({
    queryKey: [KEY, address?.toLowerCase()],
    queryFn: () => fetchCancelledListings(address!),
    enabled: !!address && flag.enabled,
    staleTime: Infinity,
    retry: 1,
    retryOnMount: false
  })
  return query.data ?? NONE
}

/**
 * An item is on sale again: it leaves the cancelled listings now, and the next page that reads them refetches. Not
 * refetched right away, since the server only drops it once its indexer has seen the new order.
 */
export function markRelisted(queryClient: QueryClient, address: string, contractAddress: string, itemId: string): void {
  const queryKey = [KEY, address.toLowerCase()]
  queryClient.setQueryData<CancelledListing[]>(queryKey, current =>
    current ? withoutItem(current, contractAddress, itemId) : current
  )
  void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
}

/**
 * The wallet's collections deployed at these contracts, in the same order; a contract the wallet has no collection
 * at, or whose lookup failed, is left out. Shares its cache with the `?contract=` link.
 */
export function useCollectionsByContract(address: string | undefined, contracts: string[]): Collection[] {
  // Stable, so the combined list keeps its identity until an answer changes.
  const combine = useCallback(
    (results: UseQueryResult<Collection[]>[]) =>
      contracts.flatMap((contract, i) => {
        const match = results[i]?.data && findCollectionByContract(results[i].data, contract)
        return match ? [match] : []
      }),
    [contracts]
  )
  const queries = useMemo(
    () =>
      contracts.map(contract => ({
        queryKey: ['collections', address, 'contract', contract],
        queryFn: async () =>
          (await fetchCollections(address!, { contractAddress: contract, page: 1, limit: 1 })).results,
        enabled: !!address,
        staleTime: 30_000
      })),
    [address, contracts]
  )
  return useQueries({ queries, combine })
}
