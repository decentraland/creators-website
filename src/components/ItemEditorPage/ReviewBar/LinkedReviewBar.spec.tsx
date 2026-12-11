import { describe, it, expect, vi, beforeEach } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { TranslationProvider } from '~/intl'
import { type ReviewedContent } from '~/lib/approveLinkedCollection'
import { type Session } from '~/lib/auth'
import { type Collection } from '~/lib/collections'
import { type Item } from '~/lib/items'
import { type ThirdParty } from '~/lib/thirdParty'
import { LinkedReviewBar } from './LinkedReviewBar'

const rejectMutate = vi.fn()
const approvalProps = vi.fn()

const hat = (id: string) => ({ id, name: `Hat ${id}`, currentContentHash: `hash-${id}` }) as Item
const pending = ['1', '2', '3'].map(hat)
let served = pending
type Curation = { status: string; assignee: string | null; createdAt: number; updatedAt: number }
const assigned: Curation = { status: 'pending', assignee: '0xcurator', createdAt: 1, updatedAt: 1 }
let curation: Curation | null = assigned
let curationError = false
let curationLoading = false

vi.mock('~/hooks/useCuration', () => ({
  useCollectionCuration: () => ({ data: curation, isLoading: curationLoading, isError: curationError })
}))
vi.mock('~/components/ProfileBadge', () => ({ ProfileBadge: () => null }))
vi.mock('~/components/AssignCuratorModal', () => ({
  AssignCuratorModal: ({ mode, onAssigned }: { mode: string; onAssigned?: () => void }) => (
    <div data-testid="assign-modal" data-mode={mode}>
      {onAssigned && <button type="button" data-testid="assign-continue" onClick={onAssigned} />}
    </div>
  )
}))
vi.mock('~/hooks/useLinkedCollection', () => ({
  useItemCurations: () => ({ data: new Map(), isLoading: false })
}))
vi.mock('~/hooks/useLinkedReview', async importOriginal => ({
  ...(await importOriginal<typeof import('~/hooks/useLinkedReview')>()),
  usePendingLinkedItems: () => ({ data: served, isLoading: false }),
  useRejectLinkedItems: () => ({ mutate: rejectMutate, isPending: false, isError: false, reset: vi.fn() })
}))
vi.mock('./LinkedApprovalFlowModal', () => ({
  LinkedApprovalFlowModal: (props: { review: ReviewedContent }) => {
    approvalProps(props)
    return <div data-testid="approval-flow-stub" />
  }
}))

const collection = { id: 'c1', name: 'Brand Hats', urn: 'urn:x', createdAt: 0 } as unknown as Collection
const thirdParty = { id: 'urn:tp', name: 'Brand', published: true, isApproved: true } as unknown as ThirdParty
const wrapper = ({ children }: { children: ReactNode }) => (
  <TranslationProvider>
    <MemoryRouter>{children}</MemoryRouter>
  </TranslationProvider>
)

function renderBar(selectedId: string | null, onReviewedChange?: (ids: ReadonlySet<string>) => void) {
  return (
    <LinkedReviewBar
      session={{ address: '0xcurator' } as unknown as Session}
      collection={collection}
      thirdParty={thirdParty}
      selectedId={selectedId}
      onSelectItem={vi.fn()}
      onReviewedChange={onReviewedChange}
    />
  )
}

describe('LinkedReviewBar', () => {
  beforeEach(() => {
    rejectMutate.mockReset()
    approvalProps.mockReset()
    served = pending
    curation = assigned
    curationError = false
    curationLoading = false
  })

  it('holds the decisions back until the review request has loaded', () => {
    curation = null
    curationLoading = true
    render(renderBar(null), { wrapper })
    expect(screen.queryByTestId('review-action-approve')).not.toBeInTheDocument()
    expect(screen.queryByTestId('review-action-reject')).not.toBeInTheDocument()
  })

  it('blocks Approve until enough pending items were opened, then approves what was reviewed', async () => {
    const { rerender } = render(renderBar(null), { wrapper })
    expect(screen.getByTestId('review-linked-progress')).toHaveTextContent('Reviewed 0/3 items')
    await userEvent.click(screen.getByTestId('review-action-approve'))
    expect(screen.queryByTestId('approval-flow-stub')).not.toBeInTheDocument()

    for (const id of ['1', '2', '3']) rerender(renderBar(id))
    expect(screen.getByTestId('review-linked-progress')).toHaveTextContent('Reviewed 3/3 items')

    await userEvent.click(screen.getByTestId('review-action-approve'))
    expect(screen.getByTestId('approval-flow-stub')).toBeInTheDocument()
    const { review } = approvalProps.mock.calls[0][0] as { review: ReviewedContent }
    expect([...review.pendingIds]).toEqual(['1', '2', '3'])
    expect(review.reviewedHashes.get('2')).toBe('hash-2')
  })

  it('rejects the pending items', async () => {
    render(renderBar(null), { wrapper })
    await userEvent.click(screen.getByTestId('review-action-reject'))
    await userEvent.click(screen.getByTestId('review-reject-confirm'))
    expect(rejectMutate).toHaveBeenCalledWith({ items: pending }, expect.anything())
  })

  it('rejects only the items pending when the dialog opened, not ones submitted after', async () => {
    const { rerender } = render(renderBar(null), { wrapper })
    await userEvent.click(screen.getByTestId('review-action-reject'))
    served = [...pending, hat('4')]
    rerender(renderBar(null))
    await userEvent.click(screen.getByTestId('review-reject-confirm'))
    expect(rejectMutate).toHaveBeenCalledWith({ items: pending }, expect.anything())
  })

  it('asks a curator who is not the assignee to assign themselves before rejecting', async () => {
    curation = { status: 'pending', assignee: '0xother', createdAt: 1, updatedAt: 1 }
    render(renderBar(null), { wrapper })
    await userEvent.click(screen.getByTestId('review-action-reject'))
    expect(screen.getByTestId('assign-modal')).toHaveAttribute('data-mode', 'self')
    expect(screen.queryByTestId('review-reject-confirm')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('assign-continue'))
    await userEvent.click(screen.getByTestId('review-reject-confirm'))
    expect(rejectMutate).toHaveBeenCalledWith({ items: pending }, expect.anything())
  })

  it('asks an unassigned collection’s curator to assign themselves before approving', async () => {
    curation = { status: 'pending', assignee: null, createdAt: 1, updatedAt: 1 }
    const { rerender } = render(renderBar(null), { wrapper })
    for (const id of ['1', '2', '3']) rerender(renderBar(id))
    await userEvent.click(screen.getByTestId('review-action-approve'))
    expect(screen.queryByTestId('approval-flow-stub')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('assign-continue'))
    expect(screen.getByTestId('approval-flow-stub')).toBeInTheDocument()
  })

  it('asks to assign before deciding on a collection with no request yet', async () => {
    curation = null
    render(renderBar(null), { wrapper })
    await userEvent.click(screen.getByTestId('review-action-reject'))
    expect(screen.getByTestId('assign-modal')).toHaveAttribute('data-mode', 'self')
  })

  it('offers no decision while the request could not be read', () => {
    curation = null
    curationError = true
    render(renderBar(null), { wrapper })
    expect(screen.queryByTestId('review-action-approve')).not.toBeInTheDocument()
    expect(screen.queryByTestId('review-action-reject')).not.toBeInTheDocument()
  })

  it('goes straight to the decision for the assigned curator', async () => {
    render(renderBar(null), { wrapper })
    await userEvent.click(screen.getByTestId('review-action-reject'))
    expect(screen.queryByTestId('assign-modal')).not.toBeInTheDocument()
    expect(screen.getByTestId('review-reject-confirm')).toBeInTheDocument()
  })

  it('offers no third-party switch while items wait for review', () => {
    render(renderBar(null), { wrapper })
    expect(screen.queryByTestId('review-action-disable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('review-action-enable')).not.toBeInTheDocument()
  })

  it('with nothing to review, offers Disable, or Enable only to a third party approved before', () => {
    served = []
    const { rerender } = render(renderBar(null), { wrapper })
    expect(screen.getByTestId('review-action-disable')).toBeInTheDocument()

    thirdParty.isApproved = false
    thirdParty.root = '0xroot'
    rerender(renderBar(null))
    expect(screen.getByTestId('review-action-enable')).toBeInTheDocument()

    thirdParty.root = ''
    rerender(renderBar(null))
    expect(screen.queryByTestId('review-action-enable')).not.toBeInTheDocument()
    thirdParty.isApproved = true
  })

  it('tells the sidebar which pending items the curator has opened', () => {
    const onReviewedChange = vi.fn()
    const { rerender } = render(renderBar('1', onReviewedChange), { wrapper })
    rerender(renderBar('3', onReviewedChange))
    expect([...(onReviewedChange.mock.lastCall![0] as ReadonlySet<string>)].sort()).toEqual(['1', '3'])
  })
})
