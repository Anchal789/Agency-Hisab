import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { canReverseFundTransfer } from '@shared/rules/permissions'
import { todayHisabBusinessDate } from '@shared/rules/hisab-date'
import { useAuth } from '@/app/providers/AuthProvider'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { FormField } from '@/components/forms/FormField'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { callableErrorMessage } from '@/services/errors'
import { getFundTransfer, reverseFundTransfer } from '@/services/api/finance-hisab'

function newId(): string {
  return crypto.randomUUID()
}

export function FundTransferDetailPage() {
  const { transactionId = '' } = useParams()
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const { role } = useAuth()
  const queryClient = useQueryClient()
  const canReverse = canReverseFundTransfer(role)

  const [showReverse, setShowReverse] = useState(false)
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [confirmPhrase, setConfirmPhrase] = useState('')

  const query = useQuery({
    queryKey: ['fund-transfer', transactionId],
    enabled: Boolean(transactionId),
    queryFn: () => getFundTransfer({ transactionId }),
  })

  const today = todayHisabBusinessDate()
  const row = query.data
  const isReversed = row?.status === 'reversed' || Boolean(row?.reversedByTransactionId)
  const sameDayEligible = Boolean(row?.businessDate && row.businessDate === today)
  const reverseReady =
    canReverse &&
    !isReversed &&
    sameDayEligible &&
    reason.trim().length >= 3 &&
    confirmed &&
    confirmPhrase === 'REVERSE'

  const mutation = useMutation({
    mutationFn: () =>
      reverseFundTransfer({
        idempotencyKey: newId(),
        originalTransactionId: transactionId,
        reason: reason.trim(),
        confirmPhrase: 'REVERSE',
      }),
    onSuccess: async (result) => {
      toast.success(result.reused ? t('fundTransfer.reverseReused') : t('fundTransfer.reverseSuccess'))
      setShowReverse(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['fund-transfer', transactionId] }),
        queryClient.invalidateQueries({ queryKey: ['main-hisab-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['hisab-cashbook'] }),
      ])
    },
    onError: (error) => {
      toast.error(callableErrorMessage(error, t))
    },
  })

  const statusLabel = useMemo(() => {
    if (!row?.status) return '—'
    if (row.status === 'reversed') return t('fundTransfer.statusReversed')
    if (row.status === 'posted') return t('fundTransfer.statusPosted')
    return row.status
  }, [row?.status, t])

  if (!transactionId) {
    return (
      <PageContainer>
        <ErrorState title={t('fundTransfer.missing')} description={t('fundTransfer.missingBody')} />
      </PageContainer>
    )
  }

  if (query.isLoading) {
    return (
      <PageContainer>
        <LoadingState label={t('common.loading')} />
      </PageContainer>
    )
  }

  if (query.isError || !row) {
    return (
      <PageContainer>
        <ErrorState title={t('fundTransfer.loadError')} description={callableErrorMessage(query.error, t)} />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <PageHeader
        title={t('fundTransfer.detailTitle')}
        description={t('fundTransfer.detailBody')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link to="/hisab">{t('mainHisab.backToHisab')}</Link>
            </Button>
            {row.sourceAccountId ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={`/hisab/cashbook/${row.sourceAccountId}${row.businessDate ? `?date=${encodeURIComponent(row.businessDate)}` : ''}`}
                >
                  {t('fundTransfer.viewSourceCashbook')}
                </Link>
              </Button>
            ) : null}
            {row.destinationAccountId ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={`/hisab/cashbook/${row.destinationAccountId}${row.businessDate ? `?date=${encodeURIComponent(row.businessDate)}` : ''}`}
                >
                  {t('fundTransfer.viewDestinationCashbook')}
                </Link>
              </Button>
            ) : null}
            {canReverse && !isReversed && sameDayEligible ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setShowReverse((value) => !value)}
              >
                {t('fundTransfer.reverseAction')}
              </Button>
            ) : null}
          </div>
        }
      />

      <dl className="mx-auto max-w-lg space-y-3 rounded-xl border border-border bg-card px-4 py-4 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.amount')}</dt>
          <dd className="font-semibold tabular-nums">{formatPaise(row.amountPaise, language)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('mainHisab.businessDate')}</dt>
          <dd>{row.businessDate ? formatBusinessDate(row.businessDate, i18n.language) : '—'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.source')}</dt>
          <dd className="text-right">{row.sourceName ?? row.sourceAccountId ?? '—'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.destination')}</dt>
          <dd className="text-right">{row.destinationName ?? row.destinationAccountId ?? '—'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.note')}</dt>
          <dd className="text-right">{row.note || '—'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.status')}</dt>
          <dd>{statusLabel}</dd>
        </div>
        {isReversed ? (
          <>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t('fundTransfer.reversalId')}</dt>
              <dd className="break-all text-right text-xs">{row.reversedByTransactionId ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t('fundTransfer.reverseReason')}</dt>
              <dd className="text-right">{row.reverseReason || '—'}</dd>
            </div>
          </>
        ) : null}
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{t('fundTransfer.transactionId')}</dt>
          <dd className="break-all text-right text-xs">{row.id}</dd>
        </div>
      </dl>
      <p className="mx-auto mt-4 max-w-lg text-xs text-muted-foreground">{t('fundTransfer.ledgerHint')}</p>
      {!canReverse ? (
        <p className="mx-auto mt-2 max-w-lg text-xs text-muted-foreground">{t('fundTransfer.reverseNoPermission')}</p>
      ) : null}
      {canReverse && isReversed ? (
        <p className="mx-auto mt-2 max-w-lg text-xs text-muted-foreground">{t('fundTransfer.reverseAlreadyDone')}</p>
      ) : null}
      {canReverse && !isReversed && !sameDayEligible ? (
        <p className="mx-auto mt-2 max-w-lg text-xs text-muted-foreground">{t('fundTransfer.reverseNotEligible')}</p>
      ) : null}

      {showReverse && canReverse && !isReversed ? (
        <section className="mx-auto mt-6 max-w-lg space-y-4 rounded-xl border border-border bg-card px-4 py-4">
          <div>
            <h2 className="text-base font-semibold">{t('fundTransfer.reverseTitle')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('fundTransfer.reverseBody')}</p>
          </div>
          <div className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
            <p className="font-medium">{t('fundTransfer.reversePreview')}</p>
            <p className="mt-1 tabular-nums">{formatPaise(row.amountPaise, language)}</p>
            <p className="text-muted-foreground">
              {row.sourceName ?? row.sourceAccountId} → {row.destinationName ?? row.destinationAccountId}
            </p>
            <p className="text-muted-foreground">
              {row.businessDate ? formatBusinessDate(row.businessDate, i18n.language) : '—'}
            </p>
          </div>
          <FormField label={t('fundTransfer.reverseReasonLabel')}>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t('fundTransfer.reverseReasonPlaceholder')}
              maxLength={500}
              disabled={mutation.isPending}
            />
          </FormField>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={mutation.isPending}
            />
            <span>{t('fundTransfer.reverseConfirmCheck')}</span>
          </label>
          <FormField label={t('fundTransfer.reverseConfirmPhraseLabel')}>
            <Input
              value={confirmPhrase}
              onChange={(event) => setConfirmPhrase(event.target.value)}
              placeholder="REVERSE"
              autoComplete="off"
              disabled={mutation.isPending}
            />
          </FormField>
          <p className="text-xs text-muted-foreground">{t('fundTransfer.reverseConfirmPhraseHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              disabled={!reverseReady || mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? t('common.loading') : t('fundTransfer.reverseSubmit')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => setShowReverse(false)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </section>
      ) : null}
    </PageContainer>
  )
}
