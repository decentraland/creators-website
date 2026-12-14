import { isValidEmail } from './email'

const STORAGE_PREFIX = 'creator-email:'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The email this wallet last gave with an accepted ToS on this device, if any. */
export function loadCreatorEmail(address: string): string | null {
  try {
    const stored = storage()
      ?.getItem(STORAGE_PREFIX + address.toLowerCase())
      ?.trim()
    return stored && isValidEmail(stored) ? stored : null
  } catch {
    return null
  }
}

/** Best effort: with storage blocked, the next send asks again. */
export function rememberCreatorEmail(address: string, email: string): void {
  const trimmed = email.trim()
  if (!isValidEmail(trimmed)) return
  try {
    storage()?.setItem(STORAGE_PREFIX + address.toLowerCase(), trimmed)
  } catch {
    // Private windows may refuse writes.
  }
}
