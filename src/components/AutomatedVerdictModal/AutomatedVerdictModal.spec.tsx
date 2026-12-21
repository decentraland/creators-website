import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { TranslationProvider } from '~/intl'
import { type CuratorVerdict, type ValidationItemResult } from '~/lib/events'
import { AutomatedVerdictModal } from './AutomatedVerdictModal'

const passed = (itemId: string, needsCurator?: ValidationItemResult['needsCurator']): ValidationItemResult => ({
  itemId,
  contentHash: `h-${itemId}`,
  passed: true,
  findings: [],
  ...(needsCurator && { needsCurator })
})

function verdictOf(items: ValidationItemResult[]): CuratorVerdict {
  return {
    id: 'e1',
    collectionId: 'c1',
    type: 'review.automated_passed',
    actor: 'validator',
    actorAddress: null,
    createdAt: Date.now(),
    outcome: 'passed',
    payload: { validationId: 'v1', verdict: 'passed', items }
  }
}

function renderModal(items: ValidationItemResult[], declined?: string) {
  render(
    <TranslationProvider>
      <AutomatedVerdictModal verdict={verdictOf(items)} declined={declined} items={[]} onClose={vi.fn()} />
    </TranslationProvider>
  )
}

describe('AutomatedVerdictModal', () => {
  it('lists the passes a curator approves in their own open group, labeled by kind, above the passes', () => {
    renderModal([
      passed('a'),
      passed('b', { kind: 'unjudged', reason: 'no check listens to the sound' }),
      passed('c', { kind: 'doubted', reason: 'The listing may show a real brand' }),
      passed('d', { kind: 'incomplete', reason: 'renders ran out of time' })
    ])
    const group = screen.getByTestId('automated-verdict-curator')
    expect(group).toHaveAttribute('open')
    expect(group).toHaveTextContent('Needs a curator (3)')
    expect(within(group).getByTestId('automated-verdict-items-b-needs-curator')).toHaveTextContent(
      'Not covered by the automated reviewno check listens to the sound'
    )
    expect(within(group).getByTestId('automated-verdict-items-c-needs-curator')).toHaveTextContent(
      'The validator asked for a curator'
    )
    const incomplete = within(group).getByTestId('automated-verdict-items-d-needs-curator')
    expect(incomplete).toHaveTextContent('The approval check did not finish')
    expect(incomplete).not.toHaveTextContent('renders ran out of time')
    expect(group.compareDocumentPosition(screen.getByTestId('automated-verdict-passed'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    expect(screen.getByTestId('automated-verdict-headline')).toHaveAttribute('data-outcome', 'passed_curator')
    expect(screen.getByTestId('automated-verdict-headline')).toHaveTextContent('Passed · a curator approves it')
  })

  it("tells the server's refusal on the banner", () => {
    renderModal([passed('a')], 'The daily limit of automatic approvals was reached')
    expect(screen.getByTestId('automated-verdict-headline')).toHaveTextContent('Passed · a curator approves it')
    expect(screen.getByTestId('automated-verdict-declined')).toHaveTextContent(
      'The daily limit of automatic approvals was reached'
    )
  })

  it('labels a kind it does not know yet generically', () => {
    renderModal([passed('a', { kind: 'newer' as never, reason: 'something new' })])
    expect(screen.getByTestId('automated-verdict-items-a-needs-curator')).toHaveTextContent(
      'Needs a curatorsomething new'
    )
  })

  it('reads a plain pass as passed', () => {
    renderModal([passed('a'), passed('b')])
    expect(screen.getByTestId('automated-verdict-headline')).toHaveAttribute('data-outcome', 'passed')
    expect(screen.queryByTestId('automated-verdict-curator')).toBeNull()
    expect(screen.queryByTestId('automated-verdict-declined')).toBeNull()
  })
})
