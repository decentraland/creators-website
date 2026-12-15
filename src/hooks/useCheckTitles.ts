import { useEffect, useState } from 'react'
import { loadCheckTitles } from '~/lib/validation/checkTitles'

/**
 * The rule book's check titles by id once loaded, else none. An automated review names its checks by id; without
 * the titles (still loading, or the load failed) the id is what shows.
 */
export function useCheckTitles(enabled = true): Record<string, string> {
  const [titles, setTitles] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    loadCheckTitles().then(
      loaded => !cancelled && setTitles(loaded),
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [enabled])
  return titles
}
