import { type Translate } from '~/intl'

/** What a curator reads when the Catalyst rate-limits the uploads, with the announced wait rounded up so nobody retries too early. */
export function rateLimitMessage(t: Translate, retryAfterSeconds: number | null): string {
  if (retryAfterSeconds === null) return t('approval_flow.error.rate_limited')
  const minutes = Math.ceil(retryAfterSeconds / 60)
  const time =
    minutes < 60
      ? t('review_flow.limit.reset_minutes', { count: minutes })
      : t('review_flow.limit.reset_hours', { count: Math.ceil(minutes / 60) })
  return t('approval_flow.error.rate_limited_wait', { time })
}
