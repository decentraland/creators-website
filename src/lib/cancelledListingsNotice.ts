const STORAGE_PREFIX = 'cancelled-listings-dismissed:'
// Kept for the page's lifetime too: with storage blocked, a dismissed notice must not come back on the next render.
const dismissedThisVisit = new Map<string, ReadonlySet<string>>()

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const keyOf = (address: string, scope: string) => `${STORAGE_PREFIX}${address.toLowerCase()}:${scope}`

function readDismissed(key: string): ReadonlySet<string> {
  const inMemory = dismissedThisVisit.get(key)
  if (inMemory) return inMemory
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(key) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

/**
 * Whether the wallet dismissed the notice of this page (`scope`: the collections list or one collection) while it
 * listed every one of these cancelled listings. A listing it did not show brings the notice back.
 */
export function isCancelledListingsNoticeDismissed(address: string, scope: string, listingIds: string[]): boolean {
  const dismissed = readDismissed(keyOf(address, scope))
  return listingIds.every(id => dismissed.has(id))
}

/** Hides the page's notice until another cancelled listing shows up. Best effort. */
export function dismissCancelledListingsNotice(address: string, scope: string, listingIds: string[]): void {
  const key = keyOf(address, scope)
  dismissedThisVisit.set(key, new Set(listingIds))
  try {
    storage()?.setItem(key, JSON.stringify(listingIds))
  } catch {
    // Private windows may refuse writes: the notice then shows again on the next visit only.
  }
}
