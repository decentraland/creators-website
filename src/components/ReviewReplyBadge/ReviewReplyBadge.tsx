import { useMemo } from 'react'
import { ChatBubbleOutlineIcon as CommentIcon } from '~/components/Icons'
import { Tooltip } from '~/components/Tooltip'
import { useTranslation } from '~/intl'
import { useRecentCollectionEvents } from '~/hooks/useCollectionEvents'
import {
  CollectionDisplayStatus,
  canManageCollectionItems,
  getCollectionDisplayStatus,
  type Collection
} from '~/lib/collections'
import { getAwaitedReply } from '~/lib/events'
import { cx } from '~/lib/cx'
import styles from './ReviewReplyBadge.module.css'

/** Collections whose review is still open: the only ones worth a timeline request per list row. */
const IN_REVIEW: CollectionDisplayStatus[] = [CollectionDisplayStatus.UNDER_REVIEW, CollectionDisplayStatus.REJECTED]

type Props = { collection: Collection; address: string | undefined; className?: string }

/** Marks a collection in the creator's lists when a curator's comment is waiting for an answer. */
export function ReviewReplyBadge({ collection, address, className }: Props) {
  const { t } = useTranslation()
  // Minters can't read the timeline (builder-server answers 401), so only the collection's managers ask.
  const inReview =
    IN_REVIEW.includes(getCollectionDisplayStatus(collection)) && canManageCollectionItems(collection, address)
  const recent = useRecentCollectionEvents(address, collection.id, inReview)
  const awaited = useMemo(() => !!recent.data && getAwaitedReply(recent.data) === 'creator', [recent.data])
  if (!awaited) return null
  const label = t('review_flow.curator_replied')
  return (
    <Tooltip content={label} asChild testId="review-reply-badge-tooltip">
      <span className={cx(styles.badge, className)} role="img" aria-label={label} data-testid="review-reply-badge">
        <CommentIcon fontSize="small" aria-hidden />
      </span>
    </Tooltip>
  )
}
