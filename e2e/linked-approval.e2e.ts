import { zeroHash } from 'viem'
import { afterEach, describe, expect, it } from 'vitest'
import { THIRD_PARTY_ID, linkedCollection, linkedItem, thirdParty } from './fixtures'
import { launchApp, type App } from './helpers/app'
import { byTestId, clickTestId, recordDialog, waitForEnabled, waitForTestId } from './helpers/dom'
import { TEST_ADDRESS } from './helpers/session'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const CREATOR = '0x' + '44'.repeat(20)
// A cheque the creator signed for two new slots.
const CHEQUE = { signature: '0x' + 'ab'.repeat(32) + '11'.repeat(32) + '1b', qty: 2, salt: '0x' + '01'.repeat(32) }
const NOW = new Date().toISOString()
const submitted = linkedCollection({ name: 'Brand X Hats' })
// Submitted for review and never approved: no Catalyst entity yet.
const items = [0, 1].map(index => linkedItem(submitted, index, { is_published: true, catalyst_content_hash: null }))
const pendingCuration = (itemId: string) => ({
  id: `item-curation-${itemId}`,
  item_id: itemId,
  status: 'pending' as const,
  content_hash: null as string | null,
  is_mapping_complete: true,
  created_at: NOW,
  updated_at: NOW
})

/**
 * Each item's curated content hash, computed in the page by the app's own function: the fake must hold exactly
 * what the creator submitted, or the approval refuses to put a root on chain.
 */
async function curatedHashes(a: App): Promise<string[]> {
  const rows = JSON.stringify({ collection: submitted, items })
  const hashes = await a.page.evaluate(`(async () => {
    const { collection, items } = ${rows};
    const [{ fromRemoteCollection, fromRemoteItem }, { computeLinkedItemContentHash }] = await Promise.all([
      import('/src/lib/builder/mappers.ts'),
      import('/src/lib/catalystEntity.ts')
    ]);
    return items.map(item => computeLinkedItemContentHash(fromRemoteCollection(collection), fromRemoteItem(item)));
  })()`)
  return hashes as string[]
}

describe('linked collection approval', () => {
  it('puts the merkle root on chain, then deploys every item with its proof, with nobody assigned', async () => {
    app = await launchApp({
      path: '/',
      builder: {
        collections: [submitted],
        items,
        thirdParties: [thirdParty({ managers: [CREATOR] })],
        itemCurations: items.map(item => pendingCuration(item.id)),
        curations: [
          {
            id: `curation-${submitted.id}`,
            collection_id: submitted.id,
            status: 'pending',
            assignee: null,
            created_at: NOW,
            updated_at: NOW
          }
        ],
        committee: [TEST_ADDRESS]
      }
    })
    const { page } = app

    const hashes = await curatedHashes(app)
    items.forEach((item, index) => {
      app!.builder.items.get(item.id)!.local_content_hash = hashes[index]
      app!.builder.itemCurations.get(item.id)!.content_hash = hashes[index]
    })
    app.builder.approvalData.set(submitted.id, {
      cheque: CHEQUE,
      root: null,
      content_hashes: Object.fromEntries(items.map((item, index) => [item.id, hashes[index]])),
      chequeWasConsumed: false
    })

    await page.goto(new URL(`/collections/editor?collection=${submitted.id}&reviewing=true`, page.url()).href)
    await waitForTestId(page, 'review-bar', 30_000)
    // Approval waits until the curator has looked at every item.
    await clickTestId(page, 'review-linked-next')
    await waitForEnabled(page, 'review-action-approve', 30_000)
    await clickTestId(page, 'review-action-approve')

    await waitForTestId(page, 'approval-step-root', 30_000)
    expect(app.builder.curations.get(submitted.id)?.assignee).toBeNull()
    expect(await page.$eval(`${byTestId('approval-flow-modal')} h2`, el => el.textContent)).toBeTruthy()
    await clickTestId(page, 'approval-root')
    await waitForTestId(page, 'approval-deploy', 60_000)
    const rootTx = app.transactions.find(tx => tx.fn === 'reviewThirdPartyWithRoot')
    expect(rootTx?.args?.thirdPartyId).toBe(THIRD_PARTY_ID)
    expect(rootTx?.args?.root).not.toBe(zeroHash)
    // The root transaction spends the creator's cheque: its two slots, under the salt they signed.
    const slots = rootTx?.args?.slots as Array<{ qty: bigint; salt: string }>
    expect(slots.map(slot => [Number(slot.qty), slot.salt])).toEqual([[CHEQUE.qty, CHEQUE.salt]])

    const uploading = await recordDialog(page, 'approval-uploading')
    await clickTestId(page, 'approval-deploy')
    await waitForTestId(page, 'success-modal-modal', 60_000)
    expect(await uploading()).toEqual({ titleBar: null, name: 'Approve Collection' })
    expect(app.writes.filter(write => write === 'POST /content/entities')).toHaveLength(items.length)
    expect(items.map(item => app!.builder.itemCurations.get(item.id)?.status)).toEqual(['approved', 'approved'])
    await app.waitForEvent('Approve TP Collection', { collectionId: submitted.id, items: items.length })
  })

  it('lets a curator who is not the assignee reject without taking the review over', async () => {
    const other = '0x' + '55'.repeat(20)
    app = await launchApp({
      path: `/collections/editor?collection=${submitted.id}&reviewing=true`,
      builder: {
        collections: [submitted],
        items,
        thirdParties: [thirdParty({ managers: [CREATOR] })],
        itemCurations: items.map(item => pendingCuration(item.id)),
        curations: [
          {
            id: `curation-${submitted.id}`,
            collection_id: submitted.id,
            status: 'pending',
            assignee: other,
            created_at: NOW,
            updated_at: NOW
          }
        ],
        committee: [TEST_ADDRESS, other]
      }
    })
    const { page } = app
    await waitForTestId(page, 'review-bar', 30_000)

    await clickTestId(page, 'review-action-reject')
    await clickTestId(page, 'review-reject-confirm')

    await page.waitForFunction(() => !document.querySelector('[data-testid="review-reject"]'), { timeout: 15_000 })
    expect(app.builder.curations.get(submitted.id)?.assignee).toBe(other)
    expect(items.map(item => app!.builder.itemCurations.get(item.id)?.status)).toEqual(['rejected', 'rejected'])
  })

  it('tells the curator an item must be saved again when its stored hash no longer matches its content', async () => {
    const stale = '0x' + 'cd'.repeat(32)
    app = await launchApp({
      path: `/collections/editor?collection=${submitted.id}&reviewing=true`,
      builder: {
        collections: [submitted],
        items: [{ ...items[0], local_content_hash: stale }],
        thirdParties: [thirdParty({ managers: [CREATOR] })],
        itemCurations: [{ ...pendingCuration(items[0].id), content_hash: stale }],
        committee: [TEST_ADDRESS]
      }
    })
    app.builder.approvalData.set(submitted.id, {
      cheque: { ...CHEQUE, qty: 1 },
      root: null,
      content_hashes: { [items[0].id]: stale },
      chequeWasConsumed: false
    })
    const { page } = app
    await waitForTestId(page, 'review-bar', 30_000)
    await waitForEnabled(page, 'review-action-approve', 30_000)
    await clickTestId(page, 'review-action-approve')

    await waitForTestId(page, 'approval-stale-hash', 30_000)
    expect(await page.$eval(byTestId('approval-stale-hash'), el => el.textContent)).toContain(items[0].name)
    expect(app.transactions).toHaveLength(0)
  })
})
