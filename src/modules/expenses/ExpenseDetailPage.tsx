import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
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
import { getExpense, getExpenseReceiptUrl } from '@/services/api/finance-expenses'

function Item({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{value}</dd>
    </div>
  )
}

export function ExpenseDetailPage() {
  const { transactionId = '' } = useParams()
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const [receipt, setReceipt] = useState<{ url: string; expiresAt: string } | null>(null)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)

  const detailQuery = useQuery({
    queryKey: ['expense', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getExpense({ transactionId }),
  })

  if (detailQuery.isLoading) {
    return (
      <PageContainer>
        <LoadingState label={t('common.loading')} />
      </PageContainer>
    )
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <PageContainer>
        <ErrorState title={t('expenseDetail.loadError')} description={callableErrorMessage(detailQuery.error, t)} />
      </PageContainer>
    )
  }

  const expense = detailQuery.data
  const posted = expense.status === 'posted'
  const rejected = expense.status === 'rejected'
  const ownership = expense.destination.ownership
    ? t(`settings.ownership.${expense.destination.ownership}`, { defaultValue: expense.destination.ownership })
    : '—'

  async function openReceipt() {
    const fresh = receipt != null && Date.parse(receipt.expiresAt) > Date.now() + 5_000
    if (fresh && receipt) return
    setOpening(true)
    setReceiptError(null)
    try {
      const next = await getExpenseReceiptUrl({ transactionId })
      setReceipt({ url: next.url, expiresAt: next.expiresAt })
    } catch (error) {
      setReceipt(null)
      setReceiptError(callableErrorMessage(error, t))
    } finally {
      setOpening(false)
    }
  }

  return (
    <PageContainer>
      <PageHeader
        title={t('mainHisab.entryClass.expense')}
        description={expense.categorySnapshot?.name || t('expenseDetail.categoryMissing')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/hisab">{t('mainHisab.backToHisab')}</Link>
          </Button>
        }
      />
      <div className="mb-4">
        <StatusBadge tone={posted ? 'success' : rejected ? 'danger' : 'warning'}>
          {posted
            ? t('expenseDetail.posted')
            : rejected
              ? t('expenseDetail.rejected')
              : t('expenseDetail.pending')}
        </StatusBadge>
      </div>
      <dl className="grid max-w-3xl gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-6" data-testid="expense-detail">
        <Item label={t('approvals.category')} value={expense.categorySnapshot?.name || '—'} />
        <Item
          label={t('approvals.amount')}
          value={formatPaise(posted ? -expense.amountPaise : expense.amountPaise, language)}
        />
        <Item
          label={t('mainHisab.direction')}
          value={posted ? t('mainHisab.outgoing') : t('expenseDetail.notPosted')}
        />
        <Item
          label={t('approvals.businessDate')}
          value={expense.businessDate ? formatBusinessDate(expense.businessDate, i18n.language) : '—'}
        />
        <Item label={t('approvals.timezone')} value={expense.timezone || 'Asia/Kolkata'} />
        <Item label={t('approvals.destination')} value={expense.destination.name || '—'} />
        <Item label={t('approvals.ownership')} value={ownership} />
        <Item label={t('approvals.paymentMethod')} value={expense.paymentMethod.name || '—'} />
        {expense.note ? <Item label={t('approvals.note')} value={expense.note} className="sm:col-span-2" /> : null}
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">{t('approvals.receipt')}</dt>
          <dd className="mt-2">
            {expense.receiptPresent ? (
              <div className="space-y-3">
                <Button type="button" variant="outline" disabled={opening} onClick={() => void openReceipt()}>
                  {opening ? t('approvals.receiptOpening') : t('approvals.openReceipt')}
                </Button>
                {receiptError ? <p className="break-words text-sm text-destructive">{receiptError}</p> : null}
                {receipt ? (
                  <iframe
                    title={t('approvals.receiptFrameTitle')}
                    src={receipt.url}
                    className="h-80 w-full rounded-lg border border-border"
                  />
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('approvals.receiptAbsent')}</p>
            )}
          </dd>
        </div>
      </dl>
    </PageContainer>
  )
}
