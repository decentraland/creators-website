import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TranslationProvider } from '~/intl'
import { type Collection } from '~/lib/collections'
import { type CollectionEvent, type ReviewParty } from '~/lib/events'
import { type Item } from '~/lib/items'
import { CollectionActivityModal } from './CollectionActivityModal'

const state = vi.hoisted(() => ({
  events: [] as CollectionEvent[],
  isLoading: false,
  isError: false,
  hasNextPage: false,
  isFetchNextPageError: false,
  isAvailable: true,
  fetchNextPage: vi.fn(),
  isCurator: false,
  post: vi.fn(),
  postError: false
}))
vi.mock('~/hooks/useCollectionEvents', () => ({
  useCollectionEvents: () => ({
    events: state.events,
    isLoading: state.isLoading,
    isError: state.isError || state.isFetchNextPageError,
    error: null,
    hasNextPage: state.hasNextPage,
    isFetchNextPageError: state.isFetchNextPageError,
    isAvailable: state.isAvailable,
    isFetchingNextPage: false,
    fetchNextPage: state.fetchNextPage,
    refetch: vi.fn()
  }),
  usePostComment: () => ({ mutate: state.post, isPending: false, isError: state.postError })
}))
vi.mock('~/hooks/useCommittee', () => ({ useCommittee: () => ({ isCurator: state.isCurator }) }))
vi.mock('~/hooks/useProfile', () => ({ useProfile: () => ({ data: { name: 'Curator Jane' } }) }))
vi.mock('~/hooks/useFeatureFlag', () => ({ useFeatureFlag: () => ({ enabled: false, isLoading: false }) }))
vi.mock('~/lib/analytics', () => ({ track: vi.fn() }))

const collection = { id: 'c1', name: 'Hats', isPublished: true } as Collection

let counter = 0
function event(
  type: string,
  actor: CollectionEvent['actor'],
  payload: CollectionEvent['payload'] = {}
): CollectionEvent {
  return {
    id: `e${++counter}`,
    collectionId: 'c1',
    type,
    actor,
    actorAddress: actor === 'creator' || actor === 'curator' ? '0xabc' : null,
    payload,
    createdAt: Date.now() - counter * 60_000
  }
}

const items = [
  {
    id: 'i1',
    name: 'Pirate Hat',
    type: 'wearable',
    data: { category: 'hat' },
    thumbnail: 'thumbnail.png',
    contents: {}
  },
  {
    id: 'i2',
    name: 'Eye Patch',
    type: 'wearable',
    data: { category: 'eyewear' },
    thumbnail: 'thumbnail.png',
    contents: {}
  }
] as unknown as Item[]

function renderModal(commentAs?: ReviewParty, onRequestReview?: () => void) {
  render(
    <TranslationProvider>
      <CollectionActivityModal
        collection={collection}
        address="0xme"
        items={items}
        commentAs={commentAs}
        onRequestReview={onRequestReview}
        onClose={vi.fn()}
      />
    </TranslationProvider>
  )
}

beforeEach(() => {
  state.events = []
  state.isLoading = false
  state.isError = false
  state.hasNextPage = false
  state.isFetchNextPageError = false
  state.isAvailable = true
  state.isCurator = false
  state.fetchNextPage.mockReset()
  state.post.mockReset()
  state.postError = false
})

describe('CollectionActivityModal', () => {
  it('renders one readable row per event with its details', () => {
    state.events = [
      event('review.rejected', 'curator', { rejectionReasons: ['clipping'], rejectionMessage: 'Fix the sleeves' }),
      event('review.appeal_requested', 'creator', { note: 'I fixed it' }),
      event('review.automated_rejected', 'validator', {
        verdict: 'rejected',
        items: [
          {
            itemId: 'i1',
            contentHash: 'h',
            passed: false,
            findings: [{ rule: 'M-01', severity: 'error', message: 'Too many', docs: 'javascript:alert(1)' }]
          },
          { itemId: 'i2', contentHash: 'h2', passed: null, findings: [] }
        ]
      }),
      event('review.assigned', 'curator', { assignee: '0xabc' }),
      event('review.automated_started', 'validator', { trigger: 'retry' }),
      event('collection.published', 'creator')
    ]
    renderModal()
    const lines = screen.getAllByTestId('activity-line').map(line => line.textContent)
    expect(lines).toEqual([
      'requested fixes',
      'requested a curator review',
      'Automated review found issues in 1 item',
      'assigned the review to Curator Jane',
      'Automated review started (requested by the creator)',
      'published the collection'
    ])
    expect(screen.getByTestId('activity-reasons')).toHaveTextContent('Clipping')
    expect(screen.getAllByTestId('activity-quote').map(quote => quote.textContent)).toEqual([
      'Fix the sleeves',
      'I fixed it'
    ])
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-issues-modal')).toBeInTheDocument()
    expect(screen.getByTestId('automated-issues-i1-card')).toHaveTextContent('Pirate Hat')
  })

  it('lists the items a run could not check next to its findings, without the validator error', () => {
    state.events = [
      event('review.automated_rejected', 'validator', {
        verdict: 'rejected',
        items: [
          {
            itemId: 'i1',
            contentHash: 'h',
            passed: false,
            findings: [{ rule: 'M-01', severity: 'error', message: 'Too many triangles' }]
          },
          { itemId: 'i2', contentHash: 'h2', passed: null, findings: [], error: 'render server timed out' }
        ]
      })
    ]
    // "Eye Patch" sorts before "Pirate Hat" by name; the item with findings still leads.
    renderModal('creator')
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-issues-i1-issues')).toHaveTextContent('Too many triangles')
    expect(screen.getByTestId('automated-issues-i2-issues')).toHaveTextContent(
      "The automated review couldn't check this item"
    )
    expect(screen.getByTestId('automated-issues-modal')).not.toHaveTextContent('render server timed out')
    const cards = screen.getAllByTestId(/^automated-issues-i\d-card$/).map(card => card.getAttribute('data-testid'))
    expect(cards).toEqual(['automated-issues-i1-card', 'automated-issues-i2-card'])
  })

  it('shows a curator what a failed run left unchecked, without calling it unsupported', () => {
    state.isCurator = true
    state.events = [
      event('review.automated_error', 'validator', {
        verdict: 'error',
        items: [{ itemId: 'i1', contentHash: 'h', passed: null, findings: [], error: 'render server timed out' }]
      })
    ]
    renderModal()
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-verdict-headline')).toHaveTextContent('Not checked (1)')
    expect(screen.getByTestId('automated-verdict-modal')).toHaveTextContent('render server timed out')
  })

  it('offers a creator no findings for a failed run that is sent again', () => {
    state.events = [
      event('review.automated_error', 'validator', {
        verdict: 'error',
        items: [
          {
            itemId: 'i1',
            contentHash: 'h',
            passed: false,
            findings: [{ rule: 'M-01', severity: 'error', message: 'Too many triangles' }]
          }
        ]
      })
    ]
    renderModal('creator')
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
  })

  it('offers no findings to a creator when none of them can be shown', () => {
    state.events = [
      event('review.automated_rejected', 'validator', {
        verdict: 'rejected',
        items: [
          {
            itemId: 'deleted-item',
            contentHash: 'h',
            passed: false,
            findings: [{ rule: 'M-01', severity: 'error', message: 'Too many triangles' }]
          }
        ]
      })
    ]
    renderModal('creator')
    expect(screen.getByTestId('activity-line')).toHaveTextContent('Automated review found issues in 1 item')
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
  })

  it('offers a curator only from the findings of the latest automated rejection, when the caller allows it', () => {
    const rejection = (validationId: string) =>
      event('review.automated_rejected', 'validator', {
        verdict: 'rejected',
        validationId,
        items: [
          {
            itemId: 'i1',
            contentHash: 'h',
            passed: false,
            findings: [{ rule: 'M-01', severity: 'error', message: 'Too many triangles' }]
          }
        ]
      })
    state.events = [rejection('new'), rejection('old')]
    const onRequestReview = vi.fn()
    renderModal('creator', onRequestReview)

    const [latest, older] = screen.getAllByTestId('activity-toggle-findings')
    fireEvent.click(older)
    expect(screen.queryByTestId('automated-issues-request-review')).toBeNull()
    fireEvent.click(screen.getByTestId('automated-issues-back'))

    fireEvent.click(latest)
    fireEvent.click(screen.getByTestId('automated-issues-request-review'))
    expect(onRequestReview).toHaveBeenCalled()
  })

  it('tells who approved, without the approval start', () => {
    state.events = [
      event('review.approved', 'validator', { approvalId: 'a1' }),
      event('review.approval_requested', 'system', { approvalId: 'a1', itemIds: ['i1'] })
    ]
    renderModal('creator')
    const rows = screen.getAllByTestId('activity-event')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Automated reviewapproved the collection')
  })

  it('tells why the automatic approval failed to curators only', () => {
    state.events = [
      event('review.human_required', 'system', { reason: 'approval_failed', detail: 'Rescue 0xabc reverted' })
    ]
    renderModal('creator')
    expect(screen.getByTestId('activity-line')).toHaveTextContent(/^A curator will review the collection$/)
    expect(screen.queryByTestId('activity-failure-detail')).toBeNull()
    cleanup()
    state.isCurator = true
    renderModal('curator')
    expect(screen.getByTestId('activity-line')).toHaveTextContent('The automatic approval failed')
    expect(screen.getByTestId('activity-failure-detail')).toHaveTextContent('Rescue 0xabc reverted')
  })

  it("tells curators only why the server didn't approve a pass", () => {
    state.events = [event('review.approval_declined', 'system', { validationId: 'v1', reason: 'Daily limit reached' })]
    renderModal('creator')
    expect(screen.queryByTestId('activity-line')).toBeNull()
    cleanup()
    state.isCurator = true
    renderModal('curator')
    expect(screen.getByTestId('activity-line')).toHaveTextContent('Not approved automatically, a curator approves it')
    expect(screen.getByTestId('activity-failure-detail')).toHaveTextContent('Daily limit reached')
  })

  it('says a curator decides after an informational run', () => {
    state.events = [
      event('review.automated_passed', 'validator', { informational: true, verdict: 'passed', items: [] }),
      event('review.automated_started', 'validator', { informational: true, trigger: 'edit' })
    ]
    renderModal('creator')
    expect(screen.getAllByTestId('activity-line').map(line => line.textContent)).toEqual([
      'Automated review passed, a curator decides',
      'Automated review started (after an item was edited), a curator decides'
    ])
  })

  it('names an event type it does not know instead of an i18n key', () => {
    state.events = [event('review.something_new', 'system')]
    renderModal()
    expect(screen.getByTestId('activity-line')).toHaveTextContent('review.something_new')
  })

  it('keeps the loaded rows when a later page fails', () => {
    state.events = [event('collection.published', 'creator')]
    state.hasNextPage = true
    state.isFetchNextPageError = true
    renderModal()
    expect(screen.getByTestId('activity-timeline')).toBeInTheDocument()
    expect(screen.getByTestId('activity-load-more-error')).toBeInTheDocument()
    expect(screen.queryByTestId('activity-error')).toBeNull()
  })

  it('softens validator errors for creators', () => {
    state.events = [
      event('review.automated_error', 'validator', { validationId: 'val-9', verdict: 'error', items: [] })
    ]
    renderModal()
    expect(screen.getByTestId('activity-line')).toHaveTextContent('Automated review restarted')
  })

  it("keeps the validator's own failure text to curators, in the verdict modal", () => {
    state.events = [
      event('review.automated_rejected', 'validator', {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'h', passed: null, findings: [], error: 'render server timed out' }]
      })
    ]
    renderModal()
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
    cleanup()

    state.isCurator = true
    renderModal()
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-verdict-modal')).toHaveTextContent('render server timed out')
  })

  it('explains items the validator could not check, with their findings', () => {
    state.isCurator = true
    state.events = [
      event('review.human_required', 'system', {
        reason: 'unsupported_items',
        validationId: 'val-3',
        verdict: 'error',
        items: [
          {
            itemId: 'i1',
            contentHash: 'h',
            passed: null,
            findings: [{ rule: 'S-01', severity: 'warning', message: 'PNG facial features need a curator' }]
          }
        ]
      }),
      event('review.human_required', 'system', { reason: 'third_party' })
    ]
    renderModal()
    const lines = screen.getAllByTestId('activity-line').map(line => line.textContent)
    expect(lines[0]).toBe("Some items can't go through the automated review, a curator will review them")
    expect(lines[1]).toBe('Sent to the curation committee (third-party collection)')
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-verdict-modal')).toHaveTextContent('PNG facial features need a curator')
  })

  it('says when the automated review could not run, and shows curators the items it cannot judge', () => {
    state.events = [
      event('review.automated_error', 'system', { reason: 'sweep_exhausted', validationId: 'val-4' }),
      event('review.human_required', 'system', {
        reason: 'unsupported_items',
        verdict: 'error',
        rulesVersion: '0.4.0',
        items: [{ itemId: 'i1', contentHash: 'h', passed: null, unsupported: true, findings: [] }]
      })
    ]
    renderModal()
    const lines = screen.getAllByTestId('activity-line').map(line => line.textContent)
    expect(lines[0]).toBe("The automated review couldn't run on this collection, a curator will review it")
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
    cleanup()

    state.isCurator = true
    renderModal()
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    const row = screen.getByTestId('automated-verdict-items-i1')
    expect(row).toHaveAttribute('data-outcome', 'unchecked')
    // Nothing to show under it, so it isn't expandable.
    expect(row.tagName).not.toBe('DETAILS')
  })

  it('shows a creator why a curator reviews what the run passed, and a curator the whole verdict', () => {
    state.events = [
      event('review.automated_passed', 'validator', {
        verdict: 'passed',
        items: [
          { itemId: 'i1', contentHash: 'h', passed: true, findings: [], curatorReasons: [{ code: 'smart-wearable' }] },
          { itemId: 'i2', contentHash: 'h2', passed: true, findings: [] }
        ]
      })
    ]
    renderModal('creator', vi.fn())
    expect(screen.getByTestId('activity-toggle-findings')).toHaveTextContent('View reasons')
    fireEvent.click(screen.getByTestId('activity-toggle-findings'))
    expect(screen.getByTestId('automated-issues-content')).toHaveAttribute('data-variant', 'reasons')
    expect(screen.getByTestId('automated-issues-i1-issues')).toHaveTextContent('the code of smart wearables')
    expect(screen.queryByTestId('automated-issues-i2-card')).toBeNull()
    expect(screen.queryByTestId('automated-issues-request-review')).toBeNull()
    cleanup()

    // Once a curator decided, they are no longer why it waits.
    const passed = state.events
    state.events = [event('review.approved', 'curator'), ...passed]
    renderModal('creator')
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
    cleanup()
    state.events = passed

    // The committee reads its own reasons in the verdict modal, and this run left it none.
    state.isCurator = true
    renderModal()
    expect(screen.queryByTestId('activity-toggle-findings')).toBeNull()
  })

  it('says a curator reviews a pass, unless the server went on to approve it by itself', () => {
    const passed = event('review.automated_passed', 'validator', { verdict: 'passed', items: [] })
    const lines = () => screen.getAllByTestId('activity-line').map(line => line.textContent)
    const leftToCurator = 'Automated review passed, a curator will review the collection'

    state.events = [event('review.comment', 'creator', { message: 'Any news?' }), passed]
    renderModal('creator')
    expect(lines()).toEqual(['commented', leftToCurator])
    cleanup()

    // The history keeps telling it once the curator decided.
    state.events = [event('review.approved', 'curator'), passed]
    renderModal('creator')
    expect(lines()).toEqual(['approved the collection', leftToCurator])
    cleanup()

    state.events = [event('review.approval_requested', 'system'), passed]
    renderModal('creator')
    expect(lines()).toEqual(['Automated review passed'])
  })

  it('keeps run metadata out of the timeline, even for curators', () => {
    state.isCurator = true
    state.events = [
      event('review.automated_passed', 'validator', {
        verdict: 'passed',
        validationId: 'val-7',
        rulesVersion: '0.8.0',
        items: []
      })
    ]
    renderModal()
    const row = screen.getByTestId('activity-event')
    expect(row).not.toHaveTextContent('val-7')
    expect(row).not.toHaveTextContent('0.8.0')
  })

  it("marks every decision, automated or a curator's, with its outcome icon", () => {
    state.events = [
      event('review.approved', 'curator'),
      event('review.rejected', 'curator', { rejectionReasons: ['clipping'] }),
      event('review.automated_rejected', 'validator', { verdict: 'rejected', items: [] }),
      event('review.automated_passed', 'validator', { verdict: 'passed', items: [] }),
      event('collection.published', 'creator')
    ]
    renderModal()
    const rows = screen.getAllByTestId('activity-event')
    expect(rows.map(row => row.querySelector('[data-status]')?.getAttribute('data-status') ?? null)).toEqual([
      'passed',
      'rejected',
      'rejected',
      'passed',
      null
    ])
  })

  it('names every final automated failure the same way', () => {
    state.events = [
      event('review.automated_error', 'system', { reason: 'too_large' }),
      event('review.human_required', 'system', { reason: 'validator_error' })
    ]
    renderModal()
    const lines = screen.getAllByTestId('activity-line').map(line => line.textContent)
    expect(new Set(lines)).toEqual(
      new Set(["The automated review couldn't run on this collection, a curator will review it"])
    )
  })

  it('tells curators about validator failures', () => {
    state.isCurator = true
    state.events = [event('review.automated_error', 'validator', { verdict: 'error', items: [] })]
    renderModal()
    expect(screen.getByTestId('activity-line')).toHaveTextContent('failed and will be retried')
  })

  it('loads the next page on demand and shows the empty and error states', () => {
    state.events = [event('collection.published', 'creator')]
    state.hasNextPage = true
    const { unmount } = render(
      <TranslationProvider>
        <CollectionActivityModal collection={collection} address="0xme" onClose={vi.fn()} />
      </TranslationProvider>
    )
    fireEvent.click(screen.getByTestId('activity-load-more'))
    expect(state.fetchNextPage).toHaveBeenCalled()
    unmount()

    state.events = []
    state.hasNextPage = false
    renderModal()
    expect(screen.getByTestId('activity-empty')).toBeInTheDocument()
  })

  it('tells a server without the timeline apart from an empty one', () => {
    state.isAvailable = false
    renderModal()
    expect(screen.getByTestId('activity-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('activity-empty')).toBeNull()
  })

  it('shows a comment with its author and text', () => {
    state.events = [event('review.comment', 'curator', { message: 'Is the tail meant to be a tiara?' })]
    renderModal()
    expect(screen.getByTestId('activity-line')).toHaveTextContent('commented')
    expect(screen.getByTestId('activity-actor')).toBeInTheDocument()
    expect(screen.getByTestId('activity-quote')).toHaveTextContent('Is the tail meant to be a tiara?')
  })

  it('sends what a creator writes, trimmed, and clears the box once it is stored', () => {
    state.post.mockImplementation((_vars: unknown, options: { onSuccess: () => void }) => options.onSuccess())
    renderModal('creator')
    const input = screen.getByTestId('activity-comment-input')
    fireEvent.change(input, { target: { value: '  Only added a tag  ' } })
    fireEvent.click(screen.getByTestId('activity-comment-send'))
    expect(state.post.mock.calls[0][0]).toMatchObject({ collection, message: 'Only added a tag', role: 'creator' })
    expect(input).toHaveValue('')
  })

  it('lets a committee member write as the creator of their own collection', () => {
    state.isCurator = true
    renderModal('creator')
    expect(screen.getByTestId('activity-composer')).toHaveTextContent('Write to the curators')
    fireEvent.change(screen.getByTestId('activity-comment-input'), { target: { value: 'Fixed the hat' } })
    fireEvent.click(screen.getByTestId('activity-comment-send'))
    expect(state.post.mock.calls[0][0]).toMatchObject({ role: 'creator' })
  })

  it('writes as a curator from the review and never sends an empty message', () => {
    state.isCurator = true
    renderModal('curator')
    expect(screen.getByTestId('activity-comment-send')).toBeDisabled()
    fireEvent.change(screen.getByTestId('activity-comment-input'), { target: { value: 'Please reweight the legs' } })
    fireEvent.click(screen.getByTestId('activity-comment-send'))
    expect(state.post.mock.calls[0][0]).toMatchObject({ role: 'curator' })
  })

  it('shows the length of a message only once it is close to the limit', () => {
    renderModal('creator')
    const input = screen.getByTestId('activity-comment-input')
    fireEvent.change(input, { target: { value: 'Short' } })
    expect(screen.queryByTestId('activity-comment-count')).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'a'.repeat(1600) } })
    expect(screen.getByTestId('activity-comment-count')).toHaveTextContent('1600/2000')
  })

  it('keeps the text and says so when the message could not be sent', () => {
    state.postError = true
    renderModal('creator')
    fireEvent.change(screen.getByTestId('activity-comment-input'), { target: { value: 'Hello' } })
    fireEvent.click(screen.getByTestId('activity-comment-send'))
    expect(screen.getByTestId('activity-comment-error')).toBeInTheDocument()
    expect(screen.getByTestId('activity-comment-input')).toHaveValue('Hello')
  })

  it('offers no box to readers, nor where the collection has no timeline', () => {
    renderModal()
    expect(screen.queryByTestId('activity-composer')).not.toBeInTheDocument()
    cleanup()
    state.isAvailable = false
    renderModal('creator')
    expect(screen.queryByTestId('activity-composer')).not.toBeInTheDocument()
  })
})
