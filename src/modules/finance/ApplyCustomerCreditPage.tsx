import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { businessDateInTimeZone, AGENCY_TIME_ZONE } from '@shared/calculations/business-date'
import { previewCreditApplicationEntry } from '@shared/rules/hisab-customer-entry'
import { canViewCustomerDues, canViewHisabBalances } from '@shared/rules/permissions'
import { formatPaise, rupeesToPaise } from '@shared/models/money'
import type { CustomerDoc } from '@shared/models/customer'
import { useAuth } from '@/app/providers/AuthProvider'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CustomerPicker } from '@/modules/godown/CustomerPicker'
import { callableErrorMessage } from '@/services/errors'
import { applyCustomerCredit } from '@/services/api/finance-customer-payments'
import { getCustomerDueDetail } from '@/services/api/finance-customer-dues'
import { getMainHisabDashboard } from '@/services/api/finance-hisab'

function newId(): string {
  return crypto.randomUUID()
}

export function ApplyCustomerCreditPage() {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const { role, profile } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [search] = useSearchParams()
  const allowed = Boolean(role && profile && canViewCustomerDues(role, profile.permissions))
  const canReadHisab = Boolean(role && profile && canViewHisabBalances(role, profile.permissions))
  const presetCustomerId = search.get('customerId')
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDoc | null>(null)
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [businessDate, setBusinessDate] = useState(search.get('date') ?? '')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const attemptRef = useRef<{ fingerprint: string; idempotencyKey: string; transactionId: string } | null>(null)

  const customerId = selectedCustomer?.id ?? presetCustomerId ?? ''
  const dashboardQuery = useQuery({
    queryKey: ['main-hisab-dashboard', 'apply-credit'],
    queryFn: () => getMainHisabDashboard(),
    enabled: allowed && canReadHisab,
  })
  const dueQuery = useQuery({
    queryKey: ['customer-due-detail', customerId, 'credit-apply'],
    enabled: allowed && Boolean(customerId),
    queryFn: () => getCustomerDueDetail({ customerId }),
  })

  const effectiveDate = businessDate || dashboardQuery.data?.today || businessDateInTimeZone(new Date(), AGENCY_TIME_ZONE)
  const creditAvailable = dueQuery.data?.credit?.outstandingAmountPaise ?? 0

  const lines = useMemo(() => {
    const obligations = dueQuery.data?.obligations ?? []
    const next: Array<{ obligationId: string; amountPaise: number }> = []
    for (const row of obligations) {
      const raw = amounts[row.obligationId]?.trim() ?? ''
      if (!raw) continue
      try {
        const amountPaise = rupeesToPaise(raw)
        if (amountPaise > 0) next.push({ obligationId: row.obligationId, amountPaise })
      } catch {
        return null
      }
    }
    return next
  }, [amounts, dueQuery.data?.obligations])

  const preview =
    lines == null
      ? null
      : previewCreditApplicationEntry({
          creditAvailablePaise: creditAvailable,
          applicationPaise: lines.map((line) => line.amountPaise),
        })

  const fingerprint = JSON.stringify({ customerId, effectiveDate, lines })
  const ready = Boolean(customerId) && Boolean(effectiveDate) && preview?.ok === true

  const mutation = useMutation({
    mutationFn: () => {
      if (!ready || !preview || !preview.ok || !lines) throw new Error('incomplete')
      if (!attemptRef.current || attemptRef.current.fingerprint !== fingerprint) {
        attemptRef.current = { fingerprint, idempotencyKey: newId(), transactionId: newId() }
      }
      return applyCustomerCredit({
        idempotencyKey: attemptRef.current.idempotencyKey,
        transactionId: attemptRef.current.transactionId,
        customerId,
        businessDate: effectiveDate,
        proposedApplications: lines,
      })
    },
    onSuccess: async (result) => {
      toast.success(
        result.status === 'pending_approval' ? t('applyCredit.pendingSaved') : t('applyCredit.postedSaved'),
      )
      attemptRef.current = null
      setConfirmOpen(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['customer-due-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-dues'] }),
        queryClient.invalidateQueries({ queryKey: ['main-hisab-dashboard'] }),
      ])
      navigate(`/hisab/payments/${result.transactionId}`)
    },
    onError: (error) => toast.error(callableErrorMessage(error, t)),
  })

  if (!allowed) {
    return (
      <PageContainer>
        <ErrorState title={t('errors.forbiddenTitle')} description={t('errors.forbiddenBody')} />
      </PageContainer>
    )
  }

  if (canReadHisab && dashboardQuery.isLoading) {
    return (
      <PageContainer>
        <LoadingState label={t('common.loading')} />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <PageHeader
        title={t('applyCredit.title')}
        description={t('applyCredit.subtitle')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/hisab">{t('mainHisab.backToHisab')}</Link>
          </Button>
        }
      />

      <div className="mx-auto flex max-w-2xl flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t('applyCredit.noCash')}</p>
        {!presetCustomerId || selectedCustomer ? (
          <CustomerPicker
            selected={selectedCustomer}
            onSelect={(customer) => {
              setSelectedCustomer(customer)
              setAmounts({})
            }}
            onClear={() => {
              setSelectedCustomer(null)
              setAmounts({})
            }}
          />
        ) : dueQuery.data ? (
          <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm font-medium">
            {dueQuery.data.customer.displayName}
          </p>
        ) : null}

        {customerId && dueQuery.isLoading ? <LoadingState label={t('common.loading')} /> : null}
        {customerId && dueQuery.isError ? (
          <ErrorState title={t('applyCredit.loadError')} description={callableErrorMessage(dueQuery.error, t)} />
        ) : null}

        {dueQuery.data ? (
          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <p className="text-sm">
              {t('dues.creditAvailable')}:{' '}
              <span className="font-semibold tabular-nums">{formatPaise(creditAvailable, language)}</span>
            </p>
            {(dueQuery.data.obligations.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">{t('applyCredit.noObligations')}</p>
            ) : (
              <ul className="space-y-3">
                {dueQuery.data.obligations.map((row) => (
                  <li key={row.obligationId} className="grid gap-2 sm:grid-cols-[1fr_8rem] sm:items-end">
                    <div>
                      <p className="text-sm font-medium">{row.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {t('dues.outstanding')} {formatPaise(row.outstandingAmountPaise, language)}
                      </p>
                    </div>
                    <Input
                      inputMode="decimal"
                      value={amounts[row.obligationId] ?? ''}
                      data-testid={`apply-line-${row.obligationId}`}
                      onChange={(event) =>
                        setAmounts((current) => ({ ...current, [row.obligationId]: event.target.value }))
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        <label className="flex flex-col gap-2 text-sm">
          <span>{t('mainHisab.businessDate')}</span>
          <Input
            type="date"
            value={effectiveDate}
            min={dashboardQuery.data?.financialOpeningDate ?? undefined}
            max={dashboardQuery.data?.today ?? undefined}
            onChange={(event) => setBusinessDate(event.target.value)}
          />
        </label>

        {preview && !preview.ok ? (
          <p className="text-sm text-destructive">
            {preview.code === 'exceeds_credit'
              ? t('applyCredit.exceedsCredit')
              : preview.code === 'empty'
                ? t('applyCredit.empty')
                : t('receivePayment.invalidAmount')}
          </p>
        ) : null}

        <Button type="button" disabled={!ready || mutation.isPending} onClick={() => setConfirmOpen(true)}>
          {t('applyCredit.submit')}
        </Button>
      </div>

      <ConfirmationDialog
        open={confirmOpen}
        title={t('applyCredit.confirmTitle')}
        description={t('applyCredit.confirmBody', {
          customer: dueQuery.data?.customer.displayName ?? selectedCustomer?.displayName ?? '—',
          amount: preview?.ok ? formatPaise(preview.totalPaise, language) : '—',
        })}
        confirmLabel={t('applyCredit.submit')}
        pending={mutation.isPending}
        onOpenChange={(open) => {
          if (!mutation.isPending) setConfirmOpen(open)
        }}
        onConfirm={() => {
          if (!mutation.isPending) mutation.mutate()
        }}
      />
    </PageContainer>
  )
}
