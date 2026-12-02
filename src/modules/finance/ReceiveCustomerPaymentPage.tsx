import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { businessDateInTimeZone, AGENCY_TIME_ZONE } from '@shared/calculations/business-date'
import { destinationsForPaymentMethod } from '@shared/rules/payment-destinations'
import { previewCustomerPaymentEntry } from '@shared/rules/hisab-customer-entry'
import { canViewCustomerDues, canViewHisabBalances, canViewWalkInPayment } from '@shared/rules/permissions'
import { formatPaise, MoneyFormatError, rupeesToPaise } from '@shared/models/money'
import { useAuth } from '@/app/providers/AuthProvider'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { FormField } from '@/components/forms/FormField'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CustomerPicker } from '@/modules/godown/CustomerPicker'
import type { CustomerDoc } from '@shared/models/customer'
import { callableErrorMessage } from '@/services/errors'
import { getCustomerDueDetail } from '@/services/api/finance-customer-dues'
import { receiveCustomerPayment } from '@/services/api/finance-customer-payments'
import { getMainHisabDashboard } from '@/services/api/finance-hisab'
import { useAgencySettings } from '@/modules/finance/use-agency-settings'

const selectClass = 'flex h-11 w-full rounded-md border border-border bg-card px-3 text-sm'

function newId(): string {
  return crypto.randomUUID()
}

export function ReceiveCustomerPaymentPage() {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const { role, profile } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [search] = useSearchParams()
  const canPay = Boolean(role && profile && canViewWalkInPayment(role, profile.permissions))
  const canRegistered = Boolean(role && profile && canViewCustomerDues(role, profile.permissions))
  const canReadHisab = Boolean(role && profile && canViewHisabBalances(role, profile.permissions))

  const presetCustomerId = search.get('customerId')
  const [customerKind, setCustomerKind] = useState<'registered' | 'custom'>(
    canRegistered ? 'registered' : 'custom',
  )
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDoc | null>(null)
  const [customName, setCustomName] = useState('')
  const [amountRupees, setAmountRupees] = useState('')
  const [allocationRupees, setAllocationRupees] = useState<Record<string, string>>({})
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [destinationAccountId, setDestinationAccountId] = useState('')
  const [businessDate, setBusinessDate] = useState(search.get('date') ?? '')
  const [note, setNote] = useState('')
  const [reference, setReference] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const attemptRef = useRef<{ fingerprint: string; idempotencyKey: string; transactionId: string } | null>(null)

  const agencyQuery = useAgencySettings()
  const dashboardQuery = useQuery({
    queryKey: ['main-hisab-dashboard', 'receive-payment'],
    queryFn: () => getMainHisabDashboard(),
    enabled: canPay && canReadHisab,
  })

  const registeredCustomerId =
    customerKind === 'registered' ? selectedCustomer?.id ?? presetCustomerId ?? '' : ''

  const dueQuery = useQuery({
    queryKey: ['customer-due-detail', registeredCustomerId, 'payment'],
    enabled: canRegistered && customerKind === 'registered' && Boolean(registeredCustomerId),
    queryFn: () => getCustomerDueDetail({ customerId: registeredCustomerId }),
  })

  const methods = useMemo(
    () => (agencyQuery.data?.paymentMethods ?? []).filter((row) => row.active),
    [agencyQuery.data?.paymentMethods],
  )
  const selectedMethod = methods.find((row) => row.id === paymentMethodId) ?? null
  const destinations = useMemo(
    () => destinationsForPaymentMethod(selectedMethod, agencyQuery.data?.receivingAccounts ?? []),
    [selectedMethod, agencyQuery.data?.receivingAccounts],
  )

  const fallbackToday = businessDateInTimeZone(new Date(), AGENCY_TIME_ZONE)
  const effectiveDate = businessDate || dashboardQuery.data?.today || fallbackToday
  const customerLabel =
    customerKind === 'custom'
      ? customName.trim()
      : selectedCustomer?.displayName || dueQuery.data?.customer.displayName || '—'

  const parsedAmount = useMemo(() => {
    try {
      return amountRupees.trim() ? rupeesToPaise(amountRupees) : null
    } catch {
      return null
    }
  }, [amountRupees])

  const allocationLines = useMemo(() => {
    if (customerKind !== 'registered') return []
    const obligations = dueQuery.data?.obligations ?? []
    const lines: Array<{ obligationId: string; amountPaise: number }> = []
    for (const row of obligations) {
      const raw = allocationRupees[row.obligationId]?.trim() ?? ''
      if (!raw) continue
      try {
        const amountPaise = rupeesToPaise(raw)
        if (amountPaise > 0) lines.push({ obligationId: row.obligationId, amountPaise })
      } catch {
        return null
      }
    }
    return lines
  }, [allocationRupees, customerKind, dueQuery.data?.obligations])

  const preview =
    parsedAmount != null && allocationLines
      ? previewCustomerPaymentEntry({
          customerKind,
          amountPaise: parsedAmount,
          allocationPaise: allocationLines.map((line) => line.amountPaise),
        })
      : null

  const fingerprint = JSON.stringify({
    customerKind,
    registeredCustomerId,
    customName: customName.trim(),
    amountPaise: parsedAmount,
    lines: allocationLines,
    paymentMethodId,
    destinationAccountId,
    effectiveDate,
    note: note.trim(),
    reference: reference.trim(),
  })

  const ready =
    canPay &&
    Boolean(effectiveDate) &&
    Boolean(paymentMethodId) &&
    Boolean(destinationAccountId) &&
    parsedAmount != null &&
    allocationLines != null &&
    preview?.ok === true &&
    (customerKind === 'custom' ? customName.trim().length > 0 : Boolean(registeredCustomerId))

  const mutation = useMutation({
    mutationFn: () => {
      if (!ready || !preview || !preview.ok || !allocationLines || parsedAmount == null) {
        throw new Error('incomplete')
      }
      if (!attemptRef.current || attemptRef.current.fingerprint !== fingerprint) {
        attemptRef.current = {
          fingerprint,
          idempotencyKey: newId(),
          transactionId: newId(),
        }
      }
      return receiveCustomerPayment({
        idempotencyKey: attemptRef.current.idempotencyKey,
        transactionId: attemptRef.current.transactionId,
        customerKind,
        customerId: customerKind === 'registered' ? registeredCustomerId : null,
        customCustomerName: customerKind === 'custom' ? customName.trim() : null,
        amountPaise: parsedAmount,
        paymentMethodId,
        destinationAccountId,
        businessDate: effectiveDate,
        note: note.trim() || null,
        reference: reference.trim() || null,
        proposedAllocations: allocationLines,
      })
    },
    onSuccess: async (result) => {
      toast.success(
        result.status === 'pending_approval'
          ? t('receivePayment.pendingSaved')
          : t('receivePayment.postedSaved', { amount: formatPaise(result.amountPaise, language) }),
      )
      attemptRef.current = null
      setConfirmOpen(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['main-hisab-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['hisab-cashbook'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-due-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-dues'] }),
      ])
      navigate(`/hisab/payments/${result.transactionId}`)
    },
    onError: (error) => {
      toast.error(callableErrorMessage(error, t))
    },
  })

  if (!canPay) {
    return (
      <PageContainer>
        <ErrorState title={t('errors.forbiddenTitle')} description={t('errors.forbiddenBody')} />
      </PageContainer>
    )
  }

  if (agencyQuery.isLoading || (canReadHisab && dashboardQuery.isLoading)) {
    return (
      <PageContainer>
        <LoadingState label={t('common.loading')} />
      </PageContainer>
    )
  }

  if (agencyQuery.isError || (canReadHisab && dashboardQuery.isError) || dashboardQuery.data?.needsOpening) {
    return (
      <PageContainer>
        <ErrorState
          title={t('receivePayment.loadError')}
          description={
            dashboardQuery.data?.needsOpening
              ? t('mainHisab.notPublishedBody')
              : callableErrorMessage(agencyQuery.error ?? dashboardQuery.error, t)
          }
        />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <PageHeader
        title={t('receivePayment.title')}
        description={t('receivePayment.subtitle')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/hisab">{t('mainHisab.backToHisab')}</Link>
          </Button>
        }
      />

      <form
        className="mx-auto flex max-w-2xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || mutation.isPending) return
          setConfirmOpen(true)
        }}
      >
        {canRegistered ? (
          <FormField label={t('receivePayment.customerKind')}>
            <select
              className={selectClass}
              value={customerKind}
              data-testid="receive-customer-kind"
              onChange={(event) => {
                setCustomerKind(event.target.value === 'custom' ? 'custom' : 'registered')
                setAllocationRupees({})
              }}
            >
              <option value="registered">{t('receivePayment.registered')}</option>
              <option value="custom">{t('receivePayment.walkIn')}</option>
            </select>
          </FormField>
        ) : (
          <p className="text-sm text-muted-foreground">{t('receivePayment.walkInOnly')}</p>
        )}

        {customerKind === 'registered' && canRegistered ? (
          presetCustomerId && !selectedCustomer && dueQuery.data ? (
            <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm font-medium">
              {dueQuery.data.customer.displayName}
              {dueQuery.data.customer.consumerNumber ? ` · ${dueQuery.data.customer.consumerNumber}` : ''}
            </p>
          ) : (
            <CustomerPicker
              selected={selectedCustomer}
              onSelect={(customer) => {
                setSelectedCustomer(customer)
                setAllocationRupees({})
              }}
              onClear={() => {
                setSelectedCustomer(null)
                setAllocationRupees({})
              }}
            />
          )
        ) : (
          <FormField label={t('receivePayment.walkInName')}>
            <Input
              value={customName}
              onChange={(event) => setCustomName(event.target.value)}
              maxLength={120}
              data-testid="receive-walkin-name"
            />
          </FormField>
        )}

        {customerKind === 'registered' && registeredCustomerId ? (
          dueQuery.isLoading ? (
            <LoadingState label={t('common.loading')} />
          ) : dueQuery.isError ? (
            <ErrorState title={t('receivePayment.duesError')} description={callableErrorMessage(dueQuery.error, t)} />
          ) : (
            <section className="space-y-3 rounded-xl border border-border bg-card p-4">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <p>
                  {t('dues.totalOutstanding')}:{' '}
                  <span className="font-semibold tabular-nums">
                    {formatPaise(dueQuery.data?.totalOutstandingPaise ?? 0, language)}
                  </span>
                </p>
                <p>
                  {t('dues.creditAvailable')}:{' '}
                  <span className="font-semibold tabular-nums">
                    {formatPaise(dueQuery.data?.credit?.outstandingAmountPaise ?? 0, language)}
                  </span>
                </p>
              </div>
              <p className="text-xs text-muted-foreground">{t('receivePayment.creditSeparate')}</p>
              {(dueQuery.data?.obligations.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">{t('receivePayment.noObligations')}</p>
              ) : (
                <ul className="space-y-3">
                  {dueQuery.data?.obligations.map((row) => (
                    <li key={row.obligationId} className="grid gap-2 sm:grid-cols-[1fr_8rem] sm:items-end">
                      <div>
                        <p className="text-sm font-medium">{row.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {t('dues.outstanding')} {formatPaise(row.outstandingAmountPaise, language)}
                        </p>
                      </div>
                      <Input
                        inputMode="decimal"
                        placeholder={t('receivePayment.allocate')}
                        value={allocationRupees[row.obligationId] ?? ''}
                        data-testid={`receive-allocation-${row.obligationId}`}
                        onChange={(event) =>
                          setAllocationRupees((current) => ({
                            ...current,
                            [row.obligationId]: event.target.value,
                          }))
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )
        ) : null}

        <FormField label={t('receivePayment.amount')}>
          <Input
            inputMode="decimal"
            value={amountRupees}
            data-testid="receive-amount"
            onChange={(event) => setAmountRupees(event.target.value)}
          />
        </FormField>

        <FormField label={t('receivePayment.method')}>
          <select
            className={selectClass}
            value={paymentMethodId}
            data-testid="receive-method"
            onChange={(event) => {
              const nextMethod = methods.find((row) => row.id === event.target.value) ?? null
              const allowed = destinationsForPaymentMethod(nextMethod, agencyQuery.data?.receivingAccounts ?? [])
              setPaymentMethodId(event.target.value)
              setDestinationAccountId((current) =>
                allowed.some((row) => row.id === current) ? current : '',
              )
            }}
          >
            <option value="">{t('receivePayment.selectMethod')}</option>
            {methods.map((method) => (
              <option key={method.id} value={method.id}>
                {method.name}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={t('receivePayment.destination')}>
          <select
            className={selectClass}
            value={destinationAccountId}
            data-testid="receive-destination"
            onChange={(event) => setDestinationAccountId(event.target.value)}
          >
            <option value="">{t('receivePayment.selectDestination')}</option>
            {destinations.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </FormField>

        <FormField label={t('mainHisab.businessDate')}>
          <Input
            type="date"
            value={effectiveDate}
            min={dashboardQuery.data?.financialOpeningDate ?? undefined}
            max={dashboardQuery.data?.today ?? undefined}
            onChange={(event) => setBusinessDate(event.target.value)}
          />
        </FormField>

        <FormField label={t('receivePayment.note')}>
          <Input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
        </FormField>
        <FormField label={t('receivePayment.reference')}>
          <Input value={reference} maxLength={500} onChange={(event) => setReference(event.target.value)} />
        </FormField>

        {preview && !preview.ok ? (
          <p className="text-sm text-destructive" data-testid="receive-preview-error">
            {preview.code === 'walk_in_overpayment'
              ? t('receivePayment.walkInCreditBlocked')
              : preview.code === 'allocation_exceeds_amount'
                ? t('receivePayment.allocationExceeds')
                : t('receivePayment.invalidAmount')}
          </p>
        ) : null}
        {preview?.ok && preview.creditCreatedPaise > 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="receive-credit-preview">
            {t('receivePayment.creditPreview', { amount: formatPaise(preview.creditCreatedPaise, language) })}
          </p>
        ) : null}
        {amountRupees.trim() && parsedAmount == null ? (
          <p className="text-sm text-destructive">{t('receivePayment.invalidAmount')}</p>
        ) : null}

        <Button type="submit" disabled={!ready || mutation.isPending} data-testid="receive-submit">
          {t('receivePayment.submit')}
        </Button>
      </form>

      <ConfirmationDialog
        open={confirmOpen}
        title={t('receivePayment.confirmTitle')}
        description={t('receivePayment.confirmBody', {
          customer: customerLabel,
          amount: parsedAmount != null ? formatPaise(parsedAmount, language) : '—',
        })}
        confirmLabel={t('receivePayment.submit')}
        pending={mutation.isPending}
        onOpenChange={(open) => {
          if (!mutation.isPending) setConfirmOpen(open)
        }}
        onConfirm={() => {
          if (mutation.isPending) return
          try {
            if (amountRupees.trim()) rupeesToPaise(amountRupees)
          } catch (error) {
            if (error instanceof MoneyFormatError) {
              toast.error(t('receivePayment.invalidAmount'))
              return
            }
            throw error
          }
          mutation.mutate()
        }}
      />
    </PageContainer>
  )
}
