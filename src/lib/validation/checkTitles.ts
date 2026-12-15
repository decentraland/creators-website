// The rule book's name for each check ("triangle-count" → "Triangle count"), for findings that carry only the id.

/** Every check's title, keyed by check id. */
export function titlesOf(checks: unknown): Record<string, string> {
  const titles: Record<string, string> = {}
  for (const [check, definition] of Object.entries(checks as Record<string, { title?: string } | undefined>)) {
    if (definition?.title) titles[check] = definition.title
  }
  return titles
}

let titles: Promise<Record<string, string>> | null = null

/** Loads the rule book once and gives its titles; a failed load is retried on the next call. */
export function loadCheckTitles(): Promise<Record<string, string>> {
  titles ??= import('@dcl-regenesislabs/wearable-validator')
    .then(({ checks }) => titlesOf(checks))
    .catch((error: unknown) => {
      titles = null
      throw error
    })
  return titles
}
