import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const WALLET = '0x00000000000000000000000000000000000000Aa'
const OTHER_WALLET = '0x00000000000000000000000000000000000000bb'

// The memory also lives for the page's lifetime, so every spec loads a fresh module (a fresh visit).
async function load() {
  vi.resetModules()
  return import('./cancelledListingsNotice')
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('cancelled listings notice memory', () => {
  it('keeps a dismissed notice hidden for that wallet and page only', async () => {
    const { dismissCancelledListingsNotice, isCancelledListingsNoticeDismissed } = await load()
    dismissCancelledListingsNotice(WALLET, 'collections', ['t1', 't2'])

    expect(isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t1', 't2'])).toBe(true)
    expect(isCancelledListingsNoticeDismissed(WALLET.toLowerCase(), 'collections', ['t1', 't2'])).toBe(true)
    expect(isCancelledListingsNoticeDismissed(WALLET, 'collection-1', ['t1', 't2'])).toBe(false)
    expect(isCancelledListingsNoticeDismissed(OTHER_WALLET, 'collections', ['t1', 't2'])).toBe(false)
  })

  it('stays hidden as listings are put on sale again, and comes back with a new cancelled one', async () => {
    const { dismissCancelledListingsNotice, isCancelledListingsNoticeDismissed } = await load()
    dismissCancelledListingsNotice(WALLET, 'collections', ['t1', 't2'])

    expect(isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t2'])).toBe(true)
    expect(isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t2', 't3'])).toBe(false)
  })

  it('remembers it on the next visit through local storage', async () => {
    const first = await load()
    first.dismissCancelledListingsNotice(WALLET, 'collections', ['t1'])

    const next = await load()
    expect(next.isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t1'])).toBe(true)
  })

  it('still hides it for the rest of the visit when storage refuses writes', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const { dismissCancelledListingsNotice, isCancelledListingsNoticeDismissed } = await load()
    dismissCancelledListingsNotice(WALLET, 'collections', ['t1'])

    expect(isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t1'])).toBe(true)
  })

  it('shows the notice when what was stored is unreadable', async () => {
    localStorage.setItem(`cancelled-listings-dismissed:${WALLET.toLowerCase()}:collections`, '{nope')
    const { isCancelledListingsNoticeDismissed } = await load()

    expect(isCancelledListingsNoticeDismissed(WALLET, 'collections', ['t1'])).toBe(false)
  })
})
