import { useTranslation } from '~/intl'
import { ItemRowStatus } from '~/lib/itemSync'
import { LinkedItemStatus } from '~/lib/linkedItemStatus'
import { InfoTooltip } from '~/components/Tooltip'
import styles from './ItemSyncPill.module.css'

type Props = { status: ItemRowStatus } | { linkedStatus: LinkedItemStatus }

type Pill = { tone: string; label: string; hint: string | null }

// Linked statuses that pair with a standard one read like it; the rest keep their own label.
const LINKED_PILLS: Record<LinkedItemStatus, Omit<Pill, 'hint'>> = {
  [LinkedItemStatus.PUBLISHED]: { tone: 'published', label: 'collection_detail_page.item_status.published' },
  [LinkedItemStatus.UNDER_REVIEW]: { tone: 'under_review', label: 'collection_detail_page.item_status.under_review' },
  [LinkedItemStatus.REJECTED]: { tone: 'rejected', label: 'collection_detail_page.item_status.rejected' },
  [LinkedItemStatus.READY_TO_PUSH]: { tone: 'modified', label: 'collection_detail_page.item_status.modified' },
  [LinkedItemStatus.READY_TO_PUBLISH]: { tone: 'modified', label: 'linked_collection.item_status.ready_to_publish' },
  [LinkedItemStatus.PENDING_MAPPING]: { tone: 'under_review', label: 'linked_collection.item_status.pending_mapping' },
  [LinkedItemStatus.PENDING_MIGRATION]: {
    tone: 'under_review',
    label: 'linked_collection.item_status.pending_migration'
  }
}

function getPill(props: Props): Pill & { status: string } {
  if ('linkedStatus' in props) {
    const status = props.linkedStatus
    const hint = status === LinkedItemStatus.PUBLISHED ? null : `linked_collection.item_status.${status}_hint`
    return { status, hint, ...LINKED_PILLS[status] }
  }
  const { status } = props
  return {
    status,
    tone: status === ItemRowStatus.MISSING ? 'rejected' : status,
    label: `collection_detail_page.item_status.${status}`,
    hint: status === ItemRowStatus.PUBLISHED ? null : `collection_detail_page.item_status.${status}_hint`
  }
}

/** An item row's Status pill, standard or linked; every state but "published" explains itself in an (i) tooltip. */
export function ItemSyncPill(props: Props) {
  const { t } = useTranslation()
  const linked = 'linkedStatus' in props
  const { status, tone, label, hint } = getPill(props)
  const testId = linked ? 'linked-item-status' : 'item-sync-status'
  return (
    <span className={styles.pill} data-testid={testId} data-status={status} data-tone={tone}>
      {t(label)}
      {hint && <InfoTooltip content={t(hint)} testId={`${testId}-hint`} />}
    </span>
  )
}
