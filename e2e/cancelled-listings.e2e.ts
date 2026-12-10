import { afterEach, describe, expect, it } from 'vitest'
import { publishedCollection, publishedItem } from './fixtures'
import { launchApp, type App } from './helpers/app'
import { byTestId, clickTestId, isShown, waitForTestId } from './helpers/dom'
import { MARKETPLACE_V3, type CancelledTrade } from './helpers/market'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const live = publishedCollection({ name: 'Neon Streetwear', minters: [MARKETPLACE_V3] })
const bandana = publishedItem(live, 0, { name: 'Neon Bandana' })
const cap = publishedItem(live, 1, { name: 'Neon Cap' })
const flags = {
  'dapps-cancelled-orders-banner': true,
  'dapps-offchain-public-item-orders': true,
  'builder-credits-primary-listings': true
}

/** A listing of `itemId` signed on an older marketplace, priced in credits (USD-pegged MANA) or in MANA wei. */
const cancelled = (id: string, itemId: string, credits: number, manaWei?: bigint): CancelledTrade => ({
  id,
  type: 'public_item_order',
  asset: { contractAddress: live.contract_address!, itemId, tokenId: null, name: null, image: null },
  price:
    manaWei === undefined
      ? { assetType: 2, amount: (BigInt(credits) * 10n ** 17n).toString() }
      : { assetType: 1, amount: manaWei.toString() }
})

const relistItem = async (page: App['page'], itemId: string) => {
  const relist = await page.waitForSelector(
    `${byTestId('cancelled-item')}[data-item-id="${itemId}"] ${byTestId('cancelled-item-relist')}`
  )
  await relist!.click()
  await waitForTestId(page, 'sell-item-form')
  return page.$eval(byTestId('sell-price-input'), el => (el as HTMLInputElement).value)
}

describe('listings cancelled by the marketplace upgrade', () => {
  it('leads from the collections list to the collection and puts an item on sale again at its previous price', async () => {
    app = await launchApp({
      path: '/collections',
      builder: { collections: [live], items: [bandana, cap] },
      market: { cancelledTrades: [cancelled('t1', '0', 25), cancelled('t2', '1', 40)] },
      flags
    })
    const { page } = app

    const link = await waitForTestId(page, 'cancelled-collection-link')
    expect(await link.evaluate(el => el.textContent)).toMatch(/Neon Streetwear.*2 listings/)
    await app.waitForEvent('Cancelled listings notice', { page: 'collections', count: 2 })
    await link.click()

    await waitForTestId(page, 'cancelled-items-notice')
    expect(await relistItem(page, bandana.id)).toBe('25')
    await app.waitForEvent('Relist cancelled listing', { collectionId: live.id, itemId: bandana.id })

    await clickTestId(page, 'sell-submit')
    await waitForTestId(page, 'success-modal-modal', 30_000)
    const [listed] = [...app.market.trades.values()]
    expect(BigInt((listed.received as Array<{ amount: string }>)[0].amount)).toBe(25n * 10n ** 17n)
    await clickTestId(page, 'success-modal-done')

    // The re-listed item leaves the notice; the other one is still waiting.
    await page.waitForFunction(
      id => !document.querySelector(`[data-testid="cancelled-item"][data-item-id="${id}"]`),
      {},
      bandana.id
    )
    expect(await isShown(page, 'cancelled-item')).toBe(true)
  })

  it('prefills the MANA price the notice shows, and a credits price in MANA while credits are off', async () => {
    app = await launchApp({
      path: `/collections/${live.id}`,
      builder: { collections: [live], items: [bandana, cap] },
      market: { cancelledTrades: [cancelled('t1', '0', 25), cancelled('t2', '1', 0, 1_239_000_000_000_000_000n)] },
      flags: { ...flags, 'builder-credits-primary-listings': false }
    })
    const { page } = app

    const capPrice = await page.waitForSelector(
      `${byTestId('cancelled-item')}[data-item-id="${cap.id}"] ${byTestId('cancelled-item-price')}`
    )
    expect(await capPrice!.evaluate(el => el.textContent)).toMatch(/1\.24/)
    expect(await relistItem(page, cap.id)).toBe('1.24')
    await clickTestId(page, 'sell-item-modal-close')

    // $2.50 at the fake oracle's ~$0.2696 per MANA, rounded up to the cent.
    expect(await relistItem(page, bandana.id)).toBe('9.28')
  })

  it('stays dismissed on the next visit until another listing is cancelled', async () => {
    app = await launchApp({
      path: '/collections',
      builder: { collections: [live], items: [bandana, cap] },
      market: { cancelledTrades: [cancelled('t1', '0', 25)] },
      flags
    })
    const { page } = app
    await clickTestId(page, 'cancelled-collections-notice-dismiss')
    await app.waitForEvent('Dismiss cancelled listings notice', { page: 'collections', count: 1 })

    // The notice only renders once its collection lookup answered: wait for that before asserting it stays hidden.
    const lookup = page.waitForResponse(response => response.url().includes('contract_address='))
    await page.reload({ waitUntil: 'networkidle2' })
    await lookup
    await waitForTestId(page, 'collections-grid')
    await page.waitForNetworkIdle({ idleTime: 300 })
    expect(await isShown(page, 'cancelled-collections-notice')).toBe(false)

    app.market.cancelledTrades.push(cancelled('t2', '1', 40))
    await page.reload({ waitUntil: 'networkidle2' })
    await waitForTestId(page, 'cancelled-collections-notice')
  })
})
