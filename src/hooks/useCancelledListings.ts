import { useCallback, useMemo } from 'react'
import { useQueries, useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useFeatureFlag } from '~/hooks/useFeatureFlag'
import { collectionsByContractQuery } from '~/hooks/useCollectionByContractLink'
import { fetchCancelledListings, withoutItem, type CancelledListing } from '~/lib/cancelledListings'
import { findCollectionByContract, type Collection } from '~/lib/collections'
import { FeatureFlag } from '~/lib/featureFlags'

const KEY = 'cancelled-listings'
const NONE: CancelledListing[] = []

/**
 * The wallet's item listings cancelled by the marketplace's signature-index bump, behind its flag and the off-chain
 * orders one (without it there is no way to re-list). Read once per page
 * load: while the endpoint fails (until its indexer is promoted) the notices stay hidden and later pages don't ask
 * again (the query cache reports the failure).
 */
export function useCancelledListings(address: string | undefined): CancelledListing[] {
  const banner = useFeatureFlag(FeatureFlag.CANCELLED_ORDERS_BANNER, { enabled: !!address })
  const orders = useFeatureFlag(FeatureFlag.OFFCHAIN_PUBLIC_ITEM_ORDERS, { enabled: !!address })
  const query = useQuery({
    queryKey: [KEY, address?.toLowerCase()],
    queryFn: () => fetchCancelledListings(address!),
    enabled: !!address && banner.enabled && orders.enabled,
    staleTime: Infinity,
    retry: 1,
    retryOnMount: false,
    // A visitor's network failing (offline, blockers) is not the server's problem.
    meta: { reportOnlyHttpErrors: true }
  })
  return query.data ?? NONE
}

/** An item is on sale again: it leaves the cancelled listings now, and the next page that reads them refetches. */
export function markRelisted(queryClient: QueryClient, address: string, contractAddress: string, itemId: string): void {
  const queryKey = [KEY, address.toLowerCase()]
  queryClient.setQueryData<CancelledListing[]>(queryKey, current =>
    current ? withoutItem(current, contractAddress, itemId) : current
  )
  void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
}

/**
 * The wallet's collections deployed at these contracts, in the same order, or null until every lookup settled; a
 * contract the wallet has no collection at, or whose lookup failed, is left out.
 */
export function useCollectionsByContract(address: string | undefined, contracts: string[]): Collection[] | null {
  // Stable, so the combined list keeps its identity until an answer changes.
  const combine = useCallback(
    (results: UseQueryResult<Collection[]>[]) =>
      results.some(result => result.isPending)
        ? null
        : contracts.flatMap((contract, i) => {
            const match = results[i]?.data && findCollectionByContract(results[i].data, contract)
            return match ? [match] : []
          }),
    [contracts]
  )
  const queries = useMemo(
    () =>
      contracts.map(contract => ({
        ...collectionsByContractQuery(address, contract),
        enabled: !!address,
        staleTime: 30_000
      })),
    [address, contracts]
  )
  return useQueries({ queries, combine })
}
