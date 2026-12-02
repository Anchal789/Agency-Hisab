import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { Link, useParams } from 'react-router'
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
  getCustomerDueDetail,
  listCustomerPaymentHistory,
  type CustomerDueObligation,
  type CustomerPaymentHistoryItem,
} from '@/services/api/finance-customer-dues'

function historyStatusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'posted') return 'success'
  if (status === 'pending_approval') return 'warning'
  if (status === 'rejected') return 'danger'
  return 'neutral'
}

export function CustomerDueDetailPage() {
  const { customerId = '' } = useParams()
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'

  const detailQuery = useQuery({
    queryKey: ['customer-due-detail', customerId],
    enabled: Boolean(customerId),
    queryFn: () => getCustomerDueDetail({ customerId }),
  })

  const historyQuery = useInfiniteQuery({
    queryKey: ['customer-payment-history', customerId],
    enabled: Boolean(customerId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listCustomerPaymentHistory({ customerId, cursor: pageParam, limit: 25 }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  })

  const historyItems = useMemo(
    () => historyQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [historyQuery.data],
  )

  const obligationColumns = useMemo<Array<DataColumn<CustomerDueObligation>>>(
    () => [
      {
        id: 'label',
        header: t('dues.obligation'),
        cell: (row) => row.label,
      },
      {
        id: 'date',
        header: t('dues.businessDate'),
        cell: (row) => formatBusinessDate(row.businessDate, i18n.language),
      },
      {
        id: 'original',
        header: t('dues.original'),
        cell: (row) => <span className="tabular-nums">{formatPaise(row.originalAmountPaise, language)}</span>,
      },
      {
        id: 'settled',
        header: t('dues.settled'),
        cell: (row) => <span className="tabular-nums">{formatPaise(row.settledAmountPaise, language)}</span>,
      },
      {
        id: 'outstanding',
        header: t('dues.outstanding'),
        cell: (row) => (
          <span className="tabular-nums font-medium">{formatPaise(row.outstandingAmountPaise, language)}</span>
        ),
      },
      {
        id: 'aging',
        header: t('dues.aging'),
        cell: (row) => (row.agingDays == null ? '—' : t('dues.agingDays', { count: row.agingDays })),
      },
      {
        id: 'status',
        header: t('dues.status'),
        cell: (row) => (
          <StatusBadge tone={row.status === 'partial' ? 'warning' : 'neutral'}>{row.status}</StatusBadge>
        ),
      },
    ],
    [i18n.language, language, t],
  )

  const historyColumns = useMemo<Array<DataColumn<CustomerPaymentHistoryItem>>>(
    () => [
      {
        id: 'date',
        header: t('dues.businessDate'),
        cell: (row) => formatBusinessDate(row.businessDate, i18n.language),
      },
      {
        id: 'type',
        header: t('dues.transactionType'),
        cell: (row) => t(`dues.type.${row.type}`, { defaultValue: row.type }),
      },
      {
        id: 'amount',
        header: t('dues.amount'),
        cell: (row) => <span className="tabular-nums">{formatPaise(row.amountPaise, language)}</span>,
      },
      {
        id: 'method',
        header: t('dues.methodDestination'),
        cell: (row) =>
          [row.paymentMethodName, row.destinationName].filter(Boolean).join(' · ') || '—',
      },
      {
        id: 'status',
        header: t('dues.status'),
        cell: (row) => (
          <StatusBadge tone={historyStatusTone(row.status)}>
            {t(`dues.statusLabel.${row.status}`, { defaultValue: row.status })}
          </StatusBadge>
        ),
      },
      {
        id: 'actions',
        header: t('table.actions'),
        cell: (row) => (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link to={`/hisab/payments/${row.transactionId}`}>{t('dues.view')}</Link>
            </Button>
            {row.receiptEligible ? (
              <Button asChild variant="outline" size="sm">
                <Link to={`/hisab/payments/${row.transactionId}/receipt`}>{t('dues.receipt')}</Link>
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [i18n.language, language, t],
  )

  if (detailQuery.isLoading) {
    return (
      <PageContainer>
        <LoadingState />
      </PageContainer>
    )
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <PageContainer>
        <ErrorState
          title={t('dues.detailErrorTitle')}
          description={callableErrorMessage(detailQuery.error, t)}
          action={
            <Button asChild>
              <Link to="/dues">{t('dues.backToList')}</Link>
            </Button>
          }
        />
      </PageContainer>
    )
  }

  const detail = detailQuery.data
  const credit = detail.credit

  return (
    <PageContainer>
      <PageHeader
        title={detail.customer.displayName}
        description={t('dues.detailSubtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link to="/dues">{t('dues.backToList')}</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to={`/customers/${customerId}`}>{t('dues.customerProfile')}</Link>
            </Button>
            <Button asChild size="sm">
              <Link to={`/hisab/payments/new?customerId=${encodeURIComponent(customerId)}`}>{t('mainHisab.receivePayment')}</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={`/hisab/credit/apply?customerId=${encodeURIComponent(customerId)}`}>{t('mainHisab.applyCredit')}</Link>
            </Button>
          </div>
        }
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <SummaryCard
          label={t('dues.consumerNumber')}
          value={detail.customer.consumerNumber || '—'}
          mono
        />
        <SummaryCard
          label={t('dues.totalOutstanding')}
          value={formatPaise(detail.totalOutstandingPaise, language)}
        />
        <SummaryCard
          label={t('dues.creditAvailable')}
          value={formatPaise(credit?.outstandingAmountPaise ?? 0, language)}
        />
      </div>

      <section className="mb-8 space-y-3">
        <h2 className="text-base font-semibold">{t('dues.moneyDues')}</h2>
        <p className="text-sm text-muted-foreground">{t('dues.moneyDuesHint')}</p>
        {detail.obligations.length === 0 ? (
          <EmptyState title={t('dues.noOutstandingTitle')} description={t('dues.noOutstandingBody')} />
        ) : (
          <DataTable
            columns={obligationColumns}
            data={detail.obligations}
            rowKey={(row) => row.obligationId}
          />
        )}
      </section>

      <section className="mb-8 space-y-3">
        <h2 className="text-base font-semibold">{t('dues.creditSection')}</h2>
        <p className="text-sm text-muted-foreground">{t('dues.creditSectionHint')}</p>
        {credit ? (
          <div className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-4">
            <DetailItem label={t('dues.creditOriginal')} value={formatPaise(credit.originalAmountPaise, language)} />
            <DetailItem label={t('dues.creditSettled')} value={formatPaise(credit.settledAmountPaise, language)} />
            <DetailItem
              label={t('dues.creditAvailable')}
              value={formatPaise(credit.outstandingAmountPaise, language)}
            />
            <DetailItem label={t('dues.status')} value={credit.status} />
          </div>
        ) : (
          <EmptyState title={t('dues.noCreditTitle')} description={t('dues.noCreditBody')} />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">{t('dues.history')}</h2>
        <p className="text-sm text-muted-foreground">{t('dues.historyHint')}</p>
        {historyQuery.isLoading ? <LoadingState /> : null}
        {historyQuery.isError ? (
          <ErrorState
            title={t('dues.historyErrorTitle')}
            description={callableErrorMessage(historyQuery.error, t)}
          />
        ) : null}
        {!historyQuery.isLoading && !historyQuery.isError && historyItems.length === 0 ? (
          <EmptyState title={t('dues.historyEmptyTitle')} description={t('dues.historyEmptyBody')} />
        ) : null}
        {historyItems.length > 0 ? (
          <div className="space-y-4">
            <DataTable columns={historyColumns} data={historyItems} rowKey={(row) => row.transactionId} />
            {historyQuery.hasNextPage ? (
              <Button
                variant="outline"
                disabled={historyQuery.isFetchingNextPage}
                onClick={() => void historyQuery.fetchNextPage()}
              >
                {historyQuery.isFetchingNextPage ? t('common.loading') : t('common.loadMore')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </section>
    </PageContainer>
  )
}

function SummaryCard({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${mono ? 'font-mono text-base' : 'tabular-nums'}`}>{value}</p>
    </div>
  )
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 tabular-nums font-medium">{value}</p>
    </div>
  )
}
