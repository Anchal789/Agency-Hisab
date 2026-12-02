import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { Button } from '@/components/ui/button'
import { callableErrorMessage } from '@/services/errors'
import { getCustomerPayment } from '@/services/api/finance-customer-dues'

/**
 * In-app printable receipt / refund note.
 * Posted customer_payment → collection receipt.
 * Posted customer_credit_refund → refund note (same print stylesheet).
 * Credit applications use detail view only (architecture §9).
 */
export function CustomerPaymentReceiptPage() {
  const { transactionId = '' } = useParams()
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'

  const query = useQuery({
    queryKey: ['customer-payment-receipt', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getCustomerPayment({ transactionId }),
  })

  if (query.isLoading) {
    return (
      <div className="p-6">
        <LoadingState />
      </div>
    )
  }

  if (query.isError || !query.data) {
    return (
      <div className="p-6">
        <ErrorState
          title={t('dues.receiptErrorTitle')}
          description={callableErrorMessage(query.error, t)}
          action={
            <Button asChild>
              <Link to="/dues">{t('dues.backToList')}</Link>
            </Button>
          }
        />
      </div>
    )
  }

  const row = query.data
  if (!row.receiptEligible) {
    return <Navigate to={`/hisab/payments/${transactionId}`} replace />
  }

  const isRefund = row.type === 'customer_credit_refund'
  const title = isRefund ? t('dues.refundNoteTitle') : t('dues.receiptTitle')

  return (
    <div className="min-h-screen bg-white text-zinc-900">
      <div className="mx-auto max-w-2xl px-4 py-6 print:max-w-none print:px-0 print:py-0">
        <div className="mb-4 flex flex-wrap gap-2 print:hidden">
          <Button asChild variant="outline">
            <Link to={`/hisab/payments/${transactionId}`}>{t('dues.backToPayment')}</Link>
          </Button>
          <Button type="button" onClick={() => window.print()}>
            {t('dues.print')}
          </Button>
        </div>

        <article className="receipt-sheet space-y-5 border border-zinc-300 p-6 print:border-0 print:p-0">
          <header className="border-b border-zinc-300 pb-4">
            <p className="text-lg font-semibold">{row.agency.name}</p>
            <h1 className="mt-1 text-xl font-bold tracking-tight">{title}</h1>
          </header>

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <Field label={t('dues.transactionId')} value={row.transactionId} mono />
            <Field label={t('dues.businessDate')} value={formatBusinessDate(row.businessDate, i18n.language)} />
            <Field label={t('dues.customer')} value={row.customerSnapshot.displayName} />
            <Field label={t('dues.consumerNumber')} value={row.customerSnapshot.consumerNumber || '—'} mono />
            <Field
              label={isRefund ? t('dues.refundAmount') : t('dues.amountReceived')}
              value={formatPaise(row.amountPaise, language)}
            />
            <Field label={t('dues.status')} value={t('dues.statusLabel.posted')} />
            {row.paymentMethodName ? <Field label={t('dues.paymentMethod')} value={row.paymentMethodName} /> : null}
            {row.destinationName ? <Field label={t('dues.destination')} value={row.destinationName} /> : null}
            {row.reason ? <Field label={t('dues.reason')} value={row.reason} className="sm:col-span-2" /> : null}
            {row.note ? <Field label={t('dues.note')} value={row.note} className="sm:col-span-2" /> : null}
            {row.reference ? (
              <Field label={t('dues.reference')} value={row.reference} className="sm:col-span-2" />
            ) : null}
          </dl>

          {!isRefund && row.allocations.length > 0 ? (
            <section>
              <h2 className="mb-2 text-sm font-semibold">{t('dues.allocations')}</h2>
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-zinc-300 text-left">
                    <th className="py-2 pr-2 font-medium">{t('dues.obligation')}</th>
                    <th className="py-2 pr-2 font-medium">{t('dues.businessDate')}</th>
                    <th className="py-2 text-right font-medium">{t('dues.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {row.allocations.map((line) => (
                    <tr key={line.obligationId} className="border-b border-zinc-200">
                      <td className="py-2 pr-2">{line.label}</td>
                      <td className="py-2 pr-2">
                        {line.businessDate ? formatBusinessDate(line.businessDate, i18n.language) : '—'}
                      </td>
                      <td className="py-2 text-right tabular-nums">{formatPaise(line.amountPaise, language)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          {!isRefund && row.creditCreatedPaise > 0 ? (
            <p className="text-sm">
              <span className="font-medium">{t('dues.creditCreated')}: </span>
              <span className="tabular-nums">{formatPaise(row.creditCreatedPaise, language)}</span>
            </p>
          ) : null}
        </article>
      </div>

      <style>{`
        @media print {
          body { background: white !important; }
          .print\\\\:hidden { display: none !important; }
        }
      `}</style>
    </div>
  )
}

function Field({
  label,
  value,
  mono,
  className,
}: {
  label: string
  value: string
  mono?: boolean
  className?: string
}) {
  return (
    <div className={className}>
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className={`mt-0.5 font-medium ${mono ? 'font-mono text-xs sm:text-sm' : ''}`}>{value}</dd>
    </div>
  )
}
