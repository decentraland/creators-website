import { describe, expect, it } from 'vitest'
import { BodyShape } from '@dcl/schemas'
import { type Item } from '~/lib/items'
import { ValidationSeverity } from '~/lib/validation'
import {
  getAutomatedIssuesByItem,
  getCuratorApproval,
  getCuratorReasons,
  getCuratorVerdict,
  getCurrentVerdict,
  countUnansweredComments,
  getAwaitedReply,
  getValidationResetIn,
  hasChangesSinceVerdict,
  getUnansweredComment,
  getFailedItems,
  getLatestVerdict,
  getVerdictChecks,
  groupVerdictItems,
  hasOpenAppeal,
  isFinalValidationError,
  isInformationalRunInProgress,
  isServerWorking,
  isValidationInProgress,
  latestStageEvent,
  mergeBodyShapeFindings,
  toCuratorIssues,
  type CollectionEvent,
  type ValidationFinding,
  type ValidationItemResult
} from './events'

const NOW = Date.UTC(2026, 8, 29, 15, 0, 0)

let counter = 0
function event(type: string, createdAt: number, payload: CollectionEvent['payload'] = {}): CollectionEvent {
  return { id: `e${++counter}`, collectionId: 'c1', type, actor: 'validator', actorAddress: null, payload, createdAt }
}

describe('toCuratorIssues', () => {
  it('shows a finding once across body shapes, without the fix', () => {
    const finding = {
      rule: 'M-01',
      check: 'Triangles',
      severity: 'error' as const,
      message: 'Too many',
      docs: 'https://docs.example.com/wearables#triangles'
    }
    const issues = toCuratorIssues([
      { ...finding, bodyShape: 'male' },
      { ...finding, bodyShape: 'female' },
      { rule: 'T-02', severity: 'warning', message: 'Large texture', bodyShape: 'female' }
    ])
    expect(issues).toEqual([
      expect.objectContaining({
        severity: ValidationSeverity.ERROR,
        title: 'Triangles',
        message: 'Too many',
        docs: 'https://docs.example.com/wearables#triangles',
        bodyShapes: [BodyShape.MALE, BodyShape.FEMALE]
      }),
      expect.objectContaining({ severity: ValidationSeverity.WARNING, bodyShapes: [BodyShape.FEMALE] })
    ])
  })

  it("names a finding by its check's rule book title, and keeps a check the rule book lacks as it came", () => {
    const finding = { rule: 'C-01', severity: 'error' as const, message: 'The texture contains a QR code.' }
    const issues = toCuratorIssues([{ ...finding, check: 'qr-code' }, { ...finding, check: 'not-a-check' }, finding])
    expect(issues.map(issue => issue.title)).toEqual(['QR codes', 'not-a-check', undefined])
  })
})

describe('toCuratorIssues with the item contents', () => {
  it('shows a finding about a model both shapes share once, for the item', () => {
    const contents = { 'male/jacket.glb': 'Qm1', 'female/jacket.glb': 'Qm1' }
    const triangles = (shape: 'male' | 'female') => ({
      rule: 'M-01',
      severity: 'warning' as const,
      message: `"${shape}/jacket.glb" has 1594 triangles`,
      where: `${shape}/jacket.glb`,
      bodyShape: shape
    })
    const issues = toCuratorIssues(
      [
        triangles('male'),
        triangles('female'),
        { rule: 'V-03', severity: 'warning', message: 'Sleeve clips', where: 'male/jacket.glb', bodyShape: 'male' }
      ],
      contents
    )
    expect(issues.map(issue => [issue.message, issue.bodyShapes])).toEqual([
      ['"jacket.glb" has 1594 triangles', []],
      ['Sleeve clips', []]
    ])
  })

  it('keeps the shape of a finding when each shape has its own model', () => {
    const contents = { 'male/jacket.glb': 'Qm1', 'female/jacket.glb': 'Qm2' }
    const issues = toCuratorIssues(
      [{ rule: 'V-03', severity: 'warning', message: 'Sleeve clips', where: 'male/jacket.glb', bodyShape: 'male' }],
      contents
    )
    expect(issues[0].bodyShapes).toEqual([BodyShape.MALE])
  })
})

describe('getCuratorVerdict', () => {
  const item = { itemId: 'i1', contentHash: 'h', passed: null, findings: [] }
  it('reads a pass, a rejection, or a run that left items to a curator', () => {
    expect(getCuratorVerdict([event('review.automated_passed', NOW, { items: [item] })])?.outcome).toBe('passed')
    expect(getCuratorVerdict([event('review.automated_rejected', NOW, { items: [item] })])?.outcome).toBe('rejected')
    expect(
      getCuratorVerdict([event('review.human_required', NOW, { reason: 'unsupported_items', items: [item] })])?.outcome
    ).toBe('unsupported')
  })

  it('has nothing to open for a hand-off without items', () => {
    expect(getCuratorVerdict([event('review.human_required', NOW, { reason: 'third_party' })])).toBeNull()
  })
})

describe('getVerdictChecks', () => {
  const items = [{ id: 'i1' }, { id: 'i2' }, { id: 'i3' }] as Item[]
  const finding = { rule: 'M-01', severity: 'error' as const, message: 'Too many triangles' }

  it('lists the items with findings and the ones the run could not check', () => {
    const checks = getVerdictChecks(
      {
        items: [
          { itemId: 'i1', contentHash: 'a', passed: false, findings: [finding] },
          { itemId: 'i2', contentHash: 'b', passed: null, findings: [], error: 'timed out' },
          { itemId: 'i3', contentHash: 'c', passed: null, unsupported: true, findings: [] },
          { itemId: 'i4', contentHash: 'd', passed: true, findings: [] }
        ]
      },
      items
    )
    expect(checks.map(check => [check.item.id, check.issues.length, check.unchecked])).toEqual([
      ['i1', 1, undefined],
      ['i2', 0, 'unchecked'],
      ['i3', 0, 'unsupported']
    ])
  })

  it('gives nothing for a run without a finding on an item of the collection', () => {
    const unchecked = { itemId: 'i2', contentHash: 'b', passed: null, findings: [] }
    expect(getVerdictChecks({ items: [unchecked] }, items)).toEqual([])
    expect(
      getVerdictChecks(
        { items: [{ itemId: 'gone', contentHash: 'a', passed: false, findings: [finding] }, unchecked] },
        items
      )
    ).toEqual([])
    expect(getVerdictChecks({}, items)).toEqual([])
  })
})

describe('groupVerdictItems', () => {
  it('splits the items into failed, unchecked and passed, keeping their order', () => {
    const items = [
      { id: 'a', passed: true },
      { id: 'b', passed: false },
      { id: 'c', passed: null },
      { id: 'd', passed: false }
    ]
    const groups = groupVerdictItems(items)
    expect(groups.failed.map(item => item.id)).toEqual(['b', 'd'])
    expect(groups.unchecked.map(item => item.id)).toEqual(['c'])
    expect(groups.passed.map(item => item.id)).toEqual(['a'])
  })

  it('puts the passes a curator approves in their own group', () => {
    const needsCurator = { kind: 'unjudged' as const, reason: 'no check listens to the sound' }
    const groups = groupVerdictItems([
      { id: 'a', passed: true },
      { id: 'b', passed: true, needsCurator }
    ])
    expect(groups.curator.map(item => item.id)).toEqual(['b'])
    expect(groups.passed.map(item => item.id)).toEqual(['a'])
  })
})

describe('countUnansweredComments', () => {
  const at = (type: string, actor: CollectionEvent['actor'], createdAt: number): CollectionEvent => ({
    id: `${type}-${createdAt}`,
    collectionId: 'c1',
    type,
    actor,
    actorAddress: null,
    createdAt,
    payload: {}
  })

  it("counts the curator's comments the creator has not answered, skipping what is not conversation", () => {
    const events = [
      at('review.comment', 'curator', 5),
      at('review.assigned', 'curator', 4),
      at('review.comment', 'curator', 3),
      at('review.comment', 'creator', 2),
      at('review.comment', 'curator', 1)
    ]
    expect(countUnansweredComments(events, 'creator')).toBe(2)
    expect(countUnansweredComments(events, 'curator')).toBe(0)
  })

  it('counts nothing once a decision or new changes answered the conversation', () => {
    expect(
      countUnansweredComments([at('changes.submitted', 'creator', 2), at('review.comment', 'curator', 1)], 'creator')
    ).toBe(0)
    expect(countUnansweredComments([], 'creator')).toBe(0)
  })
})

describe('getValidationResetIn', () => {
  it('counts the hours left until 00:00 UTC, rounded up', () => {
    expect(getValidationResetIn(Date.UTC(2026, 10, 14, 1, 16))).toEqual({ unit: 'hours', count: 23 })
    expect(getValidationResetIn(Date.UTC(2026, 10, 14, 0, 0))).toEqual({ unit: 'hours', count: 24 })
  })

  it('switches to minutes in the last hour', () => {
    expect(getValidationResetIn(Date.UTC(2026, 10, 14, 23, 0))).toEqual({ unit: 'minutes', count: 60 })
    expect(getValidationResetIn(Date.UTC(2026, 10, 14, 23, 59, 30))).toEqual({ unit: 'minutes', count: 1 })
  })
})

describe('hasChangesSinceVerdict', () => {
  const verdict = (items: { itemId: string; contentHash: string }[]): CollectionEvent => ({
    id: 'v1',
    collectionId: 'c1',
    type: 'review.automated_rejected',
    actor: 'validator',
    actorAddress: null,
    createdAt: 10,
    payload: { verdict: 'rejected', items: items.map(item => ({ ...item, passed: false, findings: [] })) }
  })

  it('finds nothing new while every item still has the content that was judged', () => {
    const events = [verdict([{ itemId: 'i1', contentHash: 'a' }])]
    expect(hasChangesSinceVerdict(events, [{ id: 'i1', currentContentHash: 'a' }])).toBe(false)
    expect(hasChangesSinceVerdict(events, [{ id: 'i1' }])).toBe(false)
    expect(hasChangesSinceVerdict([], [{ id: 'i1', currentContentHash: 'a' }])).toBe(false)
  })

  it('finds a change once an item was saved again or added after the verdict', () => {
    const events = [verdict([{ itemId: 'i1', contentHash: 'a' }])]
    expect(hasChangesSinceVerdict(events, [{ id: 'i1', currentContentHash: 'b' }])).toBe(true)
    expect(
      hasChangesSinceVerdict(events, [
        { id: 'i1', currentContentHash: 'a' },
        { id: 'i2', currentContentHash: 'c' }
      ])
    ).toBe(true)
  })
})

describe('hasChangesSinceVerdict across runs', () => {
  const run = (id: string, createdAt: number, items: { itemId: string; contentHash: string }[]): CollectionEvent => ({
    id,
    collectionId: 'c1',
    type: 'review.automated_rejected',
    actor: 'validator',
    actorAddress: null,
    createdAt,
    payload: { verdict: 'rejected', items: items.map(item => ({ ...item, passed: false, findings: [] })) }
  })

  it('judges an item by the newest run that saw it, not only by the latest one', () => {
    // The latest run only judged the updated item; the other one was judged by the first review.
    const events = [
      run('v2', 20, [{ itemId: 'i2', contentHash: 'b' }]),
      run('v1', 10, [{ itemId: 'i1', contentHash: 'a' }])
    ]
    const items = [
      { id: 'i1', currentContentHash: 'a' },
      { id: 'i2', currentContentHash: 'b' }
    ]
    expect(hasChangesSinceVerdict(events, items)).toBe(false)
    expect(hasChangesSinceVerdict(events, [items[0], { id: 'i2', currentContentHash: 'c' }])).toBe(true)
  })
})

describe('getCurrentVerdict', () => {
  const verdict: CollectionEvent = {
    id: 'v1',
    collectionId: 'c1',
    type: 'review.automated_rejected',
    actor: 'validator',
    actorAddress: null,
    createdAt: 10,
    payload: { verdict: 'rejected', items: [] }
  }

  it('reads the result of the current request only', () => {
    expect(getCurrentVerdict([verdict], { createdAt: 5 })?.outcome).toBe('rejected')
    expect(getCurrentVerdict([verdict], { createdAt: 15 })).toBeNull()
    expect(getCurrentVerdict([verdict], null)).toBeNull()
  })

  it('keeps the result the creator asked a curator to look past, but not one a curator already decided on', () => {
    const appeal = { ...verdict, id: 'a1', type: 'review.appeal_requested', actor: 'creator' as const, createdAt: 20 }
    const decision = { ...verdict, id: 'd1', type: 'review.rejected', actor: 'curator' as const, createdAt: 15 }
    expect(getCurrentVerdict([appeal, verdict], { createdAt: 20 })?.id).toBe('v1')
    expect(getCurrentVerdict([appeal, decision, verdict], { createdAt: 20 })).toBeNull()
  })
})

describe('getAutomatedIssuesByItem', () => {
  const finding: ValidationFinding = {
    rule: 'M-01',
    check: 'triangle-count',
    severity: 'error',
    message: 'Too many triangles.',
    bodyShape: 'male',
    where: 'male/hat.glb',
    docs: 'https://docs.example.com/wearables#triangles'
  }

  it("dresses the newest rejection's findings per failed item like the browser's checks", () => {
    const events = [
      event('review.automated_rejected', NOW, {
        verdict: 'rejected',
        items: [
          { itemId: 'i1', contentHash: 'h', passed: false, findings: [finding] },
          { itemId: 'i2', contentHash: 'h', passed: true, findings: [] },
          { itemId: 'i3', contentHash: 'h', passed: null, findings: [], unsupported: true }
        ]
      })
    ]
    const issues = getAutomatedIssuesByItem(events, [])
    expect([...issues.keys()]).toEqual(['i1'])
    expect(issues.get('i1')).toEqual([
      {
        code: 'M-01',
        severity: ValidationSeverity.ERROR,
        message: 'Too many triangles.',
        title: 'Triangle count',
        where: 'male/hat.glb',
        docs: 'https://docs.example.com/wearables#triangles',
        bodyShapes: [BodyShape.MALE]
      }
    ])
  })

  it("names a finding by its check's rule book title, and keeps a check the rule book lacks as it came", () => {
    const findings = [
      { ...finding, check: 'qr-code' },
      { ...finding, check: 'not-a-check' },
      { ...finding, check: undefined }
    ]
    const events = [
      event('review.automated_rejected', NOW, {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'h', passed: false, findings }]
      })
    ]
    expect(
      getAutomatedIssuesByItem(events, [])
        .get('i1')
        ?.map(issue => issue.title)
    ).toEqual(['QR codes', 'not-a-check', undefined])
  })

  it('shows nothing after a pass, without a verdict, or for items edited while the validator ran', () => {
    const rejected = { itemId: 'i1', contentHash: 'h', passed: false, findings: [finding] }
    expect(
      getAutomatedIssuesByItem([event('review.automated_passed', NOW, { verdict: 'passed', items: [] })], []).size
    ).toBe(0)
    expect(getAutomatedIssuesByItem([event('review.automated_started', NOW)], []).size).toBe(0)
    expect(
      getAutomatedIssuesByItem(
        [event('review.automated_rejected', NOW, { verdict: 'rejected', items: [rejected], staleItemIds: ['i1'] })],
        []
      ).size
    ).toBe(0)
  })

  it('drops the findings of an item saved since the run, and keeps them while its content is the one judged', () => {
    const rejected = [
      event('review.automated_rejected', NOW, {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'judged', passed: false, findings: [finding] }]
      })
    ]
    expect(getAutomatedIssuesByItem(rejected, [{ id: 'i1', currentContentHash: 'fixed' }]).size).toBe(0)
    expect(getAutomatedIssuesByItem(rejected, [{ id: 'i1', currentContentHash: 'judged' }]).size).toBe(1)
    expect(getAutomatedIssuesByItem(rejected, [{ id: 'i1', currentContentHash: undefined }]).size).toBe(1)
  })

  it('reads a malformed item without findings as having none', () => {
    const events = [
      event('review.automated_rejected', NOW, {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'h', passed: false } as unknown as ValidationItemResult]
      })
    ]
    expect(getAutomatedIssuesByItem(events, []).size).toBe(0)
  })

  it('drops the findings once a curator approves after the run, as on an appeal', () => {
    const events = [
      event('review.approved', NOW),
      event('review.appeal_requested', NOW - 1_000),
      event('review.automated_rejected', NOW - 2_000, {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'h', passed: false, findings: [finding] }]
      })
    ]
    expect(getAutomatedIssuesByItem(events, []).size).toBe(0)
  })

  it("keeps the findings when a curator confirms the validator's rejection: they still say what to fix", () => {
    const events = [
      event('review.rejected', NOW),
      event('review.automated_rejected', NOW - 2_000, {
        verdict: 'rejected',
        items: [{ itemId: 'i1', contentHash: 'h', passed: false, findings: [finding] }]
      })
    ]
    expect([...getAutomatedIssuesByItem(events, []).keys()]).toEqual(['i1'])
  })
})

describe('getLatestVerdict', () => {
  it('answers the newest verdict with its items, and null without one', () => {
    const items = [{ itemId: 'i1', contentHash: 'h', passed: false, findings: [] }]
    const events = [
      event('review.appeal_requested', NOW),
      event('review.automated_rejected', NOW - 1000, { verdict: 'rejected', items }),
      event('review.automated_passed', NOW - 2000, { verdict: 'passed', items: [] })
    ]
    const verdict = getLatestVerdict(events)
    expect(verdict?.payload.verdict).toBe('rejected')
    expect(getFailedItems(verdict!.payload)).toEqual(items)
    expect(getLatestVerdict([event('review.automated_started', NOW)])).toBeNull()
  })

  it('reads an item without findings as one with none, so every consumer can list them', () => {
    // A row as an older server wrote it: the item carries no findings list.
    const items = [{ itemId: 'i1', contentHash: 'h', passed: false }] as unknown as ValidationItemResult[]
    const verdict = getLatestVerdict([event('review.automated_rejected', NOW, { verdict: 'rejected', items })])
    expect(verdict?.payload.items[0].findings).toEqual([])
  })

  it('fills in the verdict from the event type when the payload lacks it', () => {
    expect(getLatestVerdict([event('review.automated_passed', NOW, { items: [] })])?.payload.verdict).toBe('passed')
  })

  it('keeps why a passed item needs a curator', () => {
    const needsCurator = { kind: 'doubted' as const, reason: 'The listing may show a real brand' }
    const items = [{ itemId: 'i1', contentHash: 'h', passed: true, findings: [], needsCurator }]
    const verdict = getLatestVerdict([event('review.automated_passed', NOW, { verdict: 'passed', items })])
    expect(verdict?.payload.items[0].needsCurator).toEqual(needsCurator)
  })
})

describe('getCuratorApproval', () => {
  const needsCurator = { kind: 'unjudged' as const, reason: 'no check listens to the sound' }
  const passed = (items: ValidationItemResult[] = []) =>
    event('review.automated_passed', NOW, { validationId: 'v1', verdict: 'passed', items })

  it("tells the server's refusal of this pass, not of another run", () => {
    const pass = passed()
    const declined = event('review.approval_declined', NOW + 1, { validationId: 'v1', reason: 'Daily limit reached' })
    expect(getCuratorApproval([declined, pass], pass)).toEqual({ declined: 'Daily limit reached', items: [] })
    const other = event('review.approval_declined', NOW + 1, { validationId: 'v0', reason: 'Daily limit reached' })
    expect(getCuratorApproval([other, pass], pass)).toBeNull()
  })

  it('lists the passed items the validator left to a curator', () => {
    const pass = passed([
      { itemId: 'i1', contentHash: 'h1', passed: true, findings: [], needsCurator },
      { itemId: 'i2', contentHash: 'h2', passed: true, findings: [] }
    ])
    expect(getCuratorApproval([pass], pass)?.items.map(item => item.itemId)).toEqual(['i1'])
  })

  it('says nothing about a pass the server may still approve, or about a rejection', () => {
    const pass = passed([{ itemId: 'i1', contentHash: 'h1', passed: true, findings: [] }])
    expect(getCuratorApproval([pass], pass)).toBeNull()
    const rejected = event('review.automated_rejected', NOW, { validationId: 'v1', items: [] })
    const declined = event('review.approval_declined', NOW + 1, { validationId: 'v1', reason: 'x' })
    expect(getCuratorApproval([declined, rejected], rejected)).toBeNull()
  })
})

describe('getCuratorReasons', () => {
  const items = [
    { id: 'i1', data: { category: 'dance' }, currentContentHash: 'h1' },
    { id: 'i2', data: { category: 'eyes' }, currentContentHash: 'h2' }
  ] as unknown as Item[]
  const result = (overrides: Partial<ValidationItemResult> = {}): ValidationItemResult => ({
    itemId: 'i1',
    contentHash: 'h1',
    passed: true,
    findings: [],
    curatorReasons: [{ code: 'emote-sound' }],
    ...overrides
  })
  const pass = (item: ValidationItemResult, payload: CollectionEvent['payload'] = {}) =>
    event('review.automated_passed', NOW, { verdict: 'passed', items: [item], ...payload })
  const codes = (...events: CollectionEvent[]) =>
    getCuratorReasons(events, items).map(check => [check.item.id, check.curatorReasons?.map(reason => reason.code)])

  it('lists the reasons of the passed items that have one', () => {
    expect(codes(pass(result()))).toEqual([['i1', ['emote-sound']]])
    expect(codes(pass(result({ curatorReasons: undefined })))).toEqual([])
  })

  it('leaves out a code it has no text for, and an extra file with no name', () => {
    const curatorReasons = [{ code: 'from-the-future' }, { code: 'extra-file' }, { code: 'extra-file', file: 'a.txt' }]
    expect(getCuratorReasons([pass(result({ curatorReasons }))], items)[0].curatorReasons).toEqual([
      { code: 'extra-file', file: 'a.txt' }
    ])
    expect(codes(pass(result({ curatorReasons: [{ code: 'from-the-future' }] })))).toEqual([])
  })

  it("never tells the committee's reason", () => {
    const needsCurator = { kind: 'doubted' as const, reason: 'a hidden picture' }
    expect(codes(pass(result({ curatorReasons: undefined, needsCurator })))).toEqual([])
  })

  it("shows the validator's own message for an image it could not scan", () => {
    const findings: ValidationFinding[] = [
      { rule: 'C-01', check: 'qr-code', severity: 'warning', message: 'Make it smaller.' },
      { rule: 'V-05', check: 'thumbnail-honesty', severity: 'warning', message: 'The model said so.' }
    ]
    const [check] = getCuratorReasons([pass(result({ findings, curatorReasons: [{ code: 'qr-code' }] }))], items)
    expect(check.issues.map(issue => issue.message)).toEqual(['Make it smaller.'])
    expect(check.curatorReasons).toEqual([])
  })

  it('leaves out an item edited during the run or since', () => {
    expect(codes(pass(result(), { staleItemIds: ['i1'] }))).toEqual([])
    expect(codes(pass(result({ contentHash: 'older' })))).toEqual([])
  })

  it('says nothing of a rejection or of a run that only informs the curators', () => {
    expect(codes(event('review.automated_rejected', NOW, { items: [result()] }))).toEqual([])
    expect(codes(pass(result(), { informational: true }))).toEqual([])
  })

  it('stops once a curator decided or another run started, but not for a comment', () => {
    for (const type of ['review.approved', 'review.rejected', 'review.automated_started']) {
      expect(codes(event(type, NOW + 1), pass(result()))).toEqual([])
    }
    expect(codes(event('review.comment', NOW + 1), pass(result()))).toEqual([['i1', ['emote-sound']]])
  })

  it('knows facial features from the item the validator could not check', () => {
    const unsupported = (itemId: string, contentHash: string) =>
      event('review.human_required', NOW, {
        reason: 'unsupported_items',
        items: [{ itemId, contentHash, passed: null, unsupported: true, findings: [] }]
      })
    expect(codes(unsupported('i2', 'h2'))).toEqual([['i2', ['facial-feature']]])
    expect(codes(unsupported('i1', 'h1'))).toEqual([])
    const informed = unsupported('i2', 'h2')
    expect(codes(informed, event('review.automated_started', NOW - 1, { informational: true }))).toEqual([])
  })
})

describe('latest-event flags', () => {
  it('knows when a validation is running and when an appeal is open', () => {
    expect(isValidationInProgress([event('review.assigned', NOW), event('review.automated_started', NOW - 1)])).toBe(
      true
    )
    expect(isValidationInProgress([event('review.automated_rejected', NOW)])).toBe(false)
    expect(hasOpenAppeal([event('review.appeal_requested', NOW)])).toBe(true)
    expect(hasOpenAppeal([])).toBe(false)
  })

  it('keeps a verdict pending through a validator error and an assignment, until it lands', () => {
    expect(isValidationInProgress([event('review.assigned', NOW), event('review.automated_error', NOW - 1)])).toBe(true)
    expect(isValidationInProgress([event('review.automated_started', NOW)])).toBe(true)
    expect(
      isValidationInProgress([event('review.automated_rejected', NOW), event('review.automated_started', NOW - 1)])
    ).toBe(false)
  })

  it('stops waiting once the server gave up on the request', () => {
    for (const reason of ['sweep_exhausted', 'too_large']) {
      const gaveUp = event('review.automated_error', NOW, { reason, validationId: 'v1' })
      expect(isFinalValidationError(gaveUp)).toBe(true)
      expect(isValidationInProgress([event('review.assigned', NOW), gaveUp])).toBe(false)
    }
    const validatorError = event('review.human_required', NOW, { reason: 'validator_error' })
    expect(isFinalValidationError(validatorError)).toBe(true)
    expect(isFinalValidationError(event('review.human_required', NOW, { reason: 'third_party' }))).toBe(false)
    expect(isFinalValidationError(event('review.automated_error', NOW, { verdict: 'error', retryable: true }))).toBe(
      false
    )
  })
})

describe('informational runs', () => {
  const start = (createdAt: number) => event('review.automated_started', createdAt, { informational: true })
  const rejection = (createdAt: number) =>
    event('review.automated_rejected', createdAt, {
      informational: true,
      verdict: 'rejected',
      items: [
        {
          itemId: 'i1',
          contentHash: 'h1',
          passed: false,
          findings: [{ rule: 'M-01', severity: 'error', message: 'Too many' }]
        }
      ]
    })

  it('are in progress until their own outcome, without holding the review', () => {
    expect(isInformationalRunInProgress([start(1)])).toBe(true)
    expect(isValidationInProgress([start(1)])).toBe(false)
    expect(isInformationalRunInProgress([event('review.automated_error', 2, { retryable: true }), start(1)])).toBe(true)
    expect(isInformationalRunInProgress([rejection(2), start(1)])).toBe(false)
    expect(isInformationalRunInProgress([event('review.rejected', 2), start(1)])).toBe(false)
    expect(isInformationalRunInProgress([event('review.automated_started', 1)])).toBe(false)
  })

  it('are told by the mark on any of their events, even when a curator rejected the collection mid-run', () => {
    const appeal = event('review.appeal_requested', 3)
    const midRun = [appeal, event('review.rejected', 2), event('review.automated_started', 1)]
    const error = event('review.automated_error', 4, { informational: true, retryable: true })
    expect(latestStageEvent([error, ...midRun])).toBe(appeal)
    expect(isInformationalRunInProgress([error, ...midRun])).toBe(true)
    const handoff = event('review.human_required', 2, { reason: 'validator_error' })
    expect(latestStageEvent([handoff, start(1)])).toBeUndefined()
  })

  it("are the curators' to read, never the verdict a creator has to fix", () => {
    const timeline = [rejection(3), start(2), event('review.appeal_requested', 1)]
    expect(getCurrentVerdict(timeline, { createdAt: 1 })?.outcome).toBe('rejected')
    expect(getLatestVerdict(timeline)).toBeNull()
    expect(getAutomatedIssuesByItem(timeline, [{ id: 'i1', currentContentHash: 'h1' }]).size).toBe(0)
  })
})

describe('isServerWorking', () => {
  it('waits for every outcome the server writes by itself', () => {
    expect(isServerWorking([event('review.automated_started', NOW)], NOW)).toBe(true)
    expect(isServerWorking([event('review.automated_started', NOW, { informational: true })], NOW)).toBe(true)
    expect(isServerWorking([event('review.approval_requested', NOW - 3_600_000)], NOW)).toBe(true)
    expect(isServerWorking([event('review.approved', NOW)], NOW)).toBe(false)
    expect(isServerWorking([event('review.human_required', NOW, { reason: 'approval_failed' })], NOW)).toBe(false)
  })

  it('gives a pass a moment to turn into an automatic approval, then leaves it with the curators', () => {
    const passed = event('review.automated_passed', NOW)
    expect(isServerWorking([passed], NOW + 60_000)).toBe(true)
    expect(isServerWorking([passed], NOW + 3_600_000)).toBe(false)
  })

  it('stops waiting once the pass is known to be left to a curator', () => {
    const passed = event('review.automated_passed', NOW, { validationId: 'v1', verdict: 'passed', items: [] })
    const declined = event('review.approval_declined', NOW + 1000, { validationId: 'v1', reason: 'Daily limit' })
    expect(isServerWorking([declined, passed], NOW + 60_000)).toBe(false)
    const doubted = event('review.automated_passed', NOW, {
      validationId: 'v2',
      verdict: 'passed',
      items: [
        {
          itemId: 'i1',
          contentHash: 'h',
          passed: true,
          findings: [],
          needsCurator: { kind: 'doubted', reason: 'The AI asked for a curator' }
        }
      ]
    })
    expect(isServerWorking([doubted], NOW + 60_000)).toBe(false)
  })

  it("doesn't take a refusal for a stage", () => {
    const passed = event('review.automated_passed', NOW, { validationId: 'v1', verdict: 'passed', items: [] })
    const declined = event('review.approval_declined', NOW + 1000, { validationId: 'v1', reason: 'Daily limit' })
    expect(latestStageEvent([declined, passed])?.type).toBe('review.automated_passed')
  })
})

describe('mergeBodyShapeFindings', () => {
  const finding = { rule: 'M-01', check: 'triangles', severity: 'error' as const, message: 'Too many triangles' }

  it('merges the same finding on both body shapes into one row', () => {
    expect(
      mergeBodyShapeFindings<ValidationFinding>([
        { ...finding, where: 'male/hat.glb', bodyShape: 'male', measured: 1940, limit: 1500 },
        { ...finding, where: 'female/hat.glb', bodyShape: 'female', measured: 1940, limit: 1500 },
        { rule: 'S-05', severity: 'warning', message: 'Large file' }
      ])
    ).toEqual([
      { ...finding, where: 'hat.glb', measured: 1940, limit: 1500, bodyShapes: ['male', 'female'] },
      { rule: 'S-05', severity: 'warning', message: 'Large file', where: undefined, bodyShapes: [] }
    ])
  })

  it('keeps findings apart when their measures differ', () => {
    const rows = mergeBodyShapeFindings<ValidationFinding>([
      { ...finding, where: '"male/hat.glb" › Albedo', bodyShape: 'male', measured: 1940 },
      { ...finding, where: '"female/hat.glb" › Albedo', bodyShape: 'female', measured: 2100 }
    ])
    expect(rows.map(row => [row.where, row.bodyShapes])).toEqual([
      ['"hat.glb" › Albedo', ['male']],
      ['"hat.glb" › Albedo', ['female']]
    ])
  })
})

describe('review conversation', () => {
  const comment = (actor: CollectionEvent['actor'], createdAt: number, message = 'hi'): CollectionEvent => ({
    ...event('review.comment', createdAt, { message }),
    actor,
    actorAddress: '0xabc'
  })

  it('expects an answer from the side that did not write the newest comment', () => {
    expect(getAwaitedReply([comment('curator', NOW)])).toBe('creator')
    expect(getAwaitedReply([comment('creator', NOW), comment('curator', NOW - 1)])).toBe('curator')
    expect(getAwaitedReply([])).toBeNull()
  })

  it('takes new changes, an appeal or a decision after a comment as its answer', () => {
    for (const type of ['changes.submitted', 'review.appeal_requested', 'review.rejected', 'review.approved']) {
      expect(getAwaitedReply([event(type, NOW), comment('curator', NOW - 1)])).toBeNull()
    }
  })

  it('still expects the answer after an assignment or an automated run', () => {
    const events = [
      event('review.assigned', NOW),
      event('review.automated_started', NOW - 1),
      comment('curator', NOW - 2)
    ]
    expect(getAwaitedReply(events)).toBe('creator')
  })

  it('hands the creator the curator comment waiting for them, and nothing once answered', () => {
    const waiting = comment('curator', NOW, 'Is the tail meant to be a tiara?')
    expect(getUnansweredComment([waiting], 'creator')?.payload.message).toBe('Is the tail meant to be a tiara?')
    expect(getUnansweredComment([waiting], 'curator')).toBeNull()
    expect(getUnansweredComment([comment('creator', NOW + 1), waiting], 'creator')).toBeNull()
  })

  it('keeps an appeal open and a review running while people comment on it', () => {
    expect(hasOpenAppeal([comment('curator', NOW), event('review.appeal_requested', NOW - 1)])).toBe(true)
    expect(isValidationInProgress([comment('creator', NOW), event('review.automated_started', NOW - 1)])).toBe(true)
  })
})
