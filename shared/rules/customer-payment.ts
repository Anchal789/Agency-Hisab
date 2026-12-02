/**
 * Pure Stage 5A payment, credit, and allocation checks.
 * No Firebase, Firestore, or UI access.
 */
import { normalizeWhitespace } from '../models/customer'
import type { CustomerPaymentSnapshot } from '../models/customer-payments'
import { validateHisabBusinessDate } from './hisab-date'

export type PaymentPlanCode =
  | 'duplicate_allocation_target'
  | 'invalid_amount'
  | 'allocation_exceeds_payment'
  | 'walk_in_overpayment'
  | 'allocation_not_money'
  | 'obligation_changed'
  | 'customer_mismatch'
  | 'opening_or_date_invalid'

export type AllocationObligation = {
  obligationId: string
  kind: string
  status: string
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  customerId: string | null
  customerKind: 'registered' | 'custom' | null
  customerName: string | null
  recordScope: 'operational' | 'opening' | string
  openingSessionId: string | null
  openingGenerationId: string | null
}

export type PaymentPayer = {
  customerKind: 'registered' | 'custom'
  customerId: string | null
  /** Normalized custom name. Required for custom payers. */
  customCustomerName: string | null
}

export type PublicationPointer = {
  publishedSessionId: string
  publishedGenerationId: string
}

const MONEY_KIND = 'money'

export function isPositiveIntegerPaise(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** First repeated obligation id, if any. Does not sum amounts. */
export function duplicateObligationId(obligationIds: readonly string[]): string | null {
  const seen = new Set<string>()
  for (const id of obligationIds) {
    if (seen.has(id)) return id
    seen.add(id)
  }
  return null
}

/** D3: only an explicit true blocks posting or refund. False and absence do not. */
export function postingBlockedByReconciliation(needsReconciliation: unknown): boolean {
  return needsReconciliation === true
}

export function paymentBusinessDateCode(input: {
  selected: string
  financialOpeningDate: string
  today: string
}): 'opening_or_date_invalid' | null {
  const result = validateHisabBusinessDate(input)
  return result.ok ? null : 'opening_or_date_invalid'
}

export function registeredCustomerSnapshot(customer: {
  status: string
  displayName?: string | null
  firstName?: string | null
  lastName?: string | null
  consumerNumber?: string | null
}): { ok: true; snapshot: CustomerPaymentSnapshot } | { ok: false; code: 'customer_not_eligible' } {
  if (customer.status !== 'active') return { ok: false, code: 'customer_not_eligible' }
  const fromDisplay = typeof customer.displayName === 'string' ? normalizeWhitespace(customer.displayName) : ''
  const fromParts = normalizeWhitespace(`${customer.firstName ?? ''} ${customer.lastName ?? ''}`)
  const displayName = fromDisplay || fromParts
  if (!displayName) return { ok: false, code: 'customer_not_eligible' }
  const consumerNumber =
    typeof customer.consumerNumber === 'string' && customer.consumerNumber.trim()
      ? customer.consumerNumber.trim()
      : null
  return { ok: true, snapshot: { displayName, consumerNumber } }
}

export function customCustomerSnapshot(
  customCustomerName: string,
): { ok: true; snapshot: CustomerPaymentSnapshot } | { ok: false; code: 'customer_not_eligible' } {
  const displayName = normalizeWhitespace(customCustomerName)
  if (!displayName) return { ok: false, code: 'customer_not_eligible' }
  return { ok: true, snapshot: { displayName, consumerNumber: null } }
}

export function obligationEligibleForAllocation(input: {
  obligation: AllocationObligation
  payer: PaymentPayer
  publication: PublicationPointer
}): PaymentPlanCode | null {
  const { obligation, payer, publication } = input
  if (obligation.kind !== MONEY_KIND) return 'allocation_not_money'
  if (obligation.recordScope === 'operational') {
    // eligible scope
  } else if (
    obligation.recordScope === 'opening' &&
    obligation.openingSessionId === publication.publishedSessionId &&
    obligation.openingGenerationId === publication.publishedGenerationId
  ) {
    // published opening receivable
  } else {
    return 'opening_or_date_invalid'
  }
  if (payer.customerKind === 'registered') {
    if (!payer.customerId || obligation.customerId !== payer.customerId) return 'customer_mismatch'
  } else if (
    obligation.customerId != null ||
    obligation.customerKind !== 'custom' ||
    !payer.customCustomerName ||
    obligation.customerName !== payer.customCustomerName
  ) {
    return 'customer_mismatch'
  }
  if (obligation.status !== 'open' && obligation.status !== 'partial') return 'obligation_changed'
  if (
    !Number.isSafeInteger(obligation.originalAmountPaise) ||
    !Number.isSafeInteger(obligation.settledAmountPaise) ||
    !Number.isSafeInteger(obligation.outstandingAmountPaise) ||
    obligation.outstandingAmountPaise <= 0 ||
    obligation.outstandingAmountPaise !== obligation.originalAmountPaise - obligation.settledAmountPaise
  ) {
    return 'obligation_changed'
  }
  return null
}

export function planPaymentAllocations(input: {
  amountPaise: number
  payer: PaymentPayer
  lines: ReadonlyArray<{ obligationId: string; amountPaise: number }>
  obligations: ReadonlyArray<AllocationObligation>
  publication: PublicationPointer
}):
  | { ok: true; validatedSum: number; creditCreatedPaise: number }
  | { ok: false; code: PaymentPlanCode } {
  if (duplicateObligationId(input.lines.map((line) => line.obligationId))) {
    return { ok: false, code: 'duplicate_allocation_target' }
  }
  if (!isPositiveIntegerPaise(input.amountPaise)) return { ok: false, code: 'invalid_amount' }

  let validatedSum = 0
  for (const line of input.lines) {
    if (!isPositiveIntegerPaise(line.amountPaise)) return { ok: false, code: 'invalid_amount' }
    const obligation = input.obligations.find((row) => row.obligationId === line.obligationId)
    if (!obligation) return { ok: false, code: 'obligation_changed' }
    const eligibility = obligationEligibleForAllocation({
      obligation,
      payer: input.payer,
      publication: input.publication,
    })
    if (eligibility) return { ok: false, code: eligibility }
    if (line.amountPaise > obligation.outstandingAmountPaise) return { ok: false, code: 'obligation_changed' }
    const next = validatedSum + line.amountPaise
    if (!Number.isSafeInteger(next)) return { ok: false, code: 'invalid_amount' }
    validatedSum = next
  }

  if (validatedSum > input.amountPaise) return { ok: false, code: 'allocation_exceeds_payment' }
  const creditCreatedPaise = input.amountPaise - validatedSum
  if (input.payer.customerKind === 'custom' && creditCreatedPaise > 0) {
    return { ok: false, code: 'walk_in_overpayment' }
  }
  return { ok: true, validatedSum, creditCreatedPaise }
}

export function planCreditApplications(input: {
  lines: ReadonlyArray<{ obligationId: string; amountPaise: number }>
  creditOutstandingPaise: number
  payer: PaymentPayer & { customerKind: 'registered'; customerId: string }
  obligations: ReadonlyArray<AllocationObligation>
  publication: PublicationPointer
}):
  | { ok: true; totalPaise: number }
  | { ok: false; code: PaymentPlanCode | 'credit_insufficient' } {
  if (duplicateObligationId(input.lines.map((line) => line.obligationId))) {
    return { ok: false, code: 'duplicate_allocation_target' }
  }
  if (!Number.isSafeInteger(input.creditOutstandingPaise) || input.creditOutstandingPaise < 0) {
    return { ok: false, code: 'credit_insufficient' }
  }
  let totalPaise = 0
  for (const line of input.lines) {
    if (!isPositiveIntegerPaise(line.amountPaise)) return { ok: false, code: 'invalid_amount' }
    const obligation = input.obligations.find((row) => row.obligationId === line.obligationId)
    if (!obligation) return { ok: false, code: 'obligation_changed' }
    const eligibility = obligationEligibleForAllocation({
      obligation,
      payer: input.payer,
      publication: input.publication,
    })
    if (eligibility) return { ok: false, code: eligibility }
    if (line.amountPaise > obligation.outstandingAmountPaise) return { ok: false, code: 'obligation_changed' }
    const next = totalPaise + line.amountPaise
    if (!Number.isSafeInteger(next)) return { ok: false, code: 'invalid_amount' }
    totalPaise = next
  }
  if (totalPaise <= 0) return { ok: false, code: 'invalid_amount' }
  if (totalPaise > input.creditOutstandingPaise) return { ok: false, code: 'credit_insufficient' }
  return { ok: true, totalPaise }
}

export type MoneySettlement = {
  settledAmountPaise: number
  outstandingAmountPaise: number
  status: 'partial' | 'settled'
}

/** Next money-obligation amounts. Does not reopen a settled obligation. */
export function nextMoneySettlement(input: {
  kind: string
  status: string
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  amountPaise: number
}): { ok: true; next: MoneySettlement } | { ok: false; code: 'allocation_not_money' | 'obligation_changed' } {
  if (input.kind !== MONEY_KIND) return { ok: false, code: 'allocation_not_money' }
  if (input.status !== 'open' && input.status !== 'partial') return { ok: false, code: 'obligation_changed' }
  if (!isPositiveIntegerPaise(input.amountPaise) || input.amountPaise > input.outstandingAmountPaise) {
    return { ok: false, code: 'obligation_changed' }
  }
  const settledAmountPaise = input.settledAmountPaise + input.amountPaise
  const outstandingAmountPaise = input.outstandingAmountPaise - input.amountPaise
  if (!Number.isSafeInteger(settledAmountPaise) || !Number.isSafeInteger(outstandingAmountPaise)) {
    return { ok: false, code: 'obligation_changed' }
  }
  if (outstandingAmountPaise !== input.originalAmountPaise - settledAmountPaise) {
    return { ok: false, code: 'obligation_changed' }
  }
  return {
    ok: true,
    next: {
      settledAmountPaise,
      outstandingAmountPaise,
      status: outstandingAmountPaise === 0 ? 'settled' : 'partial',
    },
  }
}

export type CreditBalance = {
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  status: 'open' | 'settled'
}

export function nextCreditAfterCreate(
  current: CreditBalance | null,
  creditCreatedPaise: number,
): { ok: true; next: CreditBalance } | { ok: false; code: 'invalid_amount' } {
  if (!isPositiveIntegerPaise(creditCreatedPaise)) return { ok: false, code: 'invalid_amount' }
  const originalAmountPaise = (current?.originalAmountPaise ?? 0) + creditCreatedPaise
  const settledAmountPaise = current?.settledAmountPaise ?? 0
  const outstandingAmountPaise = (current?.outstandingAmountPaise ?? 0) + creditCreatedPaise
  if (
    !Number.isSafeInteger(originalAmountPaise) ||
    !Number.isSafeInteger(outstandingAmountPaise) ||
    outstandingAmountPaise !== originalAmountPaise - settledAmountPaise
  ) {
    return { ok: false, code: 'invalid_amount' }
  }
  return {
    ok: true,
    next: {
      originalAmountPaise,
      settledAmountPaise,
      outstandingAmountPaise,
      status: 'open',
    },
  }
}

export function nextCreditAfterConsume(
  current: CreditBalance,
  amountPaise: number,
): { ok: true; next: CreditBalance } | { ok: false; code: 'credit_insufficient' | 'invalid_amount' } {
  if (!isPositiveIntegerPaise(amountPaise)) return { ok: false, code: 'invalid_amount' }
  if (amountPaise > current.outstandingAmountPaise) return { ok: false, code: 'credit_insufficient' }
  const settledAmountPaise = current.settledAmountPaise + amountPaise
  const outstandingAmountPaise = current.outstandingAmountPaise - amountPaise
  if (
    !Number.isSafeInteger(settledAmountPaise) ||
    !Number.isSafeInteger(outstandingAmountPaise) ||
    outstandingAmountPaise !== current.originalAmountPaise - settledAmountPaise
  ) {
    return { ok: false, code: 'invalid_amount' }
  }
  return {
    ok: true,
    next: {
      originalAmountPaise: current.originalAmountPaise,
      settledAmountPaise,
      outstandingAmountPaise,
      status: outstandingAmountPaise === 0 ? 'settled' : 'open',
    },
  }
}
