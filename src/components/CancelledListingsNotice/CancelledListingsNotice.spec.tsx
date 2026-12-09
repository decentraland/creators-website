import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TranslationProvider } from '~/intl'
import { track } from '~/lib/analytics'
import { CancelledListingsNotice } from './CancelledListingsNotice'

vi.mock('~/lib/analytics', () => ({ track: vi.fn() }))

const ADDRESS = '0x00000000000000000000000000000000000000aa'
// The dismissal memory outlives a render (it is per page load), so each spec uses listings of its own.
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

beforeEach(() => {
  localStorage.clear()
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
