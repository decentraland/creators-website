import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCreatorEmail, rememberCreatorEmail } from './creatorEmail'

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('creator email memory', () => {
  it('remembers the email per wallet, whatever the address casing', () => {
    rememberCreatorEmail('0xABC', ' jane.doe@example.com ')

    expect(loadCreatorEmail('0xabc')).toBe('jane.doe@example.com')
    expect(loadCreatorEmail('0xdef')).toBeNull()
  })

  it('keeps the latest email given', () => {
    rememberCreatorEmail('0xabc', 'jane.doe@example.com')
    rememberCreatorEmail('0xabc', 'john.doe@example.com')

    expect(loadCreatorEmail('0xabc')).toBe('john.doe@example.com')
  })

  it('never remembers or returns an invalid email', () => {
    rememberCreatorEmail('0xabc', 'not an email')
    expect(loadCreatorEmail('0xabc')).toBeNull()

    localStorage.setItem('creator-email:0xabc', 'broken@')
    expect(loadCreatorEmail('0xabc')).toBeNull()
  })

  it('asks again when storage is unavailable instead of failing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })

    expect(() => rememberCreatorEmail('0xabc', 'jane.doe@example.com')).not.toThrow()
    expect(loadCreatorEmail('0xabc')).toBeNull()
  })
})
