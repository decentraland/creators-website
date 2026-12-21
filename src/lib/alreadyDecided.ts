// Kept apart from lib/builder so the app-wide error reporter (lib/queryClient, on the first load) can use it
// without pulling the builder-server client into the overview's bundle.

/** builder-server refused the rejection: the request was decided meanwhile (approved automatically on a stale screen). */
export class AlreadyDecidedError extends Error {
  constructor() {
    super('The review request was already decided')
    this.name = 'AlreadyDecidedError'
  }
}
