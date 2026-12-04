import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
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
import {
  approveFinancialTransaction,
  getPendingFinancialApproval,
  rejectFinancialTransaction,
} from '@/services/api/finance-approvals'
import { ExpenseApprovalReview } from '@/modules/approvals/ExpenseApprovalReview'

function isUnsupportedApprovalType(error: unknown): boolean {
  const details = (error as { details?: { code?: string } }).details
  return details?.code === 'unsupported_type'
}

function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

export function ApprovalDetailPage() {
  const { transactionId = '' } = useParams()
  const [searchParams] = useSearchParams()
  if (searchParams.get('kind') === 'expense') {
    return <ExpenseApprovalReview transactionId={transactionId} />
  }
  return <CustomerApprovalDetail transactionId={transactionId} />
}

function CustomerApprovalDetail({ transactionId }: { transactionId: string }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const queryClient = useQueryClient()

  const [approveOpen, setApproveOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [approveNote, setApproveNote] = useState('')
  const approveKeyRef = useRef<string | null>(null)
  const rejectKeyRef = useRef<string | null>(null)

  const detailQuery = useQuery({
    queryKey: ['pending-financial-approval', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getPendingFinancialApproval({ transactionId }),
  })

  const approveMutation = useMutation({
    mutationFn: () => {
      if (!approveKeyRef.current) approveKeyRef.current = newIdempotencyKey()
      return approveFinancialTransaction({
        idempotencyKey: approveKeyRef.current,
        transactionId,
        note: approveNote.trim() ? approveNote.trim() : null,
      })
    },
    onSuccess: async (result) => {
      toast.success(
        result.reused ? t('approvals.approveReused') : t('approvals.approveSuccess'),
      )
      setApproveOpen(false)
      approveKeyRef.current = null
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['pending-financial-approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['pending-financial-approval', transactionId] }),
      ])
    },
    onError: (error) => {
      toast.error(callableErrorMessage(error, t))
      // Keep the same idempotency key so a retry after a fix uses the same key/hash path.
      void queryClient.invalidateQueries({ queryKey: ['pending-financial-approval', transactionId] })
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
      toast.success(result.reused ? t('approvals.rejectReused') : t('approvals.rejectSuccess'))
      setRejectOpen(false)
      rejectKeyRef.current = null
      setRejectReason('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['pending-financial-approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['pending-financial-approval', transactionId] }),
      ])
    },
    onError: (error) => {
      toast.error(callableErrorMessage(error, t))
    },
  })

  if (detailQuery.isLoading) {
    return (
      <PageContainer>
        <LoadingState label={t('common.loading')} />
      </PageContainer>
    )
  }

  if (detailQuery.isError && isUnsupportedApprovalType(detailQuery.error)) {
    return <ExpenseApprovalReview transactionId={transactionId} />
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

  const { approval, transaction } = detailQuery.data
  const isPending = transaction.status === 'pending_approval' && approval.status === 'pending'
  const isRejected = transaction.status === 'rejected' || approval.status === 'rejected'
  const isPosted = transaction.status === 'posted'
  const typeLabel = t(`approvals.typeLabel.${transaction.type}`, { defaultValue: transaction.type })
  const customerLabel = transaction.customerSnapshot.displayName || approval.customerName || '—'
  const amountLabel = formatPaise(transaction.amountPaise, language)
  const rejectReady = rejectReason.trim().length >= 3

  return (
    <PageContainer>
      <PageHeader
        title={typeLabel}
        description={t('approvals.detailSubtitle')}
        actions={
          <Button asChild variant="outline">
            <Link to="/approvals">{t('approvals.backToList')}</Link>
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={isPosted ? 'success' : isRejected ? 'danger' : 'warning'}>
          {isPosted
            ? t('approvals.statusApproved')
            : isRejected
              ? t('approvals.statusRejected')
              : t('approvals.statusPending')}
        </StatusBadge>
        {approval.lastAttempt?.message ? (
          <p className="text-sm text-amber-800">{t('approvals.lastAttempt', { message: approval.lastAttempt.message })}</p>
        ) : null}
      </div>

      <p className="mb-4 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        {t('approvals.revalidationNotice')}
      </p>

      <div className="grid max-w-3xl gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 sm:p-6">
        <Item label={t('approvals.transactionId')} value={transaction.transactionId} mono />
        <Item label={t('approvals.type')} value={typeLabel} />
        <Item label={t('approvals.customer')} value={customerLabel} />
        <Item
          label={t('approvals.consumerNumber')}
          value={transaction.customerSnapshot.consumerNumber || '—'}
          mono
        />
        <Item label={t('approvals.amount')} value={amountLabel} />
        <Item label={t('approvals.businessDate')} value={formatBusinessDate(transaction.businessDate, i18n.language)} />
        <Item label={t('approvals.submittedBy')} value={approval.submittedBy || transaction.createdBy || '—'} mono />
        {transaction.paymentMethodName ? (
          <Item label={t('approvals.paymentMethod')} value={transaction.paymentMethodName} />
        ) : null}
        {transaction.destinationName ? (
          <Item label={t('approvals.destination')} value={transaction.destinationName} />
        ) : null}
        {transaction.type === 'customer_payment' && transaction.creditCreatedPaise > 0 ? (
          <Item
            label={t('approvals.creditPreview')}
            value={formatPaise(transaction.creditCreatedPaise, language)}
          />
        ) : null}
        {transaction.type === 'customer_credit_application' ? (
          <Item
            label={t('approvals.creditAvailableAtSubmission')}
            value={t('approvals.creditAvailableUnavailable')}
            className="sm:col-span-2"
          />
        ) : null}
        {transaction.note ? <Item label={t('approvals.note')} value={transaction.note} className="sm:col-span-2" /> : null}
        {transaction.reference ? (
          <Item label={t('approvals.reference')} value={transaction.reference} className="sm:col-span-2" />
        ) : null}
        {isRejected && transaction.decisionReason ? (
          <Item label={t('approvals.rejectReason')} value={transaction.decisionReason} className="sm:col-span-2" />
        ) : null}
      </div>

      {transaction.type === 'customer_payment' && transaction.proposedAllocations.length > 0 ? (
        <section className="mt-6 space-y-2">
          <h2 className="text-base font-semibold">{t('approvals.proposedAllocations')}</h2>
          <ul className="divide-y rounded-xl border border-border bg-card">
            {transaction.proposedAllocations.map((line) => (
              <li
                key={`${line.obligationId}-${line.amountPaise}`}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <span className="font-mono text-xs sm:text-sm">{line.obligationId}</span>
                <span className="tabular-nums font-medium">{formatPaise(line.amountPaise, language)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {transaction.type === 'customer_credit_application' && transaction.proposedApplications.length > 0 ? (
        <section className="mt-6 space-y-2">
          <h2 className="text-base font-semibold">{t('approvals.proposedApplications')}</h2>
          <ul className="divide-y rounded-xl border border-border bg-card">
            {transaction.proposedApplications.map((line) => (
              <li
                key={`${line.obligationId}-${line.amountPaise}`}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <span className="font-mono text-xs sm:text-sm">{line.obligationId}</span>
                <span className="tabular-nums font-medium">{formatPaise(line.amountPaise, language)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {isPending ? (
        <div className="mt-6 flex flex-wrap gap-2">
          <Button
            type="button"
            data-testid="approvals-approve-open"
            onClick={() => {
              if (!approveKeyRef.current) approveKeyRef.current = newIdempotencyKey()
              setApproveOpen(true)
            }}
            disabled={approveMutation.isPending || rejectMutation.isPending}
          >
            {t('approvals.approve')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="approvals-reject-open"
            onClick={() => {
              if (!rejectKeyRef.current) rejectKeyRef.current = newIdempotencyKey()
              setRejectOpen(true)
            }}
            disabled={approveMutation.isPending || rejectMutation.isPending}
          >
            {t('approvals.reject')}
          </Button>
        </div>
      ) : null}

      <ConfirmationDialog
        open={approveOpen}
        title={t('approvals.approveConfirmTitle')}
        description={t('approvals.approveConfirmBody', {
          type: typeLabel,
          customer: customerLabel,
          amount: amountLabel,
        })}
        confirmLabel={t('approvals.approve')}
        pending={approveMutation.isPending}
        onOpenChange={(open) => {
          if (approveMutation.isPending) return
          setApproveOpen(open)
          if (!open) {
            // Closing without success keeps the key for a later retry of the same attempt session.
          }
        }}
        onConfirm={() => {
          if (approveMutation.isPending) return
          approveMutation.mutate()
        }}
      >
        <FormField label={t('approvals.approveNoteOptional')}>
          <Input
            value={approveNote}
            onChange={(event) => setApproveNote(event.target.value)}
            maxLength={500}
            disabled={approveMutation.isPending}
          />
        </FormField>
      </ConfirmationDialog>

      <ConfirmationDialog
        open={rejectOpen}
        title={t('approvals.rejectConfirmTitle')}
        description={t('approvals.rejectConfirmBody', {
          type: typeLabel,
          customer: customerLabel,
          amount: amountLabel,
        })}
        confirmLabel={t('approvals.reject')}
        destructive
        pending={rejectMutation.isPending}
        confirmDisabled={!rejectReady}
        onOpenChange={(open) => {
          if (rejectMutation.isPending) return
          setRejectOpen(open)
        }}
        onConfirm={() => {
          if (rejectMutation.isPending || !rejectReady) return
          rejectMutation.mutate()
        }}
      >
        <FormField label={t('approvals.rejectReason')}>
          <textarea
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            minLength={3}
            maxLength={500}
            rows={4}
            disabled={rejectMutation.isPending}
            data-testid="approvals-reject-reason"
            className="flex min-h-24 w-full rounded-md border border-border bg-card px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          />
        </FormField>
        {!rejectReady ? <p className="text-xs text-muted-foreground">{t('approvals.rejectReasonHint')}</p> : null}
      </ConfirmationDialog>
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
  value: string
  mono?: boolean
  className?: string
}) {
  return (
    <div className={className}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-sm font-medium ${mono ? 'font-mono text-xs sm:text-sm' : ''}`}>{value}</p>
    </div>
  )
}
