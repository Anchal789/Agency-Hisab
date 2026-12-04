import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { EmptyState } from '@/components/common/EmptyState'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { DataTable, type DataColumn } from '@/components/tables/DataTable'
import { Button } from '@/components/ui/button'
import { callableErrorMessage } from '@/services/errors'
import { listExpenses, type ExpenseReadItem } from '@/services/api/finance-expenses'
import { formatSubmittedAt } from '@/modules/approvals/approval-time'

function ownershipLabel(value: string | null, t: (key: string, options?: { defaultValue?: string }) => string) {
  if (!value) return '—'
  return t(`settings.ownership.${value}`, { defaultValue: value })
}

export function ExpenseApprovalQueue() {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'

  const listQuery = useInfiniteQuery({
    queryKey: ['expense-approvals'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listExpenses({ status: 'pending_approval', cursor: pageParam, limit: 25 }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  })

  const items = useMemo(() => listQuery.data?.pages.flatMap((page) => page.items) ?? [], [listQuery.data])

  const columns = useMemo<Array<DataColumn<ExpenseReadItem>>>(
    () => [
      {
        id: 'category',
        header: t('approvals.category'),
        cell: (row) => row.categorySnapshot?.name || '—',
      },
      {
        id: 'amount',
        header: t('approvals.amount'),
        cell: (row) => <span className="tabular-nums font-medium">{formatPaise(row.amountPaise, language)}</span>,
      },
      {
        id: 'businessDate',
        header: t('approvals.businessDate'),
        cell: (row) => (row.businessDate ? formatBusinessDate(row.businessDate, i18n.language) : '—'),
      },
      {
        id: 'destination',
        header: t('approvals.destination'),
        cell: (row) => (
          <div>
            <p>{row.destination.name || '—'}</p>
            <p className="text-xs text-muted-foreground">{ownershipLabel(row.destination.ownership, t)}</p>
          </div>
        ),
      },
      {
        id: 'method',
        header: t('approvals.paymentMethod'),
        cell: (row) => row.paymentMethod.name || '—',
      },
      {
        id: 'note',
        header: t('approvals.note'),
        cell: (row) => <span className="block max-w-[14rem] truncate break-words">{row.note || '—'}</span>,
      },
      {
        id: 'submittedBy',
        header: t('approvals.submittedBy'),
        cell: (row) => <span className="font-mono text-xs">{row.createdBy || '—'}</span>,
      },
      {
        id: 'receipt',
        header: t('approvals.receipt'),
        cell: (row) => (row.receiptPresent ? t('approvals.receiptPresent') : t('approvals.receiptAbsent')),
      },
      {
        id: 'actions',
        header: t('table.actions'),
        cell: (row) => (
          <Button asChild variant="outline" size="sm">
            <Link to={`/approvals/${row.transactionId}?kind=expense`}>{t('approvals.review')}</Link>
          </Button>
        ),
      },
    ],
    [i18n.language, language, t],
  )

  return (
    <section className="space-y-4" data-testid="expense-approvals-section">
      <div>
        <h2 className="text-lg font-semibold">{t('approvals.expenseSection')}</h2>
        <p className="text-sm text-muted-foreground">{t('approvals.expenseSectionBody')}</p>
      </div>

      {listQuery.isLoading ? <LoadingState label={t('common.loading')} /> : null}
      {listQuery.isError ? (
        <ErrorState
          title={t('approvals.expenseLoadErrorTitle')}
          description={callableErrorMessage(listQuery.error, t)}
        />
      ) : null}
      {!listQuery.isLoading && !listQuery.isError && items.length === 0 ? (
        <EmptyState title={t('approvals.expenseEmptyTitle')} description={t('approvals.expenseEmptyBody')} />
      ) : null}
      {!listQuery.isLoading && !listQuery.isError && items.length > 0 ? (
        <div className="space-y-4" data-testid="expense-approvals-list">
          <div className="grid gap-3 md:hidden">
            {items.map((row) => (
              <article
                key={row.transactionId}
                className="rounded-xl border border-border bg-card p-4 shadow-sm"
                data-testid={`expense-approvals-card-${row.transactionId}`}
              >
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <StatusBadge tone="info">{t('approvals.typeLabel.expense')}</StatusBadge>
                  <StatusBadge tone="warning">{t('approvals.statusPending')}</StatusBadge>
                </div>
                <p className="font-medium">{row.categorySnapshot?.name || '—'}</p>
                <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.amount')}</dt>
                    <dd className="tabular-nums font-medium">{formatPaise(row.amountPaise, language)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.businessDate')}</dt>
                    <dd>{row.businessDate ? formatBusinessDate(row.businessDate, i18n.language) : '—'}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-xs text-muted-foreground">{t('approvals.destination')}</dt>
                    <dd className="break-words">
                      {row.destination.name || '—'}
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {ownershipLabel(row.destination.ownership, t)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.paymentMethod')}</dt>
                    <dd className="break-words">{row.paymentMethod.name || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.submittedBy')}</dt>
                    <dd className="truncate font-mono text-xs">{row.createdBy || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.submittedAt')}</dt>
                    <dd>{formatSubmittedAt(row.createdAt, language)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t('approvals.receipt')}</dt>
                    <dd>{row.receiptPresent ? t('approvals.receiptPresent') : t('approvals.receiptAbsent')}</dd>
                  </div>
                </dl>
                {row.note ? <p className="mt-3 break-words text-sm text-muted-foreground">{row.note}</p> : null}
                {row.lastAttempt?.message ? (
                  <p className="mt-2 break-words text-xs text-amber-800">{row.lastAttempt.message}</p>
                ) : null}
                <div className="mt-4">
                  <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
                    <Link to={`/approvals/${row.transactionId}?kind=expense`}>{t('approvals.review')}</Link>
                  </Button>
                </div>
              </article>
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
              data-testid="expense-approvals-load-more"
            >
              {listQuery.isFetchingNextPage ? t('common.loading') : t('common.loadMore')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
