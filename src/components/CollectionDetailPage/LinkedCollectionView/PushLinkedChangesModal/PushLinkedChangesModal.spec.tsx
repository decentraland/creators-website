import { describe, it, expect, vi, beforeEach } from 'vitest'
import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TranslationProvider } from '~/intl'
import { type Session } from '~/lib/auth'
import { type Collection } from '~/lib/collections'
import { rememberCreatorEmail } from '~/lib/creatorEmail'
import { type Item } from '~/lib/items'
import { PushLinkedChangesModal } from './PushLinkedChangesModal'

const pushMutate = vi.fn()
let profileEmail: string | undefined
let profileLoading = false

vi.mock('~/hooks/useLinkedPublish', () => ({
  usePushLinkedChanges: () => ({ mutate: pushMutate, isPending: false, isError: false })
}))
vi.mock('~/hooks/useProfile', () => ({
  useProfile: () => ({ data: profileLoading ? undefined : { email: profileEmail }, isLoading: profileLoading })
}))

const ADDRESS = '0x00000000000000000000000000000000000000aa'
const collection = { id: 'c1', name: 'Brand Hats' } as Collection
const items = [{ id: 'i1', name: 'Gold Hat' } as Item]
const wrapper = ({ children }: { children: ReactNode }) => <TranslationProvider>{children}</TranslationProvider>

const modal = () => (
  <PushLinkedChangesModal
    collection={collection}
    session={{ address: ADDRESS } as Session}
    items={items}
    onClose={vi.fn()}
    onPushed={vi.fn()}
  />
)

function renderModal() {
  return render(modal(), { wrapper })
}

describe('PushLinkedChangesModal', () => {
  beforeEach(() => {
    localStorage.clear()
    pushMutate.mockReset()
    profileEmail = undefined
    profileLoading = false
  })

  it('sends with the remembered email from the confirmation alone, stating the terms it accepts', async () => {
    rememberCreatorEmail(ADDRESS, 'jane.doe@example.com')
    renderModal()

    expect(screen.getByTestId('push-linked-email-notice')).toHaveTextContent('jane.doe@example.com')
    expect(screen.getByTestId('push-linked-terms-notice')).toHaveTextContent(/Terms of Use/)
    await userEvent.click(screen.getByTestId('push-linked-submit'))

    expect(screen.queryByTestId('push-linked-email')).not.toBeInTheDocument()
    expect(pushMutate).toHaveBeenCalledWith(
      expect.objectContaining({ items, email: 'jane.doe@example.com' }),
      expect.anything()
    )
  })

  it('takes the profile email when none was given on this device', async () => {
    profileEmail = 'john.doe@example.com'
    renderModal()
    await userEvent.click(screen.getByTestId('push-linked-submit'))

    expect(pushMutate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'john.doe@example.com' }),
      expect.anything()
    )
  })

  it('asks for the email and the terms when no email is known', async () => {
    renderModal()
    expect(screen.queryByTestId('push-linked-terms-notice')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('push-linked-continue'))

    await userEvent.type(screen.getByTestId('push-linked-email'), 'jane.doe@example.com')
    expect(screen.getByTestId('push-linked-submit')).toBeDisabled()
    await userEvent.click(screen.getByTestId('push-linked-terms-accept'))
    await userEvent.click(screen.getByTestId('push-linked-submit'))

    expect(pushMutate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'jane.doe@example.com' }),
      expect.anything()
    )
  })

  it('shows the email form when sending with the known email fails, so it can be corrected', async () => {
    rememberCreatorEmail(ADDRESS, 'jane.doe@example.com')
    pushMutate.mockImplementation((_variables, options: { onError: () => void }) => options.onError())
    renderModal()
    await userEvent.click(screen.getByTestId('push-linked-submit'))

    expect(screen.getByTestId('push-linked-email')).toHaveValue('jane.doe@example.com')
  })

  it('waits for the profile before choosing between asking for the email and sending', async () => {
    profileEmail = 'john.doe@example.com'
    profileLoading = true
    const { rerender } = renderModal()
    expect(screen.getByTestId('push-linked-continue')).toBeDisabled()

    profileLoading = false
    rerender(modal())
    expect(screen.getByTestId('push-linked-email-notice')).toHaveTextContent('john.doe@example.com')
    await userEvent.click(screen.getByTestId('push-linked-submit'))
    expect(pushMutate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'john.doe@example.com' }),
      expect.anything()
    )
  })
})
