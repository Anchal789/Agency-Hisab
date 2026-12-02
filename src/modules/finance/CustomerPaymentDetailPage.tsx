import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { callableErrorMessage } from '@/services/errors'
import { getCustomerPayment } from '@/services/api/finance-customer-dues'

function statusTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'posted') return 'success'
  if (status === 'pending_approval') return 'warning'
  if (status === 'rejected') return 'danger'
  return 'neutral'
}

export function CustomerPaymentDetailPage() {
  const { transactionId = '' } = useParams()
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'

  const query = useQuery({
    queryKey: ['customer-payment', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getCustomerPayment({ transactionId }),
  })

  if (query.isLoading) {
    return (
      <PageContainer>
        <LoadingState />
      </PageContainer>
    )
  }

  if (query.isError || !query.data) {
    return (
      <PageContainer>
        <ErrorState
          title={t('dues.paymentErrorTitle')}
          description={callableErrorMessage(query.error, t)}
          action={
            <Button asChild>
              <Link to="/dues">{t('dues.backToList')}</Link>
            </Button>
          }
        />
      </PageContainer>
    )
  }

  const row = query.data
  const backToCustomer = row.customerId ? `/dues/${row.customerId}` : '/dues'

  return (
    <PageContainer>
      <PageHeader
        title={t(`dues.type.${row.type}`, { defaultValue: row.type })}
        description={t('dues.paymentDetailSubtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link to={backToCustomer}>{t('dues.backToCustomer')}</Link>
            </Button>
            {row.receiptEligible ? (
              <Button asChild>
                <Link to={`/hisab/payments/${row.transactionId}/receipt`}>{t('dues.receipt')}</Link>
              </Button>
            ) : null}
          </div>
        }
      />

      {row.status !== 'posted' ? (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t('dues.notPostedNotice')}
        </div>
      ) : null}

      <div className="grid max-w-3xl gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-6">
        <Item label={t('dues.transactionId')} value={row.transactionId} mono />
        <Item
          label={t('dues.status')}
          value={
            <StatusBadge tone={statusTone(row.status)}>
              {t(`dues.statusLabel.${row.status}`, { defaultValue: row.status })}
            </StatusBadge>
          }
        />
        <Item label={t('dues.businessDate')} value={formatBusinessDate(row.businessDate, i18n.language)} />
        <Item label={t('dues.amount')} value={formatPaise(row.amountPaise, language)} />
        <Item label={t('dues.customer')} value={row.customerSnapshot.displayName} />
        <Item label={t('dues.consumerNumber')} value={row.customerSnapshot.consumerNumber || '—'} mono />
        {row.paymentMethodName ? <Item label={t('dues.paymentMethod')} value={row.paymentMethodName} /> : null}
        {row.destinationName ? <Item label={t('dues.destination')} value={row.destinationName} /> : null}
        {row.creditCreatedPaise > 0 ? (
          <Item label={t('dues.creditCreated')} value={formatPaise(row.creditCreatedPaise, language)} />
        ) : null}
        {row.reason ? <Item label={t('dues.reason')} value={row.reason} className="sm:col-span-2" /> : null}
        {row.note ? <Item label={t('dues.note')} value={row.note} className="sm:col-span-2" /> : null}
        {row.reference ? <Item label={t('dues.reference')} value={row.reference} className="sm:col-span-2" /> : null}
      </div>

      {row.type === 'customer_payment' && row.status === 'posted' && row.allocations.length > 0 ? (
        <section className="mt-6 space-y-2">
          <h2 className="text-base font-semibold">{t('dues.allocations')}</h2>
          <ul className="divide-y rounded-xl border border-border bg-card">
            {row.allocations.map((line) => (
              <li key={line.obligationId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div>
                  <p className="font-medium">{line.label}</p>
                  <p className="text-muted-foreground">
                    {line.businessDate ? formatBusinessDate(line.businessDate, i18n.language) : '—'}
                  </p>
                </div>
                <p className="tabular-nums font-medium">{formatPaise(line.amountPaise, language)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {row.type === 'customer_credit_application' && row.status === 'posted' && row.applications.length > 0 ? (
        <section className="mt-6 space-y-2">
          <h2 className="text-base font-semibold">{t('dues.applications')}</h2>
          <ul className="divide-y rounded-xl border border-border bg-card">
            {row.applications.map((line) => (
              <li
                key={line.targetObligationId}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-medium">{line.targetObligationId}</p>
                  <p className="text-muted-foreground">
                    {line.businessDate ? formatBusinessDate(line.businessDate, i18n.language) : '—'}
                  </p>
                </div>
                <p className="tabular-nums font-medium">{formatPaise(line.amountPaise, language)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {row.status === 'pending_approval' ? (
        <section className="mt-6 space-y-2">
          <h2 className="text-base font-semibold">{t('dues.pendingProposal')}</h2>
          <p className="text-sm text-muted-foreground">{t('dues.pendingProposalHint')}</p>
        </section>
      ) : null}
    </PageContainer>
  )
}

function Item({
  label,
  value,
  mono,
  className,
}: {
  label: string
  value: ReactNode
  mono?: boolean
  className?: string
}) {
  return (
    <div className={className}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className={`mt-1 text-sm font-medium ${mono ? 'font-mono' : ''}`}>{value}</div>
    </div>
  )
}
