import { afterEach, describe, expect, it } from 'vitest'
import { publishedCollection, publishedItem } from './fixtures'
import { launchApp, type App } from './helpers/app'
import { type RemoteCollectionEventRow, type RemoteCurationRow } from './helpers/builderServer'
import { clickTestId, isShown, waitForTestId, waitForText } from './helpers/dom'
import { TEST_ADDRESS } from './helpers/session'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const FLAGS = { 'builder-auto-curation-review-flow': true }
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const collection = publishedCollection({
  name: 'Neon Streetwear',
  is_approved: false,
  created_at: minutesAgo(30),
  reviewed_at: minutesAgo(30),
  updated_at: minutesAgo(30)
})
const hat = publishedItem(collection, 0, { is_approved: false, local_content_hash: 'bafyhat' })

const event = (
  type: string,
  createdAt: string,
  payload: Record<string, unknown> = {},
  actor: RemoteCollectionEventRow['actor'] = 'validator'
): RemoteCollectionEventRow => ({
  id: `${type}-${createdAt}`,
  collection_id: collection.id,
  type,
  actor,
  actor_address: null,
  payload,
  created_at: createdAt
})

const start = event('review.automated_started', minutesAgo(20), {
  validationId: 'v1',
  trigger: 'publish',
  itemIds: [hat.id]
})
const rejection = event('review.automated_rejected', minutesAgo(15), {
  validationId: 'v1',
  verdict: 'rejected',
  rulesVersion: '0.7.0',
  items: [
    {
      itemId: hat.id,
      contentHash: 'bafyhat',
      passed: false,
      findings: [
        { rule: 'M-01', check: 'triangle-count', severity: 'error', message: 'The hat has too many triangles.' }
      ]
    }
  ]
})

const curation = (overrides: Partial<RemoteCurationRow>): RemoteCurationRow => ({
  id: `curation-${collection.id}`,
  collection_id: collection.id,
  status: 'pending',
  assignee: null,
  created_at: minutesAgo(20),
  updated_at: minutesAgo(15),
  ...overrides
})
const rejectedByValidator = curation({ status: 'rejected', reviewed_by: 'validator' })

describe('automated review', () => {
  it("shows the validator's findings once and sends the collection to a curator on request", async () => {
    const builder = {
      collections: [collection],
      items: [hat],
      curations: [rejectedByValidator],
      events: [start, rejection]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    await waitForTestId(page, 'automated-issues-modal', 30_000)
    await waitForTestId(page, `automated-issues-${hat.id}-card`)
    await clickTestId(page, 'automated-issues-back')
    await page.waitForFunction(() => !document.querySelector('[data-testid="automated-issues-modal"]'))

    // Read once: a reload does not open the verdict again, and its notice stays while nothing was fixed.
    await page.reload({ waitUntil: 'networkidle2' })
    await waitForTestId(page, 'request-curator-review-page', 30_000)
    // Nothing changed since the verdict: another automated review would get the same result.
    expect(await isShown(page, 'validate-again')).toBe(false)
    expect(await isShown(page, 'automated-issues-modal')).toBe(false)
    expect(await isShown(page, 'review-notice')).toBe(true)

    const chip = await waitForTestId(page, 'item-row-validation')
    expect(await chip.evaluate(el => el.getAttribute('data-status'))).toBe('errors')
    expect(await isShown(page, 'item-row-edit-name')).toBe(true)

    await clickTestId(page, 'request-curator-review-page')
    await waitForTestId(page, 'request-review-modal')
    await clickTestId(page, 'request-review-confirm')
    await waitForTestId(page, 'sent-for-review-modal-modal')
    expect(app.builder.curations.get(collection.id)?.status).toBe('pending')
    expect(app.builder.events.map(row => row.type)).toContain('review.appeal_requested')
    await app.waitForEvent('Appeal curation', { collectionId: collection.id })
  })

  it("keeps the feedback at hand in the editor and opens the automated review's findings from it", async () => {
    const builder = {
      collections: [collection],
      items: [hat],
      curations: [rejectedByValidator],
      events: [start, rejection]
    }
    app = await launchApp({ path: `/collections/editor?collection=${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    const card = await waitForTestId(page, 'items-sidebar-feedback', 30_000)
    expect(await card.evaluate(el => el.getAttribute('data-source'))).toBe('automated')
    await clickTestId(page, 'items-sidebar-feedback-open')
    await waitForTestId(page, `automated-issues-${hat.id}-card`)
    await clickTestId(page, 'automated-issues-request-review')
    await waitForTestId(page, 'request-review-modal')
  })

  it("counts the day's automated reviews across the creator's collections", async () => {
    const other = publishedCollection({ name: 'Desert Gear', is_approved: false })
    const otherRun = (minutes: number) => ({
      ...event('review.automated_started', minutesAgo(minutes), { trigger: 'retry', itemIds: [] }),
      collection_id: other.id
    })
    const builder = {
      collections: [collection, other],
      items: [{ ...hat, local_content_hash: 'bafyhat-edited' }],
      curations: [rejectedByValidator],
      events: [start, rejection, otherRun(12), otherRun(10)]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    // After a fix, another automated review is the one way forward, and it says a curator follows.
    await waitForTestId(page, 'validate-again', 30_000)
    expect(await isShown(page, 'request-curator-review-page')).toBe(false)
    expect(await isShown(page, 'push-changes')).toBe(false)
    await clickTestId(page, 'validate-again')
    await waitForTestId(page, 'validate-again-modal')
    await clickTestId(page, 'validate-again-confirm')
    const attempts = await waitForTestId(page, 'reviewing-attempts')
    expect(await attempts.evaluate(el => el.textContent)).toContain('4 of 5 used today')
  })

  it('tells the outcome in the running modal when the run ends while it is open', async () => {
    const builder = {
      collections: [collection],
      items: [{ ...hat, local_content_hash: 'bafyhat-edited' }],
      curations: [rejectedByValidator],
      events: [start, rejection]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    await waitForTestId(page, 'validate-again', 30_000)
    await clickTestId(page, 'validate-again')
    await clickTestId(page, 'validate-again-confirm')
    await waitForTestId(page, 'reviewing-attempts')
    app.builder.events.push(
      event('review.automated_passed', new Date().toISOString(), {
        verdict: 'passed',
        rulesVersion: '0.7.0',
        items: []
      })
    )
    await page.waitForFunction(
      () => document.querySelector('[data-testid="reviewing-modal-title"]')?.textContent === 'Automated review passed',
      { timeout: 30_000 }
    )
  })

  it("sends changes straight to a curator once the day's automated reviews are used", async () => {
    const approved = publishedCollection({ name: 'Approved Gear', is_approved: true })
    const scarf = publishedItem(approved, 0, { is_approved: true })
    const other = publishedCollection({ name: 'Desert Gear', is_approved: false })
    const otherRuns = [5, 4, 3, 2, 1].map(minutes => ({
      ...event('review.automated_started', minutesAgo(minutes), { trigger: 'retry', itemIds: [] }),
      id: `run-${minutes}`,
      collection_id: other.id
    }))
    const builder = {
      collections: [approved, other],
      items: [scarf],
      curations: [{ ...curation({ status: 'approved' }), id: `curation-${approved.id}`, collection_id: approved.id }],
      events: otherRuns
    }
    app = await launchApp({ path: `/collections/${approved.id}`, builder, flags: FLAGS })
    const { page } = app

    await waitForTestId(page, 'push-changes', 30_000)
    await clickTestId(page, 'push-changes')
    await waitForTestId(page, 'daily-limit-modal', 30_000)
    await clickTestId(page, 'daily-limit-continue')
    await waitForTestId(page, 'push-changes-modal')
    const confirm = await waitForTestId(page, 'push-changes-confirm')
    expect(await confirm.evaluate(el => el.textContent)).toBe('Send to a curator')
    await clickTestId(page, 'push-changes-confirm')
    await page.waitForFunction(() => !document.querySelector('[data-testid="push-changes-modal"]'))

    expect(app.builder.curations.get(approved.id)?.status).toBe('pending')
    expect(app.builder.events.filter(row => row.collection_id === approved.id).map(row => row.type)).toEqual([
      'changes.submitted',
      'review.human_required'
    ])
    expect(await isShown(page, 'additional-review-modal-modal')).toBe(false)
  })

  it('pauses item editing while the automated review runs', async () => {
    const builder = {
      collections: [collection],
      items: [hat],
      curations: [curation({ updated_at: minutesAgo(1) })],
      events: [
        event('review.automated_started', minutesAgo(1), { validationId: 'v2', trigger: 'publish', itemIds: [hat.id] })
      ]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    const notice = await waitForTestId(page, 'review-notice', 30_000)
    expect(await notice.evaluate(el => el.getAttribute('data-stage'))).toBe('automated_reviewing')
    await waitForTestId(page, 'item-row')
    expect(await isShown(page, 'item-row-edit-name')).toBe(false)
    expect(await isShown(page, 'item-row-edit-thumbnail')).toBe(false)
  })

  it('follows an automatic approval to its end without a reload', async () => {
    const pass = event('review.automated_passed', minutesAgo(2), { verdict: 'passed', items: [] })
    const requested = event(
      'review.approval_requested',
      minutesAgo(1),
      { approvalId: 'a1', itemIds: [hat.id] },
      'system'
    )
    const builder = {
      collections: [collection],
      items: [hat],
      curations: [curation({})],
      events: [start, pass, requested]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    const notice = await waitForTestId(page, 'review-notice', 30_000)
    expect(await notice.evaluate(el => el.getAttribute('data-stage'))).toBe('auto_approving')
    await waitForTestId(page, 'item-row')
    expect(await isShown(page, 'item-row-edit-name')).toBe(false)
    expect(await isShown(page, 'push-changes')).toBe(false)

    app.builder.events.push(event('review.approved', new Date().toISOString(), { approvalId: 'a1' }))
    Object.assign(app.builder.curations.get(collection.id)!, { status: 'approved', reviewed_by: 'validator' })
    Object.assign(app.builder.collections.get(collection.id)!, { is_approved: true, curation_status: 'approved' })
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid="review-notice"]') &&
        document.querySelector('[data-testid="collection-status"]')?.getAttribute('data-status') === 'published',
      { timeout: 30_000 }
    )
  })

  it('holds the curator approval while the collection is approved automatically, and gives it back if that fails', async () => {
    const requested = event('review.approval_requested', minutesAgo(1), { approvalId: 'a1' }, 'system')
    const builder = {
      collections: [{ ...collection, eth_address: '0x' + '22'.repeat(20) }],
      items: [hat],
      curations: [curation({ assignee: TEST_ADDRESS })],
      events: [start, requested],
      committee: [TEST_ADDRESS]
    }
    app = await launchApp({
      path: `/collections/editor?collection=${collection.id}&reviewing=true`,
      builder,
      flags: FLAGS
    })
    const { page } = app

    await page.waitForSelector('[data-testid="review-action-approve"][aria-disabled="true"]', { timeout: 30_000 })
    const rejectDisabled = await page.$eval('[data-testid="review-action-reject"]', el => el.hasAttribute('disabled'))
    expect(rejectDisabled).toBe(false)

    app.builder.events.push(
      event(
        'review.human_required',
        new Date().toISOString(),
        { reason: 'approval_failed', detail: 'Rescue reverted' },
        'system'
      )
    )
    await waitForTestId(page, 'review-approval-failed', 30_000)
    await page.waitForSelector('[data-testid="review-action-approve"]:not([aria-disabled])')
  })

  describe('a pass a curator approves', () => {
    const emoteItem = publishedItem(collection, 1, {
      is_approved: false,
      name: 'Dance',
      local_content_hash: 'bafydance'
    })
    const passed = (itemId: string, contentHash: string, why: Record<string, unknown> = {}) => ({
      itemId,
      contentHash,
      passed: true,
      findings: [],
      ...why
    })
    const pass = event('review.automated_passed', minutesAgo(15), {
      validationId: 'v1',
      verdict: 'passed',
      items: [
        passed(hat.id, 'bafyhat'),
        passed(emoteItem.id, 'bafydance', {
          needsCurator: { kind: 'unjudged', reason: 'no check listens to the sound' },
          curatorReasons: [{ code: 'emote-sound' }, { code: 'thumbnail-honesty' }, { code: 'not-known-yet' }]
        })
      ]
    })
    const declined = event(
      'review.approval_declined',
      minutesAgo(14),
      { validationId: 'v1', reason: 'The daily limit of automatic approvals was reached' },
      'system'
    )
    const seed = (committee: string[]) => ({
      // A curator reviews someone else's collection.
      collections: [committee.length ? { ...collection, eth_address: '0x' + '22'.repeat(20) } : collection],
      items: [hat, emoteItem],
      curations: [curation({})],
      events: [start, pass, declined],
      committee
    })

    it('tells the curator why it was not approved automatically', async () => {
      app = await launchApp({ path: '/curation', builder: seed([TEST_ADDRESS]), flags: FLAGS })
      const { page } = app

      await clickTestId(page, 'curation-row-automated-trigger', 30_000)
      const listTip = await waitForTestId(page, 'curation-row-automated')
      expect(await listTip.evaluate(el => el.textContent)).toContain('Passed · a curator approves it')
      expect(await listTip.evaluate(el => el.textContent)).toContain('daily limit')

      await page.goto(
        page.url().replace(/\/curation.*$/, `/collections/editor?collection=${collection.id}&reviewing=true`)
      )
      const chip = await waitForTestId(page, 'review-automated-verdict', 30_000)
      expect(await chip.evaluate(el => el.getAttribute('data-status'))).toBe('passed_curator')
      await clickTestId(page, 'review-automated-verdict')
      const headline = await waitForTestId(page, 'automated-verdict-headline')
      expect(await headline.evaluate(el => el.textContent)).toContain('Passed · a curator approves it')
      expect(await headline.evaluate(el => el.textContent)).toContain('daily limit')
      const reason = await waitForTestId(page, `automated-verdict-items-${emoteItem.id}-needs-curator`)
      expect(await reason.evaluate(el => el.textContent)).toBe(
        'Not covered by the automated reviewno check listens to the sound'
      )
    })

    it('keeps it from the creator, as the server does', async () => {
      app = await launchApp({ path: `/collections/${collection.id}`, builder: seed([]), flags: FLAGS })
      const { page } = app

      await waitForTestId(page, 'review-notice', 30_000)
      const text = await page.evaluate(() => document.body.textContent ?? '')
      expect(text).not.toContain('a curator approves it')
      expect(text).not.toContain('daily limit')
      expect(text).not.toContain('no check listens')
    })

    it('tells the creator the reasons they may know, from the notice and from the activity', async () => {
      app = await launchApp({ path: `/collections/${collection.id}`, builder: seed([]), flags: FLAGS })
      const { page } = app

      await clickTestId(page, 'review-see-reasons', 30_000)
      const card = await waitForTestId(page, `automated-issues-${emoteItem.id}-issues`)
      const codes = await card.$$eval('[data-code]', rows => rows.map(row => row.getAttribute('data-code')))
      expect(codes).toEqual(['emote-sound', 'thumbnail-honesty'])
      expect(await isShown(page, `automated-issues-${hat.id}-card`)).toBe(false)
      expect(await isShown(page, 'automated-issues-request-review')).toBe(false)
      await clickTestId(page, 'automated-issues-back')
      await page.waitForFunction(() => !document.querySelector('[data-testid="automated-issues-modal"]'))

      await clickTestId(page, 'collection-actions')
      await clickTestId(page, 'collection-activity')
      await clickTestId(page, 'activity-toggle-findings')
      await waitForTestId(page, `automated-issues-${emoteItem.id}-issues`)
    })
  })

  it("lets a curator read the validator's verdict on an appeal and reject with reasons", async () => {
    const appeal = event('review.appeal_requested', minutesAgo(5), { note: '' }, 'creator')
    const builder = {
      collections: [{ ...collection, eth_address: '0x' + '22'.repeat(20) }],
      items: [hat],
      curations: [curation({ created_at: minutesAgo(5), updated_at: minutesAgo(5) })],
      events: [start, rejection, appeal],
      committee: [TEST_ADDRESS]
    }
    app = await launchApp({
      path: `/collections/editor?collection=${collection.id}&reviewing=true`,
      builder,
      flags: FLAGS
    })
    const { page } = app

    await waitForTestId(page, 'review-bar', 30_000)
    await clickTestId(page, 'review-automated-verdict')
    const headline = await waitForTestId(page, 'automated-verdict-headline')
    expect(await headline.evaluate(el => el.getAttribute('data-outcome'))).toBe('rejected')
    await clickTestId(page, 'automated-verdict-modal-close')

    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="review-action-reject"]')?.disabled
    )
    await clickTestId(page, 'review-action-reject')
    // A curator who doesn't hold the review takes it over before deciding.
    await waitForTestId(page, 'assign-curator-modal')
    await clickTestId(page, 'assign-curator-submit')
    await page.waitForFunction(() => !document.querySelector('[data-testid="assign-curator-modal"]'))
    expect(app.builder.curations.get(collection.id)?.assignee).toBe(TEST_ADDRESS)
    await waitForTestId(page, 'reject-curation-modal')
    await clickTestId(page, 'reject-reasons')
    await clickTestId(page, 'reject-reasons-option-clipping')
    await clickTestId(page, 'reject-reasons-option-thumbnail')
    // The list stays open between picks; the trigger closes it.
    await clickTestId(page, 'reject-reasons')
    await clickTestId(page, 'reject-reason-pill-clipping-remove')
    await clickTestId(page, 'reject-curation-confirm')
    await page.waitForFunction(() => !document.querySelector('[data-testid="reject-curation-modal"]'))
    const stored = app.builder.curations.get(collection.id)
    expect(stored?.status).toBe('rejected')
    expect(stored?.rejection_reasons).toEqual(['thumbnail'])
    expect(stored?.rejection_message ?? null).toBeNull()
  })

  it('catches up when the request was approved automatically while the curator wrote the rejection', async () => {
    const pending = curation({ assignee: TEST_ADDRESS, created_at: minutesAgo(5), updated_at: minutesAgo(5) })
    const appeal = event('review.appeal_requested', minutesAgo(5), { note: '' }, 'creator')
    const builder = {
      collections: [{ ...collection, eth_address: '0x' + '22'.repeat(20) }],
      items: [hat],
      curations: [pending],
      events: [start, rejection, appeal],
      committee: [TEST_ADDRESS]
    }
    app = await launchApp({
      path: `/collections/editor?collection=${collection.id}&reviewing=true`,
      builder,
      flags: FLAGS
    })
    const { page } = app

    await waitForTestId(page, 'review-bar', 30_000)
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="review-action-reject"]')?.disabled
    )
    await clickTestId(page, 'review-action-reject')
    await waitForTestId(page, 'reject-curation-modal')
    await clickTestId(page, 'reject-reasons')
    await clickTestId(page, 'reject-reasons-option-clipping')
    await clickTestId(page, 'reject-reasons')

    const row = app.builder.collections.get(collection.id)!
    row.is_approved = true
    row.curation_status = 'approved'
    app.builder.curations.set(collection.id, { ...pending, status: 'approved', updated_at: new Date().toISOString() })

    await clickTestId(page, 'reject-curation-confirm')
    await waitForText(page, `${collection.name} was already approved`)
    await page.waitForFunction(() => !document.querySelector('[data-testid="reject-curation-modal"]'))
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="review-bar"] [data-testid="curation-state"]')
          ?.getAttribute('data-state') === 'approved',
      { timeout: 15_000 }
    )
    expect(app.builder.curations.get(collection.id)?.status).toBe('approved')
  })

  it("opens the activity from a curator's request for fixes and carries the creator's written answer to the timeline", async () => {
    const curator = '0x' + '33'.repeat(20)
    const question = {
      ...event('review.comment', minutesAgo(2), { message: 'Is the hat meant to hide the hair?' }, 'curator'),
      actor_address: curator
    }
    const builder = {
      collections: [collection],
      items: [hat],
      curations: [
        curation({
          status: 'rejected',
          reviewed_by: curator,
          rejection_reasons: ['clipping'],
          rejection_message: 'The brim clips through the head.'
        })
      ],
      events: [start, event('review.rejected', minutesAgo(10), {}, 'curator'), question]
    }
    app = await launchApp({ path: `/collections/${collection.id}`, builder, flags: FLAGS })
    const { page } = app

    await waitForTestId(page, 'review-view-feedback', 30_000)
    const comments = await waitForTestId(page, 'review-comment-count')
    expect(await comments.evaluate(el => el.textContent)).toBe('1')

    await clickTestId(page, 'review-view-feedback')
    await waitForTestId(page, 'activity-comment-input')
    await page.type('[data-testid="activity-comment-input"]', 'Yes, it replaces the hair on purpose.')
    await clickTestId(page, 'activity-comment-send')
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="activity-quote"]')?.textContent ===
        'Yes, it replaces the hair on purpose.'
    )
    expect(app.builder.events.at(-1)).toMatchObject({
      type: 'review.comment',
      actor: 'creator',
      payload: { message: 'Yes, it replaces the hair on purpose.' }
    })
    await app.waitForEvent('Post review comment', { collectionId: collection.id, role: 'creator' })
  })
})
