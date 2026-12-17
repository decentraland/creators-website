// Kept apart from lib/collections so the app-wide error reporter (lib/queryClient, on the first load) can use it
// without pulling the collections module into the overview's bundle.

// The exact error string builder-server answers when the (globally unique, case-insensitive)
// collection name is taken — the legacy front end string-matches it too.
export const NAME_ALREADY_IN_USE_ERROR = 'Name already in use'

/** builder-server refused the name because another collection has it: the name modals ask for another one. */
export function isNameTakenError(error: unknown): error is Error {
  return error instanceof Error && error.message === NAME_ALREADY_IN_USE_ERROR
}
