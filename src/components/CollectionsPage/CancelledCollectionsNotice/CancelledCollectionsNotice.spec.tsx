import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { render, screen } from '@testing-library/react'
import { TranslationProvider } from '~/intl'
import { type Collection } from '~/lib/collections'
import { CancelledCollectionsNotice } from './CancelledCollectionsNotice'

vi.mock('~/lib/analytics', () => ({ track: vi.fn() }))

const ADDRESS = '0x00000000000000000000000000000000000000aa'
const HATS = '0x00000000000000000000000000000000000000c1'
const SCARVES = '0x00000000000000000000000000000000000000c2'
const GONE = '0x00000000000000000000000000000000000000c3'

let found: Collection[] = []
vi.mock('~/hooks/useCancelledListings', () => ({ useCollectionsByContract: () => found }))

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <TranslationProvider>{children}</TranslationProvider>
  </MemoryRouter>
)
const collection = (id: string, name: string, contractAddress: string) =>
  ({ id, name, owner: ADDRESS, contractAddress: contractAddress.toUpperCase().replace('0X', '0x') }) as Collection
const listing = (id: string, contractAddress: string) => ({ id, contractAddress, itemId: '0', price: null })

beforeEach(() => localStorage.clear())

describe('CancelledCollectionsNotice', () => {
  it('links each collection the wallet can open, with its count, and counts only those', () => {
    found = [collection('c2', 'Scarves', SCARVES), collection('c1', 'Hats', HATS)]
    render(
      <CancelledCollectionsNotice
        address={ADDRESS}
        listings={[listing('t1', HATS), listing('t2', SCARVES), listing('t3', SCARVES), listing('t4', GONE)]}
      />,
      { wrapper }
    )

    const links = screen.getAllByTestId('cancelled-collection-link')
    expect(links.map(link => link.getAttribute('href'))).toEqual(['/collections/c2', '/collections/c1'])
    expect(links[0]).toHaveTextContent(/Scarves.*2 listings/)
    expect(links[1]).toHaveTextContent(/Hats.*1 listing/)
    expect(screen.getByTestId('cancelled-collections-notice')).toHaveTextContent(/3 of your item listings/)
  })

  it('renders nothing while no collection is known for them', () => {
    found = []
    render(<CancelledCollectionsNotice address={ADDRESS} listings={[listing('t1', GONE)]} />, { wrapper })
    expect(screen.queryByTestId('cancelled-collections-notice')).not.toBeInTheDocument()
  })
})
