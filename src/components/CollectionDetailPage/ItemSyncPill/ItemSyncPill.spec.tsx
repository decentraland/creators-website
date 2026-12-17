import { describe, it, expect } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TranslationProvider } from '~/intl'
import { LinkedItemStatus } from '~/lib/linkedItemStatus'
import { ItemSyncPill } from './ItemSyncPill'

const wrapper = ({ children }: { children: ReactNode }) => <TranslationProvider>{children}</TranslationProvider>

describe('ItemSyncPill for linked items', () => {
  it.each([
    [LinkedItemStatus.REJECTED, 'Needs fixes', 'rejected'],
    [LinkedItemStatus.READY_TO_PUSH, 'Modified', 'modified'],
    [LinkedItemStatus.UNDER_REVIEW, 'Under review', 'under_review'],
    [LinkedItemStatus.PUBLISHED, 'Published', 'published'],
    [LinkedItemStatus.READY_TO_PUBLISH, 'Ready to publish', 'modified'],
    [LinkedItemStatus.PENDING_MAPPING, 'Pending mapping', 'under_review']
  ])('reads %s with the standard label and colors where they pair', (status, label, tone) => {
    render(<ItemSyncPill linkedStatus={status} />, { wrapper })
    const pill = screen.getByTestId('linked-item-status')
    expect(pill).toHaveTextContent(label)
    expect(pill).toHaveAttribute('data-status', status)
    expect(pill).toHaveAttribute('data-tone', tone)
  })

  it('explains every status but published in a hint', async () => {
    const { unmount } = render(<ItemSyncPill linkedStatus={LinkedItemStatus.REJECTED} />, { wrapper })
    await userEvent.hover(screen.getByTestId('linked-item-status-hint-trigger'))
    expect(await screen.findByTestId('linked-item-status-hint')).toHaveTextContent(/requested fixes/)
    unmount()

    render(<ItemSyncPill linkedStatus={LinkedItemStatus.PUBLISHED} />, { wrapper })
    expect(screen.queryByTestId('linked-item-status-hint-trigger')).not.toBeInTheDocument()
  })
})
