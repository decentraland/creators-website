import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markReviewModalSeen } from '~/lib/reviewModalMemory'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TranslationProvider } from '~/intl'
import { BuilderServerError, ValidationLimitError } from '~/lib/builder'
import { type Collection } from '~/lib/collections'
import { ReviewStage, type CollectionCuration } from '~/lib/curation'
import { type CollectionEvent } from '~/lib/events'
import { type Item } from '~/lib/items'
import { ReviewFlow, type ReviewFlowRequest } from './ReviewFlow'

const mocks = vi.hoisted(() => ({
  automaticApproval: false,
  validate: vi.fn(),
  appeal: vi.fn(),
  appealReset: vi.fn(),
  toast: vi.fn(),
  track: vi.fn(),
  appealError: null as Error | null
}))
vi.mock('~/hooks/useCollectionEvents', () => ({
  useRequestValidation: () => ({ mutate: mocks.validate, isPending: false }),
  useAppealCuration: () => ({
    mutate: mocks.appeal,
    reset: mocks.appealReset,
    isPending: false,
    isError: mocks.appealError !== null,
    error: mocks.appealError
  })
}))
vi.mock('~/components/CollectionActivityModal', () => ({
  CollectionActivityModal: ({ commentAs, onClose }: { commentAs?: string; onClose: () => void }) => (
    <div data-testid="activity-modal-stub" data-comment-as={commentAs}>
      <button type="button" data-testid="activity-modal-stub-close" onClick={onClose} />
    </div>
  )
}))
vi.mock('~/lib/notifications', () => ({
  useNotifications: (selector: (state: { showToast: typeof mocks.toast }) => unknown) =>
    selector({ showToast: mocks.toast })
}))
vi.mock('~/hooks/useFeatureFlag', () => ({
  useFeatureFlag: (flag: string) => ({
    enabled: flag === 'automatic-approval' && mocks.automaticApproval,
    isLoading: false
  })
}))
vi.mock('~/lib/analytics', () => ({ track: mocks.track, errorCode: () => 'error' }))

const collection = { id: 'c1', name: 'Hats', isPublished: true, isApproved: false } as Collection
const items = [
  {
    id: 'i1',
    name: 'Pirate Hat',
    type: 'wearable',
    data: { category: 'hat' },
    thumbnail: 'thumbnail.png',
    contents: {}
  },
  { id: 'i2', name: 'Clean Cap', type: 'wearable', data: { category: 'hat' }, thumbnail: 'thumbnail.png', contents: {} }
] as unknown as Item[]
const pending: CollectionCuration = {
  id: 'r1',
  collectionId: 'c1',
  status: 'pending',
  assignee: null,
  reviewedBy: null,
  rejectionReasons: null,
  rejectionMessage: null,
  createdAt: 1,
  updatedAt: 1
}
const rejectedByValidator = { ...pending, status: 'rejected' as const, reviewedBy: 'validator' }
const rejectedByCurator = { ...pending, status: 'rejected' as const, reviewedBy: '0xcurator' }

let counter = 0
function event(type: string, payload: CollectionEvent['payload'] = {}, ageMs = 0): CollectionEvent {
  return {
    id: `e${++counter}`,
    collectionId: 'c1',
    type,
    actor: 'validator',
    actorAddress: null,
    payload,
    createdAt: Date.now() - ageMs
  }
}

const verdict = () =>
  event('review.automated_rejected', {
    verdict: 'rejected',
    items: [
      {
        itemId: 'i1',
        contentHash: 'h',
        passed: false,
        findings: [{ rule: 'M-01', check: 'Triangle count', severity: 'error', message: 'Too many triangles' }]
      },
      { itemId: 'i2', contentHash: 'h', passed: true, findings: [] }
    ]
  })

type Options = {
  reviewsUsedToday?: number
  canManage?: boolean
  request?: ReviewFlowRequest | null
  onRequestHandled?: () => void
  items?: Item[]
}

/** The failed item was saved again after the verdict: its findings are gone and there is something new to judge. */
const editedItems = () => items.map(item => (item.id === 'i1' ? { ...item, currentContentHash: 'edited' } : item))

function renderFlow(curation: CollectionCuration | null, events: CollectionEvent[] | null, options: Options = {}) {
  return render(
    <TranslationProvider>
      <ReviewFlow
        collection={collection}
        address="0xme"
        curation={curation}
        events={events}
        reviewsUsedToday={options.reviewsUsedToday ?? 0}
        items={options.items ?? items}
        canManage={options.canManage ?? true}
        request={options.request ?? null}
        onRequestHandled={options.onRequestHandled ?? (() => undefined)}
      />
    </TranslationProvider>
  )
}

const handled = () => undefined

/** The page's "Request review again", confirmed, on a rejection whose failed item was saved since. */
function reviewAgain(events: CollectionEvent[], onRequestHandled = handled, reviewsUsedToday = 0) {
  const view = renderFlow(rejectedByValidator, events, {
    items: editedItems(),
    request: 'validate',
    onRequestHandled,
    reviewsUsedToday
  })
  const confirm = screen.queryByTestId('validate-again-confirm')
  if (confirm) fireEvent.click(confirm)
  return view
}

describe('ReviewFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.appealError = null
  })

  it('tells the creator the automated review is running, with nothing to do', () => {
    renderFlow(pending, [event('review.automated_started', { trigger: 'publish' })])
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'automated_reviewing')
    expect(screen.queryByTestId('request-curator-review')).toBeNull()
  })

  it('keeps the review running through a failed send the server re-sends', () => {
    renderFlow(pending, [
      event('review.automated_error', { reason: 'publish_failed' }),
      event('review.automated_started')
    ])
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'automated_reviewing')
  })

  it("opens the validator's findings once per verdict, then leaves them to the activity", () => {
    const sameVerdict = verdict()
    const { unmount } = renderFlow(rejectedByValidator, [sameVerdict])
    expect(screen.getByTestId('automated-issues-title')).toHaveTextContent('Some items need your attention')
    expect(screen.getByTestId('automated-issues-i1-issues')).toHaveTextContent('Too many triangles')
    expect(screen.queryByTestId('automated-issues-i2-card')).toBeNull()
    expect(mocks.track).toHaveBeenCalledWith('Review Modal Opened', {
      collectionId: 'c1',
      stage: 'rejected_by_validator',
      modal: 'issues'
    })

    fireEvent.click(screen.getByTestId('automated-issues-back'))
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    unmount()

    renderFlow(rejectedByValidator, [sameVerdict])
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
  })

  it('keeps the notice of an automated rejection after its findings are read, until an item is saved', () => {
    markReviewModalSeen('c1', 'verdict:unread')
    const unread = { ...verdict(), id: 'unread' }
    const { unmount } = renderFlow(rejectedByValidator, [unread])
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    expect(screen.queryByTestId('request-curator-review')).toBeNull()
    fireEvent.click(screen.getByTestId('review-see-issues'))
    fireEvent.click(screen.getByTestId('automated-issues-back'))
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', ReviewStage.REJECTED_BY_VALIDATOR)
    unmount()

    renderFlow(rejectedByValidator, [unread], { items: editedItems() })
    expect(screen.queryByTestId('review-notice')).toBeNull()
  })

  it('keeps showing the findings once their item was saved, while the creator fixes it', () => {
    renderFlow(rejectedByValidator, [verdict()], { items: editedItems(), request: 'issues' })
    expect(screen.getByTestId('automated-issues-i1-card')).toBeInTheDocument()
  })

  it('asks to confirm another automated review, saying a curator reviews it after', () => {
    renderFlow(rejectedByValidator, [verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], {
      items: editedItems(),
      request: 'validate'
    })
    expect(screen.getByTestId('validate-again-modal')).toHaveTextContent(
      'An automated review checks your collection again first, then the curation committee reviews it.'
    )
    expect(mocks.validate).not.toHaveBeenCalled()
  })

  describe('with automatic approvals on', () => {
    beforeEach(() => {
      mocks.automaticApproval = true
    })

    afterEach(() => {
      mocks.automaticApproval = false
    })

    it('says that a passing review approves the collection, with no curator', () => {
      renderFlow(rejectedByValidator, [verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], {
        items: editedItems(),
        request: 'validate'
      })
      expect(screen.getByTestId('validate-again-modal')).toHaveTextContent(
        'An automated review checks your collection again and approves it if it passes.'
      )
    })

    it('tells the issues as blocking the approval', () => {
      renderFlow(rejectedByValidator, [verdict()], { items: editedItems(), request: 'issues' })
      expect(screen.getByTestId('automated-issues-content')).toHaveTextContent('before your collection can be approved')
    })
  })

  it('starts another automated review when the page asks for one', () => {
    const onRequestHandled = vi.fn()
    reviewAgain([verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], onRequestHandled)
    expect(mocks.validate).toHaveBeenCalledWith(expect.objectContaining({ collection }), expect.anything())
    expect(onRequestHandled).toHaveBeenCalled()
  })

  it('opens the daily limit modal when the server refuses the review, and sends the creator to a curator from it', () => {
    mocks.validate.mockImplementationOnce((_vars: unknown, { onError }: { onError: (error: Error) => void }) =>
      onError(new ValidationLimitError(new BuilderServerError('Limit', 429, { retryAt: '2026-09-30T00:00:00Z' })))
    )
    reviewAgain([verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], handled, 5)
    expect(screen.getByTestId('daily-limit-attempts')).toHaveTextContent('5 of 5 used today')

    mocks.appeal.mockImplementationOnce((_, { onSuccess }) => onSuccess())
    fireEvent.click(screen.getByTestId('daily-limit-request'))
    expect(screen.queryByTestId('request-review-modal')).toBeNull()
    expect(mocks.appeal).toHaveBeenCalledWith({ collection }, expect.anything())
    expect(screen.getByTestId('sent-for-review-modal-title')).toBeInTheDocument()
  })

  it('says a review is running instead of opening the limit modal while one is in progress', () => {
    reviewAgain([event('review.automated_started', { trigger: 'retry' }), verdict()])
    expect(mocks.validate).not.toHaveBeenCalled()
    expect(screen.queryByTestId('daily-limit-modal')).toBeNull()
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), { type: 'warn' })
  })

  it('counts the day as used up when the server refuses for the limit, whatever the cached count says', () => {
    mocks.validate.mockImplementationOnce((_vars: unknown, { onError }: { onError: (error: Error) => void }) =>
      onError(new ValidationLimitError(new BuilderServerError('Limit', 429, { retryAt: '2026-09-30T00:00:00Z' })))
    )
    reviewAgain([verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], handled, 3)
    expect(screen.getByTestId('daily-limit-attempts')).toHaveTextContent('5 of 5 used today')
  })

  it('only asks the creator to wait when submitted changes hit the limit outside a rejection', () => {
    renderFlow(pending, [event('review.automated_passed', { verdict: 'passed', items: [] })], { request: 'limit' })
    expect(screen.getByTestId('daily-limit-modal')).toBeInTheDocument()
    expect(screen.queryByTestId('daily-limit-request')).toBeNull()
  })

  it('explains a 429 and each 409 answered by the server', () => {
    mocks.validate.mockImplementationOnce((_, { onError }) =>
      onError(new ValidationLimitError(new BuilderServerError('Limit', 429, { retryAt: '2026-09-30T00:00:00Z' })))
    )
    reviewAgain([verdict()]).unmount()
    expect(mocks.validate).toHaveBeenCalledTimes(1)

    mocks.validate.mockImplementationOnce((_, { onError }) =>
      onError(new BuilderServerError('A validation is already in progress for this collection', 409))
    )
    reviewAgain([verdict()]).unmount()
    expect(mocks.toast).toHaveBeenCalledWith('A review is already running. Try again when it finishes.', {
      type: 'warn'
    })

    mocks.validate.mockImplementationOnce((_, { onError }) =>
      onError(
        new BuilderServerError('Nothing changed since the last validation: edit an item or appeal the decision', 409)
      )
    )
    reviewAgain([verdict()])
    expect(mocks.toast).toHaveBeenLastCalledWith(
      "There's nothing new for the automated review. Edit an item and publish your changes, or request a curator review.",
      { type: 'warn' }
    )
  })

  it('asks the curators again when the page requests it after their fixes, then says the collection was sent', () => {
    renderFlow(rejectedByCurator, [event('review.rejected', { rejectionReasons: ['clipping'] })], {
      request: 'appeal',
      onRequestHandled: handled
    })
    expect(screen.getByTestId('request-review-modal-title')).toHaveTextContent('Request review again')
    mocks.appeal.mockImplementationOnce((_, { onSuccess }) => onSuccess())
    fireEvent.click(screen.getByTestId('request-review-confirm'))
    expect(mocks.appeal).toHaveBeenCalledWith({ collection }, expect.anything())
    expect(screen.getByTestId('sent-for-review-modal-title')).toHaveTextContent('Collection sent for review!')
  })

  it('tells an appeal already open from one the server refuses for another reason', () => {
    mocks.appealError = new BuilderServerError('There is already an open appeal for this collection', 409)
    const { unmount } = renderFlow(rejectedByCurator, [event('review.rejected')], {
      request: 'appeal',
      onRequestHandled: handled
    })
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.stringContaining('already requested'), { type: 'error' })
    unmount()

    mocks.appealError = new BuilderServerError('Only rejected collections can be appealed', 409)
    renderFlow(rejectedByCurator, [event('review.rejected')], { request: 'appeal', onRequestHandled: handled })
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.not.stringContaining('already requested'), { type: 'error' })
  })

  it('warns instead of asking twice while an appeal is open', () => {
    renderFlow(rejectedByValidator, [event('review.appeal_requested'), verdict()])
    fireEvent.click(screen.getByTestId('automated-issues-request-review'))
    expect(screen.queryByTestId('request-review-modal')).toBeNull()
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('already requested'), { type: 'warn' })
  })

  it('announces a hand-off to a curator once', () => {
    const handoff = event('review.human_required', { reason: 'unsupported_items' })
    const { unmount } = renderFlow(pending, [handoff])
    expect(screen.getByTestId('additional-review-modal-title')).toHaveTextContent('additional review')
    unmount()
    renderFlow(pending, [handoff])
    expect(screen.queryByTestId('additional-review-modal-title')).toBeNull()
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'needs_curator')
  })

  it('shows the reviewing and the limit modals the page asks for, once', async () => {
    const onRequestHandled = vi.fn()
    const events = [event('review.automated_started', { trigger: 'publish' })]
    const { rerender } = renderFlow(pending, events, { request: 'reviewing', onRequestHandled, reviewsUsedToday: 1 })
    expect(screen.getByTestId('reviewing-attempts')).toHaveTextContent('1 of 5 used today')
    await waitFor(() => expect(onRequestHandled).toHaveBeenCalled())

    rerender(
      <TranslationProvider>
        <ReviewFlow
          collection={collection}
          address="0xme"
          curation={pending}
          events={events}
          reviewsUsedToday={1}
          items={items}
          canManage
          request="limit"
          onRequestHandled={onRequestHandled}
        />
      </TranslationProvider>
    )
    expect(screen.getByTestId('daily-limit-modal')).toBeInTheDocument()
  })

  /** The props of a flow whose running modal is open, as the page re-renders it when the timeline moves. */
  const flow = (
    curation: CollectionCuration | null,
    events: CollectionEvent[] | null,
    props: Partial<Parameters<typeof ReviewFlow>[0]> = {}
  ) => (
    <TranslationProvider>
      <ReviewFlow
        collection={collection}
        address="0xme"
        curation={curation}
        events={events}
        reviewsUsedToday={0}
        items={items}
        canManage
        request={null}
        onRequestHandled={handled}
        {...props}
      />
    </TranslationProvider>
  )

  it("shows the day's count right after a publish, then the published collection's own", () => {
    const { rerender } = render(flow(null, null, { request: 'reviewing', reviewsBeforePublish: 2 }))
    expect(screen.getByTestId('reviewing-attempts')).toHaveTextContent('3 of 5 used today')

    const started = [event('review.automated_started', { trigger: 'publish' })]
    rerender(flow(pending, started, { reviewsUsedToday: 4, reviewsBeforePublish: 2 }))
    expect(screen.getByTestId('reviewing-attempts')).toHaveTextContent('4 of 5 used today')
  })

  it('promises an approval in the running modal only while automatic approvals are on', () => {
    const { unmount } = render(flow(null, null, { request: 'reviewing' }))
    expect(screen.getByTestId('reviewing-modal-description')).toHaveTextContent('ready for a curator or needs fixes')
    unmount()
    mocks.automaticApproval = true
    try {
      render(flow(null, null, { request: 'reviewing' }))
      expect(screen.getByTestId('reviewing-modal-description')).toHaveTextContent(
        'Your collection is being reviewed for approval.'
      )
    } finally {
      mocks.automaticApproval = false
    }
  })

  it('shows no count after a publish while none is known', () => {
    render(flow(null, null, { request: 'reviewing' }))
    expect(screen.getByTestId('reviewing-modal-title')).toBeInTheDocument()
    expect(screen.queryByTestId('reviewing-attempts')).toBeNull()
  })

  it('says the review passed in the running modal the creator left open', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const { rerender } = render(flow(null, null, { request: 'reviewing' }))
    rerender(flow(pending, [started]))
    expect(screen.getByTestId('reviewing-modal-title')).toHaveTextContent('Reviewing collection')

    rerender(flow(pending, [event('review.automated_passed', { verdict: 'passed', items: [] }), started]))
    expect(screen.getByTestId('reviewing-modal-title')).toHaveTextContent('Automated review passed')
  })

  it('replaces the running modal with the findings once the run rejects the collection', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const rejection = verdict()
    // Another tab of the same collection showed the verdict first.
    markReviewModalSeen('c1', `verdict:${rejection.id}`)
    const { rerender } = render(flow(pending, [started], { request: 'reviewing' }))
    rerender(flow(rejectedByValidator, [rejection, started]))
    expect(screen.getByTestId('automated-issues-modal')).toBeInTheDocument()
    expect(screen.queryByTestId('reviewing-modal-title')).toBeNull()
  })

  it('never shows findings for a run that passed while the last rejection is still loaded', () => {
    mocks.validate.mockImplementationOnce((_vars: unknown, options: { onSuccess: () => void }) => options.onSuccess())
    const last = verdict()
    markReviewModalSeen('c1', `verdict:${last.id}`)
    const passed = event('review.automated_passed', { verdict: 'passed', items: [] })
    const { rerender } = render(flow(rejectedByValidator, [last], { request: 'validate' }))
    fireEvent.click(screen.getByTestId('validate-again-confirm'))

    rerender(flow(rejectedByValidator, [passed, last]))
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    rerender(flow(pending, [passed, last]))
    expect(screen.getByTestId('reviewing-modal-title')).toHaveTextContent('Automated review passed')
  })

  it('follows an automatic approval in the running modal up to the approval', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const passed = event('review.automated_passed', { verdict: 'passed', items: [] })
    const requested = event('review.approval_requested', { approvalId: 'a1' })
    const { rerender } = render(flow(pending, [started], { request: 'reviewing' }))
    rerender(flow(pending, [requested, passed, started]))
    expect(screen.getByTestId('reviewing-modal-description')).toHaveTextContent('Your collection is being approved')
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'auto_approving')

    const approved = { ...pending, status: 'approved' as const, reviewedBy: 'validator' }
    const onChain = { ...collection, isApproved: true }
    rerender(
      flow(approved, [event('review.approved', { approvalId: 'a1' }), requested, passed, started], {
        collection: onChain
      })
    )
    expect(screen.getByTestId('reviewing-modal-title')).toHaveTextContent('Collection approved!')
    expect(screen.queryByTestId('review-notice')).toBeNull()
  })

  it('hands a failed automatic approval to a curator without telling the creator it failed', () => {
    renderFlow(pending, [event('review.human_required', { reason: 'approval_failed' })])
    expect(screen.getByTestId('additional-review-modal-description')).toHaveTextContent(
      /^We've sent your collection to a Decentraland curator/
    )
    expect(screen.getByTestId('review-notice')).toHaveTextContent('A curator will review your collection.')
  })

  it.each([
    ['runs', 'review.automated_started'],
    ['passes', 'review.automated_passed'],
    ['finds issues', 'review.automated_rejected']
  ])('keeps waiting for a curator while an informational run %s', (_, type) => {
    renderFlow(pending, [event(type, { informational: true, items: [] }), event('changes.submitted')])
    const notice = screen.getByTestId('review-notice')
    expect(notice).toHaveAttribute('data-stage', 'awaiting_curator')
    expect(notice).toHaveTextContent('A curator will review your collection.')
    expect(screen.queryByTestId('review-notice-spinner')).toBeNull()
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
  })

  it('closes the running modal when the run rejects the collection without findings to list', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const rejection = event('review.automated_rejected', {
      verdict: 'rejected',
      items: [
        { itemId: 'i1', contentHash: 'h', passed: false, findings: [] },
        { itemId: 'i2', contentHash: 'h', passed: true, findings: [] }
      ]
    })
    const { rerender } = render(flow(pending, [started], { request: 'reviewing' }))
    expect(screen.getByTestId('reviewing-modal-title')).toBeInTheDocument()

    rerender(flow(rejectedByValidator, [rejection, started]))
    expect(screen.queryByTestId('reviewing-modal-title')).toBeNull()
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'rejected_by_validator')
  })

  it('keeps the running modal until the items load, then shows the findings', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const rejection = verdict()
    const { rerender } = render(flow(pending, [started], { request: 'reviewing', items: [] }))
    rerender(flow(rejectedByValidator, [rejection, started], { items: [] }))
    expect(screen.getByTestId('reviewing-modal-title')).toBeInTheDocument()

    rerender(flow(rejectedByValidator, [rejection, started]))
    expect(screen.getByTestId('automated-issues-modal')).toBeInTheDocument()
  })

  it.each(['sweep_exhausted', 'too_large'])(
    'replaces the running modal with the hand-off when the run ends in a final error (%s)',
    reason => {
      const started = event('review.automated_started', { trigger: 'publish' })
      const { rerender } = render(flow(pending, [started], { request: 'reviewing' }))
      rerender(flow(pending, [event('review.automated_error', { reason }), started]))
      expect(screen.getByTestId('additional-review-modal-title')).toBeInTheDocument()
      expect(screen.queryByTestId('reviewing-modal-title')).toBeNull()
    }
  )

  it('replaces the running modal with the hand-off when the run cannot decide', () => {
    const started = event('review.automated_started', { trigger: 'publish' })
    const { rerender } = render(flow(pending, [started], { request: 'reviewing' }))
    rerender(flow(pending, [event('review.human_required', { reason: 'validator_error' }), started]))
    expect(screen.getByTestId('additional-review-modal-title')).toBeInTheDocument()
    expect(screen.queryByTestId('reviewing-modal-title')).toBeNull()
  })

  it("never takes the last run's verdict for the new run's while the timeline and the request refresh", () => {
    mocks.validate.mockImplementationOnce((_vars: unknown, options: { onSuccess: () => void }) => options.onSuccess())
    const last = verdict()
    const { rerender } = render(flow(rejectedByValidator, [last], { request: 'validate', modalsOnly: true }))
    fireEvent.click(screen.getByTestId('validate-again-confirm'))
    expect(screen.getByTestId('reviewing-modal-title')).toBeInTheDocument()

    rerender(
      flow(rejectedByValidator, [event('review.automated_started', { trigger: 'retry' }), last], { modalsOnly: true })
    )
    expect(screen.getByTestId('reviewing-modal-title')).toHaveTextContent('Reviewing collection')
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
  })

  it('offers viewers without rights neither actions nor the findings modal', () => {
    renderFlow(rejectedByValidator, [verdict()], { canManage: false })
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'rejected_by_validator')
  })

  it('shows neither a notice nor the additional review modal when the changes went to a curator at the daily limit', () => {
    renderFlow(pending, [event('review.human_required', { reason: 'limit_reached' })])
    expect(screen.queryByTestId('review-notice')).toBeNull()
    expect(screen.queryByTestId('additional-review-modal-title')).toBeNull()
  })

  it('shows no notice without a timeline, as without auto curation', () => {
    renderFlow({ ...pending, assignee: '0xcurator' }, null)
    expect(screen.queryByTestId('review-notice')).toBeNull()
  })

  it("points the creator to the activity for a curator's reasons and message, without quoting them", () => {
    renderFlow(
      {
        ...rejectedByCurator,
        rejectionReasons: ['clipping', 'thumbnail'],
        rejectionMessage: 'The straps clip the arm'
      },
      [event('review.rejected')]
    )
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'rejected_by_curator')
    expect(screen.getByTestId('review-notice')).not.toHaveTextContent('The straps clip the arm')
    expect(screen.queryByTestId('request-curator-review')).toBeNull()
    fireEvent.click(screen.getByTestId('review-view-feedback'))
    expect(screen.getByTestId('activity-modal-stub')).toHaveAttribute('data-comment-as', 'creator')
  })

  // The dismissal outlives localStorage.clear() for the module's lifetime, so these use a request of their own.
  it("hides a curator's rejection notice once the creator read the feedback", () => {
    renderFlow({ ...rejectedByCurator, id: 'read-feedback' }, [event('review.rejected')])
    fireEvent.click(screen.getByTestId('review-view-feedback'))
    fireEvent.click(screen.getByTestId('activity-modal-stub-close'))
    expect(screen.queryByTestId('review-notice')).toBeNull()
  })

  it('brings back only the reply for a curator comment written after the rejection was read', () => {
    const rejection = { ...rejectedByCurator, id: 'read-then-comment' }
    const { unmount } = renderFlow(rejection, [event('review.rejected')])
    fireEvent.click(screen.getByTestId('review-view-feedback'))
    fireEvent.click(screen.getByTestId('activity-modal-stub-close'))
    unmount()

    const comment = { ...event('review.comment', { message: 'Any news?' }), actor: 'curator' as const }
    renderFlow(rejection, [comment, event('review.rejected', {}, 1000)])
    const notice = screen.getByTestId('review-notice')
    expect(notice).toHaveAttribute('data-tone', 'info')
    expect(notice).not.toHaveAttribute('data-stage')
    expect(screen.queryByTestId('review-view-feedback')).toBeNull()
    expect(screen.getByTestId('review-reply')).toBeInTheDocument()
  })

  it('keeps a newer automated rejection ahead of an older curator comment, even once its findings were read', () => {
    const comment = { ...event('review.comment', { message: 'Terrible issues, uh?' }, 1000), actor: 'curator' as const }
    const latest = { ...verdict(), id: 'verdict-after-comment' }
    const { unmount } = renderFlow(rejectedByValidator, [latest, comment])
    fireEvent.click(screen.getByTestId('review-see-issues'))
    fireEvent.click(screen.getByTestId('automated-issues-back'))
    unmount()

    renderFlow(rejectedByValidator, [latest, comment])
    const notice = screen.getByTestId('review-notice')
    expect(notice).toHaveAttribute('data-stage', ReviewStage.REJECTED_BY_VALIDATOR)
    expect(screen.getByTestId('review-see-issues')).toBeInTheDocument()
    // Next to the findings, the count is the way to the comment: one button in the notice.
    expect(screen.queryByTestId('review-reply')).toBeNull()
    fireEvent.click(screen.getByTestId('review-comment-count'))
    expect(screen.getByTestId('activity-modal-stub')).toBeInTheDocument()
  })

  it('tells the creator in green that the automated review passed', () => {
    renderFlow(pending, [event('review.automated_passed', { verdict: 'passed', items: [] })])
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-tone', 'success')
  })

  it('tells the creator that some items need a curator when a pass waits for one with automatic approvals on', () => {
    mocks.automaticApproval = true
    try {
      renderFlow(pending, [event('review.automated_passed', { verdict: 'passed', items: [] })])
      const notice = screen.getByTestId('review-notice')
      expect(notice).toHaveAttribute('data-tone', 'success')
      expect(notice).toHaveTextContent('Some items need a curator')
    } finally {
      mocks.automaticApproval = false
    }
  })

  const passWith = (curatorReasons?: { code: string; file?: string }[], ageMs = 0) =>
    event(
      'review.automated_passed',
      { verdict: 'passed', items: [{ itemId: 'i1', contentHash: 'h', passed: true, findings: [], curatorReasons }] },
      ageMs
    )

  it('opens why a curator reviews the items from the notice, as warnings with nothing to ask for', () => {
    renderFlow(pending, [passWith([{ code: 'thumbnail-honesty' }, { code: 'extra-file', file: 'notes.txt' }])])
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
    fireEvent.click(screen.getByTestId('review-see-reasons'))
    expect(screen.getByTestId('automated-issues-content')).toHaveAttribute('data-variant', 'reasons')
    expect(screen.getByTestId('automated-issues-title')).toHaveTextContent('Why a curator reviews these items')
    const list = screen.getByTestId('automated-issues-i1-issues')
    expect(list).toHaveTextContent('Check your thumbnail')
    expect(list).toHaveTextContent('notes.txt')
    for (const row of list.children) expect(row).toHaveAttribute('data-severity', 'warning')
    expect(screen.queryByTestId('automated-issues-request-review')).toBeNull()
    expect(mocks.track).toHaveBeenCalledWith('Review Modal Opened', {
      collectionId: 'c1',
      stage: 'awaiting_curator',
      modal: 'reasons'
    })
    fireEvent.click(screen.getByTestId('automated-issues-back'))
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
  })

  it('offers no reasons when the pass has none to tell', () => {
    renderFlow(pending, [passWith()])
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-stage', 'awaiting_curator')
    expect(screen.queryByTestId('review-see-reasons')).toBeNull()
  })

  it('tells that a curator always reviews facial features', () => {
    const eyes = items.map(item => (item.id === 'i1' ? { ...item, data: { ...item.data, category: 'eyes' } } : item))
    const handoff = event('review.human_required', {
      reason: 'unsupported_items',
      items: [{ itemId: 'i1', contentHash: 'h', passed: null, unsupported: true, findings: [] }]
    })
    renderFlow(pending, [handoff], { items: eyes, canManage: false })
    expect(screen.getByTestId('review-notice')).not.toHaveTextContent("couldn't run")
    fireEvent.click(screen.getByTestId('review-see-reasons'))
    expect(screen.getByTestId('automated-issues-i1-issues')).toHaveTextContent('eyes, eyebrows and mouth')
  })

  it('closes the reasons when the review moves on while they are read', () => {
    const flow = (events: CollectionEvent[]) => (
      <TranslationProvider>
        <ReviewFlow
          collection={collection}
          address="0xme"
          curation={pending}
          events={events}
          reviewsUsedToday={0}
          items={items}
          canManage
          request={null}
          onRequestHandled={handled}
        />
      </TranslationProvider>
    )
    const pass = passWith([{ code: 'emote-sound' }])
    const { rerender } = render(flow([pass]))
    fireEvent.click(screen.getByTestId('review-see-reasons'))
    rerender(flow([event('review.approval_requested'), pass]))
    expect(screen.queryByTestId('automated-issues-modal')).toBeNull()
  })

  it("gives the notice to a curator's newer comment, and keeps an older one next to the reasons", () => {
    const comment = (ageMs: number) => ({
      ...event('review.comment', { message: 'Hi' }, ageMs),
      actor: 'curator' as const
    })
    const { unmount } = renderFlow(pending, [comment(0), passWith([{ code: 'emote-sound' }], 1000)])
    expect(screen.queryByTestId('review-see-reasons')).toBeNull()
    expect(screen.getByTestId('review-reply')).toBeInTheDocument()
    unmount()

    renderFlow(pending, [passWith([{ code: 'emote-sound' }]), comment(1000)])
    expect(screen.getByTestId('review-see-reasons')).toBeInTheDocument()
    expect(screen.queryByTestId('review-reply')).toBeNull()
    expect(screen.getByTestId('review-comment-count')).toBeInTheDocument()
  })

  it('shows the reviews used today, the new one included, once another automated review starts', () => {
    mocks.validate.mockImplementationOnce((_vars: unknown, options: { onSuccess: () => void }) => options.onSuccess())
    reviewAgain([verdict(), event('review.automated_started', { trigger: 'publish' }, 1000)], handled, 1)
    expect(screen.getByTestId('reviewing-attempts')).toHaveTextContent('2 of 5 used today')
  })

  it('flags a curator comment waiting for an answer and opens the timeline to read it', () => {
    const comment = {
      ...event('review.comment', { message: 'Is the tail meant to be a tiara?' }),
      actor: 'curator' as const,
      actorAddress: '0xcurator'
    }
    renderFlow(pending, [comment, event('review.automated_passed', { verdict: 'passed', items: [] }, 1000)])
    expect(screen.getByTestId('review-comment-count')).toHaveTextContent('1')
    // The comment replaces the passed review's notice: the pill already says a curator has it.
    expect(screen.getByTestId('review-notice')).toHaveAttribute('data-tone', 'info')
    expect(screen.getByTestId('review-notice')).toHaveTextContent('A curator left you a comment')
    expect(screen.getByTestId('review-notice')).not.toHaveTextContent('Is the tail meant to be a tiara?')
    const reply = screen.getByTestId('review-reply')
    expect(reply).toHaveTextContent('View comment')
    fireEvent.click(reply)
    expect(screen.getByTestId('activity-modal-stub')).toHaveAttribute('data-comment-as', 'creator')
  })

  it('offers no way to write from the notice until a curator comment waits for an answer', () => {
    renderFlow(pending, [event('review.automated_passed', { verdict: 'passed', items: [] })])
    expect(screen.queryByTestId('review-reply')).not.toBeInTheDocument()
  })

  it('sends the note the creator writes along with the request for a curator', () => {
    renderFlow(rejectedByValidator, [verdict()])
    fireEvent.click(screen.getByTestId('automated-issues-request-review'))
    fireEvent.change(screen.getByTestId('request-review-note'), { target: { value: ' The cape is meant to clip ' } })
    fireEvent.click(screen.getByTestId('request-review-confirm'))
    expect(mocks.appeal.mock.calls[0][0]).toMatchObject({ collection, note: 'The cape is meant to clip' })
  })
})
