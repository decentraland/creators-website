import { afterEach, describe, expect, it } from 'vitest'
import { LINKED_CONTRACT, THIRD_PARTY_ID, linkedCollection, linkedItem, thirdParty } from './fixtures'
import { launchApp, type App } from './helpers/app'
import { byTestId, check, clickTestId, isShown, waitForEnabled, waitForTestId } from './helpers/dom'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

describe('linked collections', () => {
  it('shows a published linked collection to a manager of its third party', async () => {
    const published = linkedCollection()
    const item = linkedItem(published, 0, { is_published: true, catalyst_content_hash: 'bafylinked0' })
    app = await launchApp({
      path: `/collections/${published.id}`,
      builder: { collections: [published], items: [item], thirdParties: [thirdParty()] }
    })
    const { page } = app
    await waitForTestId(page, 'linked-item-row')
    expect(await page.$eval(byTestId('collection-status'), el => el.getAttribute('data-status'))).toBe('linked')
    expect(await page.$eval(byTestId('linked-contract-address'), el => el.textContent?.toLowerCase())).toContain(
      LINKED_CONTRACT.slice(0, 6)
    )
    await app.waitForEvent('View linked collection', { collectionId: published.id, item_count: 1, network: 'amoy' })
  })

  it('submits mapped items for review with a signed slots cheque', async () => {
    const draft = linkedCollection({ is_published: false })
    const items = [linkedItem(draft, 0), linkedItem(draft, 1)]
    app = await launchApp({
      path: `/collections/${draft.id}`,
      builder: { collections: [draft], items, thirdParties: [thirdParty()], slots: { [THIRD_PARTY_ID]: 10 } }
    })
    const { page } = app
    await waitForTestId(page, 'linked-item-row')

    await clickTestId(page, 'linked-select-all')
    await waitForEnabled(page, 'publish-linked-items')
    await clickTestId(page, 'publish-linked-items')
    await waitForTestId(page, 'publish-linked-modal')

    await waitForTestId(page, 'publish-name-step')
    await page.waitForSelector(byTestId('publish-name-loading'), { hidden: true })
    await page.type(byTestId('publish-email-input'), 'jane.doe@example.com')
    await check(page, 'publish-name-accept')
    await clickTestId(page, 'publish-name-confirm')

    await waitForTestId(page, 'publish-linked-items-step')
    await check(page, 'publish-linked-items-accept')
    await clickTestId(page, 'publish-linked-items-confirm')

    // Enough slots are left, so the payment step only asks to accept the terms.
    await waitForTestId(page, 'publish-linked-payment-step', 30_000)
    await check(page, 'publish-linked-terms-accept')
    await waitForEnabled(page, 'publish-linked-submit', 30_000)
    await clickTestId(page, 'publish-linked-submit')

    await waitForTestId(page, 'publish-success-modal', 60_000)
    expect(app.transactions).toHaveLength(0)
    expect(items.map(item => app!.builder.itemCurations.get(item.id)?.status)).toEqual(['pending', 'pending'])
    expect(app.builder.slots[THIRD_PARTY_ID]).toBe(8)
    expect(app.writes).toContain(`POST /v1/collections/${draft.id}/tos`)
    await app.waitForEvent('Publish TP Items', { collectionId: draft.id, items: 2 })
  })

  it('sends edited and rejected items back to review, asking the email only once', async () => {
    const published = linkedCollection()
    const edited = linkedItem(published, 0, {
      is_published: true,
      is_approved: true,
      catalyst_content_hash: 'bafyold0'
    })
    const rejected = linkedItem(published, 1, { is_published: true })
    const curated = (itemId: string, status: 'approved' | 'rejected', hash: string) => ({
      id: `item-curation-${itemId}`,
      item_id: itemId,
      status,
      content_hash: hash,
      is_mapping_complete: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    app = await launchApp({
      path: `/collections/${published.id}`,
      builder: {
        collections: [published],
        items: [edited, rejected],
        thirdParties: [thirdParty()],
        itemCurations: [curated(edited.id, 'approved', 'bafyold0'), curated(rejected.id, 'rejected', 'bafylinked1')]
      }
    })
    const { page } = app
    const status = (itemId: string) =>
      page.$eval(`[data-testid="linked-item-row"][data-item-id="${itemId}"] ${byTestId('linked-item-status')}`, el => [
        el.getAttribute('data-status'),
        el.textContent?.toLowerCase()
      ])
    const waitForStatus = (itemId: string, value: string) =>
      page.waitForFunction(
        (itemId, value) =>
          document
            .querySelector(
              `[data-testid="linked-item-row"][data-item-id="${itemId}"] [data-testid="linked-item-status"]`
            )
            ?.getAttribute('data-status') === value,
        { timeout: 20_000 },
        itemId,
        value
      )
    const selectRow = (itemId: string) =>
      page.$eval(`[data-item-id="${itemId}"] ${byTestId('linked-item-select')}`, el => (el as HTMLInputElement).click())
    await waitForStatus(edited.id, 'ready_to_push')
    expect(await status(edited.id)).toEqual(['ready_to_push', 'modified'])
    expect(await status(rejected.id)).toEqual(['rejected', 'needs fixes'])

    // No email known yet: it is asked with the terms.
    await selectRow(edited.id)
    await waitForEnabled(page, 'publish-linked-items')
    await clickTestId(page, 'publish-linked-items')
    await clickTestId(page, 'push-linked-continue')
    await page.type(byTestId('push-linked-email'), 'jane.doe@example.com')
    await check(page, 'push-linked-terms-accept')
    await clickTestId(page, 'push-linked-submit')
    await waitForStatus(edited.id, 'under_review')

    // The rejected item goes back with the confirmation alone: no email, no publish wizard, no cheque.
    await selectRow(rejected.id)
    await waitForEnabled(page, 'publish-linked-items')
    await clickTestId(page, 'publish-linked-items')
    await waitForTestId(page, 'push-linked-terms-notice')
    await clickTestId(page, 'push-linked-submit')
    await waitForStatus(rejected.id, 'under_review')
    expect(await isShown(page, 'publish-linked-modal')).toBe(false)

    expect(app.writes.filter(write => write === `POST /v1/collections/${published.id}/tos`)).toHaveLength(2)
    expect(app.writes).toContain(`POST /v1/items/${rejected.id}/curation`)
    expect(app.writes).not.toContain(`POST /v1/collections/${published.id}/publish`)
    expect(app.transactions).toHaveLength(0)
    await app.waitForEvent('Push TP Changes', { collectionId: published.id, items: 1, failed: 0 })
  })
})
