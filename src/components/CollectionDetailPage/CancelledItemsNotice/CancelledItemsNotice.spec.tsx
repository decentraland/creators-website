import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TranslationProvider } from '~/intl'
import { track } from '~/lib/analytics'
import { type CancelledListing } from '~/lib/cancelledListings'
import { ADDRESS, CONTRACT, collection, item } from '../SellItemFlow/testUtils'
import { CancelledItemsNotice } from './CancelledItemsNotice'

vi.mock('~/lib/analytics', () => ({ track: vi.fn() }))

const wrapper = ({ children }: { children: ReactNode }) => <TranslationProvider>{children}</TranslationProvider>
const hat = item
const scarf = { ...item, id: 'i2', name: 'Pirate Scarf', tokenId: '4' }
const draft = { ...item, id: 'i3', name: 'Draft', tokenId: undefined }

const listing = (id: string, itemId: string, price: CancelledListing['price'], contractAddress = CONTRACT) => ({
  id,
  contractAddress,
  itemId,
  price
})

beforeEach(() => localStorage.clear())

describe('CancelledItemsNotice', () => {
  it('lists this collection’s items with their previous price and puts one on sale again at it', async () => {
    const onRelist = vi.fn()
    const credits = { kind: 'credits' as const, credits: 25 }
    render(
      <CancelledItemsNotice
        address={ADDRESS}
        collection={collection}
        items={[hat, scarf, draft]}
        listings={[
          listing('t1', '3', credits),
          listing('t2', '4', { kind: 'mana', manaWei: 12_500_000_000_000_000_000n }),
          listing('t3', '9', null),
          listing('t4', '3', credits, '0x00000000000000000000000000000000000000dd')
        ]}
        canRelist={() => true}
        onRelist={onRelist}
      />,
      { wrapper }
    )

    const rows = screen.getAllByTestId('cancelled-item')
    expect(rows.map(row => row.getAttribute('data-item-id'))).toEqual(['i1', 'i2'])
    expect(screen.getByTestId('cancelled-items-notice')).toHaveTextContent(/2 listings in this collection/i)
    expect(within(rows[0]).getByTestId('cancelled-item-price')).toHaveTextContent('25')
    expect(within(rows[1]).getByTestId('cancelled-item-price')).toHaveTextContent('12.5')

    await userEvent.click(within(rows[0]).getByTestId('cancelled-item-relist'))
    expect(onRelist).toHaveBeenCalledWith(hat, credits)
    expect(track).toHaveBeenCalledWith('Relist cancelled listing', { collectionId: collection.id, itemId: hat.id })
  })

  it('does not put an item on sale again where the item list would not', () => {
    render(
      <CancelledItemsNotice
        address={ADDRESS}
        collection={collection}
        items={[hat, scarf]}
        listings={[listing('t1', '3', null), listing('t2', '4', null)]}
        canRelist={candidate => candidate.id !== scarf.id}
        onRelist={vi.fn()}
      />,
      { wrapper }
    )
    const [hatRow, scarfRow] = screen.getAllByTestId('cancelled-item')
    expect(within(hatRow).getByTestId('cancelled-item-relist')).toBeEnabled()
    expect(within(scarfRow).getByTestId('cancelled-item-relist')).toBeDisabled()
  })

  it('renders nothing when none of the cancelled listings is one of its items', () => {
    render(
      <CancelledItemsNotice
        address={ADDRESS}
        collection={collection}
        items={[hat]}
        listings={[listing('t1', '9', null)]}
        canRelist={() => true}
        onRelist={vi.fn()}
      />,
      { wrapper }
    )
    expect(screen.queryByTestId('cancelled-items-notice')).not.toBeInTheDocument()
  })
})
