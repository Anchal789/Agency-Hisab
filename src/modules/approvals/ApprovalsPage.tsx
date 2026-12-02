import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { EmptyState } from '@/components/common/EmptyState'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { DataTable, type DataColumn } from '@/components/tables/DataTable'
import { Button } from '@/components/ui/button'
import { callableErrorMessage } from '@/services/errors'
import {
  listPendingFinancialApprovals,
  type PendingApprovalListItem,
} from '@/services/api/finance-approvals'

function formatSubmittedAt(value: unknown, language: string): string {
  if (!value) return '—'
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN')
    } catch {
      return '—'
    }
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN')
    }
  }
  return '—'
}

function TypeBadge({ type }: { type: string }) {
  const { t } = useTranslation()
  const label = t(`approvals.typeLabel.${type}`, { defaultValue: type })
  const tone = type === 'customer_credit_application' ? 'info' : 'neutral'
  return <StatusBadge tone={tone}>{label}</StatusBadge>
}

function ApprovalCard({ row, language }: { row: PendingApprovalListItem; language: 'en' | 'hi' }) {
  const { t, i18n } = useTranslation()
  return (
    <article
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
      data-testid={`approvals-card-${row.transactionId}`}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <TypeBadge type={row.type} />
        <StatusBadge tone="warning">{t('approvals.statusPending')}</StatusBadge>
      </div>
      <p className="font-medium">{row.customerName || '—'}</p>
      <p className="font-mono text-xs text-muted-foreground">{row.consumerNumber || '—'}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t('approvals.amount')}</dt>
          <dd className="tabular-nums font-medium">{formatPaise(row.amountPaise, language)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('approvals.businessDate')}</dt>
          <dd>{formatBusinessDate(row.businessDate, i18n.language)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('approvals.submittedAt')}</dt>
          <dd>{formatSubmittedAt(row.submittedAt, language)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('approvals.submittedBy')}</dt>
          <dd className="truncate font-mono text-xs">{row.submittedBy || '—'}</dd>
        </div>
      </dl>
      {row.note || row.reference ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {row.note || row.reference}
        </p>
      ) : null}
      {row.lastAttempt?.message ? (
        <p className="mt-2 text-xs text-amber-800">{row.lastAttempt.message}</p>
      ) : null}
      <div className="mt-4">
        <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
          <Link to={`/approvals/${row.transactionId}`}>{t('approvals.review')}</Link>
        </Button>
      </div>
    </article>
  )
}

export function ApprovalsPage() {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'

  const listQuery = useInfiniteQuery({
    queryKey: ['pending-financial-approvals'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => listPendingFinancialApprovals({ cursor: pageParam, limit: 25 }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  })

  const items = useMemo(() => listQuery.data?.pages.flatMap((page) => page.items) ?? [], [listQuery.data])

  const columns = useMemo<Array<DataColumn<PendingApprovalListItem>>>(
    () => [
      {
        id: 'type',
        header: t('approvals.type'),
        cell: (row) => <TypeBadge type={row.type} />,
      },
      {
        id: 'customer',
        header: t('approvals.customer'),
        cell: (row) => (
          <div>
            <p className="font-medium">{row.customerName || '—'}</p>
            <p className="font-mono text-xs text-muted-foreground">{row.consumerNumber || '—'}</p>
          </div>
        ),
      },
      {
        id: 'amount',
        header: t('approvals.amount'),
        cell: (row) => <span className="tabular-nums font-medium">{formatPaise(row.amountPaise, language)}</span>,
      },
      {
        id: 'businessDate',
        header: t('approvals.businessDate'),
        cell: (row) => formatBusinessDate(row.businessDate, i18n.language),
      },
      {
        id: 'submitted',
        header: t('approvals.submittedAt'),
        cell: (row) => formatSubmittedAt(row.submittedAt, language),
      },
      {
        id: 'submittedBy',
        header: t('approvals.submittedBy'),
        cell: (row) => <span className="font-mono text-xs">{row.submittedBy || '—'}</span>,
      },
      {
        id: 'note',
        header: t('approvals.note'),
        cell: (row) => <span className="max-w-[12rem] truncate text-sm">{row.note || row.reference || '—'}</span>,
      },
      {
        id: 'status',
        header: t('approvals.status'),
        cell: (row) => (
          <div className="space-y-1">
            <StatusBadge tone="warning">{t('approvals.statusPending')}</StatusBadge>
            {row.lastAttempt?.message ? (
              <p className="max-w-[14rem] text-xs text-amber-800">{row.lastAttempt.message}</p>
            ) : null}
          </div>
        ),
      },
      {
        id: 'actions',
        header: t('table.actions'),
        cell: (row) => (
          <Button asChild variant="outline" size="sm">
            <Link to={`/approvals/${row.transactionId}`}>{t('approvals.review')}</Link>
          </Button>
        ),
      },
    ],
    [i18n.language, language, t],
  )

  return (
    <PageContainer>
      <PageHeader title={t('approvals.title')} description={t('approvals.subtitle')} />

      {listQuery.isLoading ? <LoadingState label={t('common.loading')} /> : null}

      {listQuery.isError ? (
        <ErrorState
          title={t('approvals.loadErrorTitle')}
          description={callableErrorMessage(listQuery.error, t)}
        />
      ) : null}

      {!listQuery.isLoading && !listQuery.isError && items.length === 0 ? (
        <EmptyState title={t('approvals.emptyTitle')} description={t('approvals.emptyBody')} />
      ) : null}

      {!listQuery.isLoading && !listQuery.isError && items.length > 0 ? (
        <div className="space-y-4" data-testid="approvals-list">
          <div className="grid gap-3 md:hidden">
            {items.map((row) => (
              <ApprovalCard key={row.transactionId} row={row} language={language} />
            ))}
          </div>
          <div className="hidden md:block">
            <DataTable columns={columns} data={items} rowKey={(row) => row.transactionId} />
          </div>
          {listQuery.hasNextPage ? (
            <Button
              variant="outline"
              disabled={listQuery.isFetchingNextPage}
              onClick={() => void listQuery.fetchNextPage()}
              data-testid="approvals-load-more"
            >
              {listQuery.isFetchingNextPage ? t('common.loading') : t('common.loadMore')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </PageContainer>
  )
}
