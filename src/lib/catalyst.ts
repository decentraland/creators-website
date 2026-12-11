// Read-only client for the Catalyst content server: the deployed entity of a published item is the
// version the world and the marketplace show, which the builder copy is compared against.
import { type BodyShape, type Entity, type WearableCategory } from '@dcl/schemas'
import { config } from '~/config'
import { getBaseWearableName, type BaseWearable } from './avatar'

const contentUrl = () => `${config.get('PEER_URL')}/content`

/** The active entities deployed under the given pointers (item URNs). Pointers with no entity are simply absent. */
export async function fetchEntitiesByPointers(pointers: string[]): Promise<Entity[]> {
  if (pointers.length === 0) return []
  const response = await fetch(`${contentUrl()}/entities/active`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pointers })
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`catalyst request failed: entities/active (${response.status})`)
  }
  return (await response.json()) as Entity[]
}

/** One deployed file by hash. */
export async function fetchCatalystContent(hash: string): Promise<Blob> {
  const response = await fetch(`${contentUrl()}/contents/${hash}`)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`catalyst request failed: contents/${hash} (${response.status})`)
  }
  return response.blob()
}

/** The hashes among `hashes` the content server already stores, which a deployment doesn't need to upload. */
export async function fetchAvailableContent(hashes: string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set()
  const query = hashes.map(hash => `cid=${encodeURIComponent(hash)}`).join('&')
  const response = await fetch(`${contentUrl()}/available-content?${query}`)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`catalyst request failed: available-content (${response.status})`)
  }
  const results = (await response.json()) as { cid: string; available: boolean }[]
  return new Set(results.filter(result => result.available).map(result => result.cid))
}

/**
 * The content server turned a deployment away for its per-client limits. They clear with time and every further
 * request counts against them, so callers stop deploying instead of moving on to the next item.
 */
export class CatalystRateLimitError extends Error {
  reason = 'rate_limited' as const
  /** Seconds until the limit clears, when the server said so. */
  retryAfterSeconds: number | null

  constructor(retryAfterSeconds: number | null) {
    super(`catalyst deployment rate limited (retry after ${retryAfterSeconds ?? 'unknown'}s)`)
    this.name = 'CatalystRateLimitError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

function parseRetryAfter(header: string | null): number | null {
  const seconds = Number(header)
  return header && Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null
}

/** Deploys an entity: POST /content/entities with the multipart body of `buildDeploymentForm`. */
export async function deployEntity(form: FormData): Promise<void> {
  const response = await fetch(`${contentUrl()}/entities`, { method: 'POST', body: form })
  if (response.status === 429) {
    await response.body?.cancel()
    throw new CatalystRateLimitError(parseRetryAfter(response.headers.get('Retry-After')))
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { errors?: string[]; error?: string }
    const errors = body.errors ?? (body.error ? [body.error] : [])
    throw new Error(`catalyst deployment failed (${response.status}): ${errors.join(' ')}`)
  }
  await response.body?.cancel()
}

const BASE_AVATARS_COLLECTION = 'urn:decentraland:off-chain:base-avatars'

type CatalystWearable = {
  id: string
  data: {
    category: WearableCategory
    hides?: string[]
    replaces?: string[]
    representations: Array<{ bodyShapes: BodyShape[] }>
  }
}

/**
 * The base-avatars catalog the preview mannequin is dressed from (legacy handleFetchBaseWearables):
 * wearables that hide or replace anything are dropped, they would fight with the item being edited.
 */
export async function fetchBaseWearables(): Promise<BaseWearable[]> {
  const response = await fetch(
    `${config.get('PEER_URL')}/lambdas/collections/wearables?collectionId=${BASE_AVATARS_COLLECTION}`
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`catalyst request failed: base wearables (${response.status})`)
  }
  const { wearables } = (await response.json()) as { wearables: CatalystWearable[] }
  return wearables
    .filter(wearable => !wearable.data.hides?.length && !wearable.data.replaces?.length)
    .map(wearable => ({
      urn: wearable.id,
      category: wearable.data.category,
      bodyShapes: Array.from(
        new Set(wearable.data.representations.flatMap(representation => representation.bodyShapes))
      ),
      name: getBaseWearableName(wearable.id)
    }))
}
