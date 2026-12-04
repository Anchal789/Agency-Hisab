import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { StatusBadge } from '@/components/common/StatusBadge'
import { FormField } from '@/components/forms/FormField'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { callableErrorMessage } from '@/services/errors'
import { approveFinancialTransaction, rejectFinancialTransaction } from '@/services/api/finance-approvals'
import { getExpense, getExpenseReceiptUrl, type ExpenseReadItem } from '@/services/api/finance-expenses'
import { formatSubmittedAt } from '@/modules/approvals/approval-time'

function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

function detailsCode(error: unknown): string | null {
  const details = (error as { details?: { code?: string } }).details
  return typeof details?.code === 'string' ? details.code : null
}

function keepsApprovalKey(error: unknown): boolean {
  const status = String((error as { code?: string }).code ?? '')
  if (status.includes('already-exists')) return false
  return detailsCode(error) !== 'idempotency_conflict'
}

function Item({
  label,
  value,
  mono = false,
  className = '',
}: {
  label: string
  value: string
  mono?: boolean
  className?: string
}) {
  return (
    <div className={className}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={mono ? 'break-all font-mono text-xs' : 'break-words text-sm'}>{value}</dd>
    </div>
  )
}

function ReceiptPanel({ transactionId, present }: { transactionId: string; present: boolean }) {
  const { t } = useTranslation()
  const [ticket, setTicket] = useState<{ url: string; expiresAt: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)

  if (!present) {
    return <p className="text-sm text-muted-foreground">{t('approvals.receiptAbsent')}</p>
  }

  async function openReceipt() {
    const stillValid = ticket != null && Date.parse(ticket.expiresAt) > Date.now() + 5_000
    if (stillValid && ticket) {
      setTicket(ticket)
      return
    }
    setOpening(true)
    setError(null)
    try {
      const next = await getExpenseReceiptUrl({ transactionId })
      setTicket({ url: next.url, expiresAt: next.expiresAt })
    } catch (caught) {
      setTicket(null)
      setError(callableErrorMessage(caught, t))
    } finally {
      setOpening(false)
    }
  }

  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" onClick={() => void openReceipt()} disabled={opening} data-testid="expense-receipt-open">
        {opening ? t('approvals.receiptOpening') : t('approvals.openReceipt')}
      </Button>
      {error ? <p className="break-words text-sm text-destructive">{error}</p> : null}
      {ticket ? (
        <iframe
          title={t('approvals.receiptFrameTitle')}
          src={ticket.url}
          className="h-80 w-full rounded-lg border border-border bg-muted"
          data-testid="expense-receipt-frame"
        />
      ) : null}
    </div>
  )
}

export function ExpenseApprovalReview({ transactionId }: { transactionId: string }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const queryClient = useQueryClient()
  const [approveOpen, setApproveOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [failureMessage, setFailureMessage] = useState<string | null>(null)
  const approveKeyRef = useRef<string | null>(null)
  const rejectKeyRef = useRef<string | null>(null)

  const detailQuery = useQuery({
    queryKey: ['expense-approval', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getExpense({ transactionId }),
  })

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['expense-approval', transactionId] }),
      queryClient.invalidateQueries({ queryKey: ['expense-approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['pending-financial-approvals'] }),
    ])
  }

  const approveMutation = useMutation({
    mutationFn: () => {
      if (!approveKeyRef.current) approveKeyRef.current = newIdempotencyKey()
      return approveFinancialTransaction({
        idempotencyKey: approveKeyRef.current,
        transactionId,
        note: null,
      })
    },
    onSuccess: async (result) => {
      if (result.status !== 'posted' && result.status !== 'approved') return
      toast.success(result.reused ? t('approvals.approveReused') : t('approvals.expenseApproveSuccess'))
      setApproveOpen(false)
      setFailureMessage(null)
      approveKeyRef.current = null
      await refresh()
    },
    onError: async (error) => {
      if (!keepsApprovalKey(error)) approveKeyRef.current = null
      setFailureMessage(callableErrorMessage(error, t))
      toast.error(callableErrorMessage(error, t))
      await refresh()
    },
  })

  const rejectMutation = useMutation({
    mutationFn: () => {
      if (!rejectKeyRef.current) rejectKeyRef.current = newIdempotencyKey()
      return rejectFinancialTransaction({
        idempotencyKey: rejectKeyRef.current,
        transactionId,
        reason: rejectReason.trim(),
      })
    },
    onSuccess: async (result) => {
      if (result.status !== 'rejected') return
      toast.success(result.reused ? t('approvals.rejectReused') : t('approvals.expenseRejectSuccess'))
      setRejectOpen(false)
      rejectKeyRef.current = null
      setRejectReason('')
      await refresh()
    },
    onError: async (error) => {
      if (!keepsApprovalKey(error)) rejectKeyRef.current = null
      toast.error(callableErrorMessage(error, t))
      await refresh()
    },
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
        <ErrorState
          title={t('approvals.detailErrorTitle')}
          description={callableErrorMessage(detailQuery.error, t)}
          action={
            <Button asChild>
              <Link to="/approvals">{t('approvals.backToList')}</Link>
            </Button>
          }
        />
      </PageContainer>
    )
  }

  const expense: ExpenseReadItem = detailQuery.data
  const isPending = expense.status === 'pending_approval'
  const isRejected = expense.status === 'rejected'
  const isPosted = expense.status === 'posted'
  const amountLabel = formatPaise(expense.amountPaise, language)
  const categoryName = expense.categorySnapshot?.name || '—'
  const destinationName = expense.destination.name || '—'
  const ownership = expense.destination.ownership
    ? t(`settings.ownership.${expense.destination.ownership}`, { defaultValue: expense.destination.ownership })
    : '—'
  const rejectReady = rejectReason.trim().length >= 3
  const busy = approveMutation.isPending || rejectMutation.isPending

  return (
    <PageContainer>
      <PageHeader
        title={t('approvals.typeLabel.expense')}
        description={t('approvals.expenseDetailSubtitle')}
        actions={
          <Button asChild variant="outline">
            <Link to="/approvals">{t('approvals.backToList')}</Link>
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={isPosted ? 'success' : isRejected ? 'danger' : 'warning'}>
          {isPosted ? t('approvals.statusApproved') : isRejected ? t('approvals.statusRejected') : t('approvals.statusPending')}
        </StatusBadge>
      </div>

      {expense.lastAttempt?.message ? (
        <p className="mb-4 break-words rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="expense-last-attempt">
          {t('approvals.lastAttempt', { message: expense.lastAttempt.message })}
        </p>
      ) : null}
      {failureMessage && isPending ? (
        <p className="mb-4 break-words text-sm text-amber-900" data-testid="expense-approval-failure">
          {t('approvals.expenseNotPosted', { message: failureMessage })}
        </p>
      ) : null}

      <dl className="grid max-w-3xl gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-6" data-testid="expense-approval-detail">
        <Item label={t('approvals.transactionId')} value={expense.transactionId} mono />
        <Item label={t('approvals.category')} value={categoryName} />
        <Item label={t('approvals.amount')} value={amountLabel} />
        <Item
          label={t('approvals.businessDate')}
          value={expense.businessDate ? formatBusinessDate(expense.businessDate, i18n.language) : '—'}
        />
        <Item label={t('approvals.timezone')} value={expense.timezone || '—'} />
        <Item label={t('approvals.destination')} value={destinationName} />
        <Item label={t('approvals.ownership')} value={ownership} />
        <Item label={t('approvals.paymentMethod')} value={expense.paymentMethod.name || '—'} />
        <Item label={t('approvals.submittedBy')} value={expense.createdBy || '—'} mono />
        <Item label={t('approvals.submittedAt')} value={formatSubmittedAt(expense.createdAt, language)} />
        {expense.note ? <Item label={t('approvals.note')} value={expense.note} className="sm:col-span-2" /> : null}
        {isRejected && expense.decisionReason ? (
          <Item label={t('approvals.rejectReason')} value={expense.decisionReason} className="sm:col-span-2" />
        ) : null}
        <div className="sm:col-span-2">
          <dt className="text-xs text-muted-foreground">{t('approvals.receipt')}</dt>
          <dd className="mt-2">
            <ReceiptPanel transactionId={expense.transactionId} present={expense.receiptPresent} />
          </dd>
        </div>
      </dl>

      {isPending ? (
        <div className="mt-6 flex flex-wrap gap-2">
          <Button
            type="button"
            data-testid="expense-approve-open"
            disabled={busy}
            onClick={() => {
              if (!approveKeyRef.current) approveKeyRef.current = newIdempotencyKey()
              setApproveOpen(true)
            }}
          >
            {t('approvals.approve')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="expense-reject-open"
            disabled={busy}
            onClick={() => {
              if (!rejectKeyRef.current) rejectKeyRef.current = newIdempotencyKey()
              setRejectOpen(true)
            }}
          >
            {t('approvals.reject')}
          </Button>
        </div>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground">{t('approvals.noDecisionActions')}</p>
      )}

      <ConfirmationDialog
        open={approveOpen}
        title={t('approvals.expenseApproveConfirmTitle')}
        description={t('approvals.expenseApproveConfirmBody', {
          category: categoryName,
          amount: amountLabel,
          destination: destinationName,
        })}
        confirmLabel={t('approvals.approve')}
        pending={approveMutation.isPending}
        onOpenChange={setApproveOpen}
        onConfirm={() => approveMutation.mutate()}
      />
      <ConfirmationDialog
        open={rejectOpen}
        title={t('approvals.expenseRejectConfirmTitle')}
        description={t('approvals.expenseRejectConfirmBody', {
          category: categoryName,
          amount: amountLabel,
        })}
        confirmLabel={t('approvals.reject')}
        destructive
        pending={rejectMutation.isPending}
        confirmDisabled={!rejectReady}
        onOpenChange={setRejectOpen}
        onConfirm={() => {
          if (!rejectReady) return
          rejectMutation.mutate()
        }}
      >
        <FormField label={t('approvals.rejectReason')}>
          <Input
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            maxLength={500}
            data-testid="expense-reject-reason"
          />
        </FormField>
        {!rejectReady ? <p className="text-xs text-muted-foreground">{t('approvals.rejectReasonHint')}</p> : null}
      </ConfirmationDialog>
    </PageContainer>
  )
}
