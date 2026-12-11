import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type * as Intl from '~/intl'
import type * as Analytics from '~/lib/analytics'
import type * as Notice from './CancelledListingsNotice'

vi.mock('~/lib/analytics', () => ({ track: vi.fn() }))

const ADDRESS = '0x00000000000000000000000000000000000000aa'

// The dismissal memory lives for the page load, so every spec loads fresh modules (a fresh visit).
let CancelledListingsNotice: typeof Notice.CancelledListingsNotice
let TranslationProvider: typeof Intl.TranslationProvider
let track: typeof Analytics.track
const wrapper = ({ children }: { children: ReactNode }) => <TranslationProvider>{children}</TranslationProvider>

function renderNotice(listingIds: string[], collectionId?: string) {
  return render(
    <CancelledListingsNotice
      address={ADDRESS}
      collectionId={collectionId}
      listingIds={listingIds}
      title="2 listings were cancelled"
      description="Put them on sale again."
      testId="notice"
    >
      <li>Neon Bandana</li>
    </CancelledListingsNotice>,
    { wrapper }
  )
}

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  ;({ CancelledListingsNotice } = await import('./CancelledListingsNotice'))
  ;({ TranslationProvider } = await import('~/intl'))
  ;({ track } = await import('~/lib/analytics'))
  vi.mocked(track).mockClear()
})

describe('CancelledListingsNotice', () => {
  it('tells about the cancelled listings and stays away once dismissed', async () => {
    const { unmount } = renderNotice(['t1', 't2'], 'c1')
    expect(screen.getByTestId('notice')).toHaveTextContent('Neon Bandana')
    expect(track).toHaveBeenCalledWith('Cancelled listings notice', {
      page: 'collection',
      collectionId: 'c1',
      count: 2
    })

    await userEvent.click(screen.getByTestId('notice-dismiss'))
    expect(screen.queryByTestId('notice')).not.toBeInTheDocument()
    expect(track).toHaveBeenCalledWith('Dismiss cancelled listings notice', {
      page: 'collection',
      collectionId: 'c1',
      count: 2
    })

    unmount()
    renderNotice(['t1', 't2'], 'c1')
    expect(screen.queryByTestId('notice')).not.toBeInTheDocument()
  })

  it('comes back when another listing is cancelled', async () => {
    const { rerender } = renderNotice(['t1'])
    await userEvent.click(screen.getByTestId('notice-dismiss'))

    rerender(
      <CancelledListingsNotice
        address={ADDRESS}
        listingIds={['t1', 't2']}
        title="2 listings were cancelled"
        description="Put them on sale again."
        testId="notice"
      >
        <li>Neon Bandana</li>
      </CancelledListingsNotice>
    )
    expect(screen.getByTestId('notice')).toBeInTheDocument()
  })

  it('counts an impression again only for a listing it has not shown', () => {
    const { rerender } = renderNotice(['t1', 't2'])
    const notice = (listingIds: string[]) => (
      <CancelledListingsNotice
        address={ADDRESS}
        listingIds={listingIds}
        title="Cancelled"
        description="Put them on sale again."
        testId="notice"
      >
        <li>Neon Bandana</li>
      </CancelledListingsNotice>
    )
    rerender(notice(['t2']))
    expect(track).toHaveBeenCalledTimes(1)

    rerender(notice(['t2', 't3']))
    expect(track).toHaveBeenCalledTimes(2)
    expect(track).toHaveBeenLastCalledWith('Cancelled listings notice', {
      page: 'collections',
      collectionId: undefined,
      count: 2
    })
  })

  it('dismissing one page’s notice leaves the others', async () => {
    const { unmount } = renderNotice(['t9'])
    await userEvent.click(screen.getByTestId('notice-dismiss'))
    unmount()

    renderNotice(['t9'], 'c9')
    expect(screen.getByTestId('notice')).toBeInTheDocument()
  })

  it('renders nothing without cancelled listings', () => {
    renderNotice([])
    expect(screen.queryByTestId('notice')).not.toBeInTheDocument()
    expect(track).not.toHaveBeenCalled()
  })
})
