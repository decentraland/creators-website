import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TranslationProvider } from '~/intl'
import { ValidationSeverity } from '~/lib/validation'
import { ItemValidationCard } from './ItemValidationCard'

vi.mock('~/lib/validation/checkTitles', () => ({
  loadCheckTitles: () => Promise.resolve({ 'qr-code': 'QR codes' })
}))

const issue = { code: 'C-01', severity: ValidationSeverity.ERROR, message: 'The texture contains a QR code.' }

describe('ItemValidationCard', () => {
  it("shows the check's title for a finding that names its check by id", async () => {
    render(<ItemValidationCard issues={[{ ...issue, title: 'qr-code' }]} />, { wrapper: TranslationProvider })
    expect(await screen.findByText('QR codes')).toBeInTheDocument()
    expect(screen.queryByText('qr-code')).not.toBeInTheDocument()
  })

  it('keeps a title the rule book does not know as it came', async () => {
    render(<ItemValidationCard issues={[{ ...issue, title: 'Thumbnail' }]} />, { wrapper: TranslationProvider })
    expect(await screen.findByText('Thumbnail')).toBeInTheDocument()
  })
})
