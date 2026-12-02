/**
 * Shared Stage 5A customer-payment validation and financial write helpers.
 * Used by Admin immediate post, staff pending submit, and Admin approval.
 * Does not change Phase 5.0 / 5F ledger helpers.
 */
import { FieldValue, type DocumentData, type Firestore, type Transaction } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import type { AgencySettingsDoc, PaymentMethod, ReceivingAccount } from '../../../shared/models/agency-config'
import { parseAgencySettings } from '../../../shared/models/agency-config'
import {
  CUSTOMER_PAYMENT_TIMEZONE,
  creditApplicationId,
  customerCreditObligationId,
  customerCreditRefundLedgerId,
  customerPaymentLedgerId,
  paymentAllocationId,
} from '../../../shared/models/customer-payments'
import { isDestinationCompatibleWithPaymentMethod } from '../../../shared/rules/payment-destinations'
import {
  customCustomerSnapshot,
  duplicateObligationId,
  isPositiveIntegerPaise,
  nextCreditAfterConsume,
  nextCreditAfterCreate,
  nextMoneySettlement,
  obligationEligibleForAllocation,
  paymentBusinessDateCode,
  planCreditApplications,
  planPaymentAllocations,
  postingBlockedByReconciliation,
  registeredCustomerSnapshot,
  type AllocationObligation,
  type CreditBalance,
  type PaymentPayer,
} from '../../../shared/rules/customer-payment'
import {
  commitBalanceDeltasInTx,
  commitLedgerLinesInTx,
  prepareBalanceDocsInTx,
  prepareLedgerLinesInTx,
} from './ledger-write'
import { sha256Hex } from './opening-context'

export type PaymentSnapshot = { displayName: string; consumerNumber: string | null }

export type ProposedLine = { obligationId: string; amountPaise: number }

export type ValidatedPaymentPlan = {
  publishedSessionId: string
  publishedGenerationId: string
  method: PaymentMethod
  account: ReceivingAccount
  customerId: string | null
  customerKind: 'registered' | 'custom'
  snapshot: PaymentSnapshot
  payer: PaymentPayer
  amountPaise: number
  businessDate: string
  paymentMethodId: string
  destinationAccountId: string
  note: string | null
  reference: string | null
  proposedAllocations: ProposedLine[]
  plan: { validatedSum: number; creditCreatedPaise: number }
  settlements: Array<{
    obligationId: string
    amountPaise: number
    next: { settledAmountPaise: number; outstandingAmountPaise: number; status: 'partial' | 'settled' }
  }>
  creditWrite: { id: string; created: boolean; businessDate: string; next: CreditBalance } | null
  balances: Map<string, DocumentData | null>
}

export function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

export function fail(status: functions.https.FunctionsErrorCode, code: string, message: string): never {
  throw new functions.https.HttpsError(status, message, { code })
}

export function paymentRequestHash(input: {
  actorUid: string
  customerKind: 'registered' | 'custom'
  customerId: string | null
  customCustomerName: string | null
  amountPaise: number
  businessDate: string
  destinationAccountId: string
  paymentMethodId: string
  allocations: ReadonlyArray<ProposedLine>
}): string {
  const allocations = input.allocations
    .map((line) => ({ obligationId: line.obligationId, amountPaise: line.amountPaise }))
    .sort((left, right) => left.obligationId.localeCompare(right.obligationId) || left.amountPaise - right.amountPaise)
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'receive_customer_payment',
      customerKind: input.customerKind,
      customerId: input.customerKind === 'registered' ? input.customerId : null,
      customCustomerName: input.customerKind === 'custom' ? input.customCustomerName : null,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate,
      destinationAccountId: input.destinationAccountId,
      paymentMethodId: input.paymentMethodId,
      allocations,
    }),
  )
}

export function creditApplicationRequestHash(input: {
  actorUid: string
  customerId: string
  businessDate: string
  applications: ReadonlyArray<ProposedLine>
}): string {
  const applications = input.applications
    .map((line) => ({ obligationId: line.obligationId, amountPaise: line.amountPaise }))
    .sort((left, right) => left.obligationId.localeCompare(right.obligationId) || left.amountPaise - right.amountPaise)
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'apply_customer_credit',
      customerId: input.customerId,
      businessDate: input.businessDate,
      applications,
    }),
  )
}

export function approvalRequestHash(input: {
  actorUid: string
  transactionId: string
  note: string | null
}): string {
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'approve_financial_transaction',
      transactionId: input.transactionId,
      note: input.note,
    }),
  )
}

export function rejectRequestHash(input: {
  actorUid: string
  transactionId: string
  reason: string
}): string {
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'reject_financial_transaction',
      transactionId: input.transactionId,
      reason: input.reason,
    }),
  )
}

export function asObligation(obligationId: string, data: DocumentData): AllocationObligation {
  const customerKind = data.customerKind === 'registered' || data.customerKind === 'custom' ? data.customerKind : null
  return {
    obligationId,
    kind: typeof data.kind === 'string' ? data.kind : '',
    status: typeof data.status === 'string' ? data.status : '',
    originalAmountPaise: Number(data.originalAmountPaise),
    settledAmountPaise: Number(data.settledAmountPaise),
    outstandingAmountPaise: Number(data.outstandingAmountPaise),
    customerId: typeof data.customerId === 'string' ? data.customerId : null,
    customerKind,
    customerName: typeof data.customerName === 'string' ? data.customerName : null,
    recordScope: typeof data.recordScope === 'string' ? data.recordScope : '',
    openingSessionId: typeof data.openingSessionId === 'string' ? data.openingSessionId : null,
    openingGenerationId: typeof data.openingGenerationId === 'string' ? data.openingGenerationId : null,
  }
}

export function asCreditBalance(data: DocumentData): CreditBalance | null {
  if (data.kind !== 'customer_credit') return null
  const status = data.status === 'settled' ? 'settled' : data.status === 'open' ? 'open' : null
  if (!status) return null
  return {
    originalAmountPaise: Number(data.originalAmountPaise),
    settledAmountPaise: Number(data.settledAmountPaise),
    outstandingAmountPaise: Number(data.outstandingAmountPaise),
    status,
  }
}

const PLAN_STATUS: Record<string, functions.https.FunctionsErrorCode> = {
  invalid_amount: 'invalid-argument',
  duplicate_allocation_target: 'failed-precondition',
  allocation_exceeds_payment: 'failed-precondition',
  walk_in_overpayment: 'failed-precondition',
  allocation_not_money: 'failed-precondition',
  obligation_changed: 'failed-precondition',
  customer_mismatch: 'failed-precondition',
  opening_or_date_invalid: 'failed-precondition',
  credit_insufficient: 'failed-precondition',
}

export const PLAN_MESSAGE: Record<string, string> = {
  invalid_amount: 'Invalid amount.',
  duplicate_allocation_target: 'Duplicate allocation target.',
  allocation_exceeds_payment: 'Allocations exceed the payment amount.',
  walk_in_overpayment: 'Walk-in payments cannot create customer credit.',
  allocation_not_money: 'Allocation target is not a money obligation.',
  obligation_changed: 'Obligation is no longer eligible for this amount.',
  customer_mismatch: 'Obligation does not belong to this customer.',
  opening_or_date_invalid: 'Opening publication or business date is not valid.',
  credit_insufficient: 'Customer credit is insufficient for this application.',
  destination_needs_reconciliation: 'Destination needs reconciliation.',
  destination_balance_missing: 'Destination balance is missing.',
  destination_balance_insufficient: 'Destination balance is insufficient for this refund.',
  destination_not_eligible: 'Payment method and destination are not an active compatible pair.',
  customer_not_eligible: 'Customer is not eligible.',
  ledger_conflict: 'Ledger integrity conflict for this payment.',
  credit_application_conflict: 'Credit application integrity conflict for this transaction.',
}

export function failPlan(code: string): never {
  fail(PLAN_STATUS[code] ?? 'failed-precondition', code, PLAN_MESSAGE[code] ?? 'Payment could not be posted.')
}

export function validationError(code: string): { code: string; message: string } {
  return { code, message: PLAN_MESSAGE[code] ?? 'Payment could not be posted.' }
}

/**
 * Validate a payment against live documents inside a transaction.
 * Staff pending submit sets enforceReconciliation false.
 * Admin post and approval set it true.
 */
export async function validateCustomerPaymentInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    customerKind: 'registered' | 'custom'
    customerId: string | null
    customCustomerName: string | null
    amountPaise: number
    paymentMethodId: string
    destinationAccountId: string
    businessDate: string
    note: string | null
    reference: string | null
    proposedAllocations: ProposedLine[]
    today: string
    enforceReconciliation: boolean
    /** When approving, refresh registered snapshot from the live customer document. */
    refreshRegisteredSnapshot: boolean
  },
): Promise<{ ok: true; value: ValidatedPaymentPlan } | { ok: false; code: string; message: string }> {
  if (duplicateObligationId(input.proposedAllocations.map((line) => line.obligationId))) {
    return { ok: false, ...validationError('duplicate_allocation_target') }
  }

  const [gateSnap, publicationSnap, agencySnap] = await Promise.all([
    tx.get(db.doc('financialOpeningGate/default')),
    tx.get(db.doc('financePublication/current')),
    tx.get(db.collection('settings').doc('agency')),
  ])
  const gateState = gateSnap.exists ? String(gateSnap.data()?.state ?? '') : 'not_opened'
  const publishedSessionId =
    typeof publicationSnap.data()?.publishedSessionId === 'string' ? publicationSnap.data()?.publishedSessionId : null
  const publishedGenerationId =
    typeof publicationSnap.data()?.publishedGenerationId === 'string'
      ? publicationSnap.data()?.publishedGenerationId
      : null
  if (gateState !== 'published' || !publishedSessionId || !publishedGenerationId) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
  if (!agency.financialOpeningDate) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }
  if (
    paymentBusinessDateCode({
      selected: input.businessDate,
      financialOpeningDate: agency.financialOpeningDate,
      today: input.today,
    })
  ) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  const method = agency.paymentMethods.find((row) => row.id === input.paymentMethodId) ?? null
  const account = agency.receivingAccounts.find((row) => row.id === input.destinationAccountId) ?? null
  if (!isDestinationCompatibleWithPaymentMethod(method, account) || !account || !method) {
    return { ok: false, ...validationError('destination_not_eligible') }
  }

  let customerId: string | null = null
  let snapshot: PaymentSnapshot
  if (input.customerKind === 'registered') {
    const customerSnap = await tx.get(db.collection('customers').doc(input.customerId ?? ''))
    if (!customerSnap.exists) {
      return { ok: false, ...validationError('customer_not_eligible') }
    }
    const customerData = customerSnap.data() ?? {}
    const registered = registeredCustomerSnapshot({
      status: typeof customerData.status === 'string' ? customerData.status : '',
      displayName: typeof customerData.displayName === 'string' ? customerData.displayName : null,
      firstName: typeof customerData.firstName === 'string' ? customerData.firstName : null,
      lastName: typeof customerData.lastName === 'string' ? customerData.lastName : null,
      consumerNumber: typeof customerData.consumerNumber === 'string' ? customerData.consumerNumber : null,
    })
    if (!registered.ok) return { ok: false, ...validationError(registered.code) }
    customerId = input.customerId ?? null
    snapshot = registered.snapshot
  } else {
    const custom = customCustomerSnapshot(input.customCustomerName ?? '')
    if (!custom.ok) return { ok: false, ...validationError(custom.code) }
    snapshot = custom.snapshot
  }
  void input.refreshRegisteredSnapshot

  const payer: PaymentPayer = {
    customerKind: input.customerKind,
    customerId,
    customCustomerName: input.customerKind === 'custom' ? snapshot.displayName : null,
  }

  const balances = await prepareBalanceDocsInTx(tx, db, [input.destinationAccountId])
  const destinationBalance = balances.get(input.destinationAccountId)
  if (!destinationBalance) {
    return { ok: false, ...validationError('destination_balance_missing') }
  }
  if (
    destinationBalance.publishedSessionId !== publishedSessionId ||
    destinationBalance.publishedGenerationId !== publishedGenerationId
  ) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }
  if (input.enforceReconciliation && postingBlockedByReconciliation(destinationBalance.needsReconciliation)) {
    return { ok: false, ...validationError('destination_needs_reconciliation') }
  }

  const obligations: AllocationObligation[] = []
  for (const line of input.proposedAllocations) {
    const obligationSnap = await tx.get(db.collection('obligations').doc(line.obligationId))
    if (!obligationSnap.exists) {
      return { ok: false, ...validationError('obligation_changed') }
    }
    const obligation = asObligation(line.obligationId, obligationSnap.data() ?? {})
    const eligibility = obligationEligibleForAllocation({
      obligation,
      payer,
      publication: { publishedSessionId, publishedGenerationId },
    })
    if (eligibility) return { ok: false, ...validationError(eligibility) }
    obligations.push(obligation)
  }

  const plan = planPaymentAllocations({
    amountPaise: input.amountPaise,
    payer,
    lines: input.proposedAllocations,
    obligations,
    publication: { publishedSessionId, publishedGenerationId },
  })
  if (!plan.ok) return { ok: false, ...validationError(plan.code) }

  const settlements: ValidatedPaymentPlan['settlements'] = []
  for (const line of input.proposedAllocations) {
    const obligation = obligations.find((row) => row.obligationId === line.obligationId)
    if (!obligation) return { ok: false, ...validationError('obligation_changed') }
    const next = nextMoneySettlement({
      kind: obligation.kind,
      status: obligation.status,
      originalAmountPaise: obligation.originalAmountPaise,
      settledAmountPaise: obligation.settledAmountPaise,
      outstandingAmountPaise: obligation.outstandingAmountPaise,
      amountPaise: line.amountPaise,
    })
    if (!next.ok) return { ok: false, ...validationError(next.code) }
    settlements.push({ obligationId: line.obligationId, amountPaise: line.amountPaise, next: next.next })
  }

  let creditWrite: ValidatedPaymentPlan['creditWrite'] = null
  if (plan.creditCreatedPaise > 0) {
    if (input.customerKind !== 'registered' || !customerId) {
      return { ok: false, ...validationError('walk_in_overpayment') }
    }
    const creditId = customerCreditObligationId(customerId)
    const creditSnap = await tx.get(db.collection('obligations').doc(creditId))
    if (creditSnap.exists && asCreditBalance(creditSnap.data() ?? {}) == null) {
      return { ok: false, ...validationError('obligation_changed') }
    }
    const current = creditSnap.exists ? asCreditBalance(creditSnap.data() ?? {}) : null
    const nextCredit = nextCreditAfterCreate(current, plan.creditCreatedPaise)
    if (!nextCredit.ok) return { ok: false, ...validationError(nextCredit.code) }
    const storedBusinessDate = creditSnap.data()?.businessDate
    creditWrite = {
      id: creditId,
      created: !creditSnap.exists,
      businessDate: typeof storedBusinessDate === 'string' ? storedBusinessDate : input.businessDate,
      next: nextCredit.next,
    }
  }

  return {
    ok: true,
    value: {
      publishedSessionId,
      publishedGenerationId,
      method,
      account,
      customerId,
      customerKind: input.customerKind,
      snapshot,
      payer,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate,
      paymentMethodId: input.paymentMethodId,
      destinationAccountId: input.destinationAccountId,
      note: input.note,
      reference: input.reference,
      proposedAllocations: input.proposedAllocations.map((line) => ({
        obligationId: line.obligationId,
        amountPaise: line.amountPaise,
      })),
      plan: { validatedSum: plan.validatedSum, creditCreatedPaise: plan.creditCreatedPaise },
      settlements,
      creditWrite,
      balances,
    },
  }
}

/** Write ledger, balance, allocations, obligation updates, and optional credit. Does not write the transaction document. */
export async function commitCustomerPaymentFinancialsInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    actorUid: string
    transactionId: string
    idempotencyKey: string
    validated: ValidatedPaymentPlan
  },
): Promise<{ ok: true; ledgerEntryId: string } | { ok: false; code: string; message: string }> {
  const { validated, actorUid, transactionId, idempotencyKey } = input
  const ledgerEntryId = customerPaymentLedgerId(transactionId)
  const preparedLedger = await prepareLedgerLinesInTx(tx, db, [
    {
      entryId: ledgerEntryId,
      accountId: validated.destinationAccountId,
      amountPaise: validated.amountPaise,
      direction: 'credit',
      entryClass: 'customer_payment',
      businessDate: validated.businessDate,
      transactionId,
      recordScope: 'operational',
      customerId: validated.customerId,
      obligationId:
        validated.proposedAllocations.length === 1 ? validated.proposedAllocations[0].obligationId : null,
      idempotencyKey,
    },
  ])
  if (preparedLedger.some((line) => line.conflict || line.existsWithSameHash)) {
    return { ok: false, ...validationError('ledger_conflict') }
  }

  commitLedgerLinesInTx(tx, db, preparedLedger, actorUid)
  commitBalanceDeltasInTx(tx, db, {
    balances: validated.balances,
    deltas: [
      {
        accountId: validated.destinationAccountId,
        deltaPaise: validated.amountPaise,
        transactionId,
      },
    ],
    publishedSessionId: validated.publishedSessionId,
    publishedGenerationId: validated.publishedGenerationId,
  })

  for (const line of validated.settlements) {
    tx.set(db.collection('paymentAllocations').doc(paymentAllocationId(transactionId, line.obligationId)), {
      id: paymentAllocationId(transactionId, line.obligationId),
      paymentTransactionId: transactionId,
      obligationId: line.obligationId,
      customerId: validated.customerId,
      amountPaise: line.amountPaise,
      businessDate: validated.businessDate,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
      createdBy: actorUid,
      createdAt: FieldValue.serverTimestamp(),
    })
    tx.update(db.collection('obligations').doc(line.obligationId), {
      settledAmountPaise: line.next.settledAmountPaise,
      outstandingAmountPaise: line.next.outstandingAmountPaise,
      status: line.next.status,
      updatedBy: actorUid,
      updatedAt: FieldValue.serverTimestamp(),
    })
  }

  if (validated.creditWrite) {
    const creditRef = db.collection('obligations').doc(validated.creditWrite.id)
    const creditBody = {
      kind: 'customer_credit',
      customerId: validated.customerId,
      customerKind: 'registered',
      customerName: validated.snapshot.displayName,
      status: validated.creditWrite.next.status,
      source: 'customer_overpayment',
      businessDate: validated.creditWrite.businessDate,
      originalAmountPaise: validated.creditWrite.next.originalAmountPaise,
      settledAmountPaise: validated.creditWrite.next.settledAmountPaise,
      outstandingAmountPaise: validated.creditWrite.next.outstandingAmountPaise,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
      updatedBy: actorUid,
      updatedAt: FieldValue.serverTimestamp(),
    }
    if (validated.creditWrite.created) {
      tx.set(creditRef, {
        ...creditBody,
        createdBy: actorUid,
        createdAt: FieldValue.serverTimestamp(),
      })
    } else {
      tx.update(creditRef, creditBody)
    }
  }

  return { ok: true, ledgerEntryId }
}

export function financePayloadFromValidated(
  validated: ValidatedPaymentPlan,
  ledgerEntryId: string | null,
): Record<string, unknown> {
  return {
    amountPaise: validated.amountPaise,
    paymentMethodId: validated.paymentMethodId,
    paymentMethodName: validated.method.name,
    destinationAccountId: validated.destinationAccountId,
    destinationName: validated.account.name,
    note: validated.note,
    reference: validated.reference,
    proposedAllocations: validated.proposedAllocations,
    creditCreatedPaise: validated.plan.creditCreatedPaise,
    ledgerEntryId,
  }
}

export type ValidatedCreditApplicationPlan = {
  publishedSessionId: string
  publishedGenerationId: string
  customerId: string
  snapshot: PaymentSnapshot
  businessDate: string
  proposedApplications: ProposedLine[]
  totalPaise: number
  creditObligationId: string
  creditNext: CreditBalance
  settlements: Array<{
    obligationId: string
    amountPaise: number
    next: { settledAmountPaise: number; outstandingAmountPaise: number; status: 'partial' | 'settled' }
  }>
}

/**
 * Validate a credit application against live documents inside a transaction.
 * No destination. Reconciliation does not apply.
 */
export async function validateCustomerCreditApplicationInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    customerId: string
    businessDate: string
    proposedApplications: ProposedLine[]
    today: string
  },
): Promise<{ ok: true; value: ValidatedCreditApplicationPlan } | { ok: false; code: string; message: string }> {
  if (duplicateObligationId(input.proposedApplications.map((line) => line.obligationId))) {
    return { ok: false, ...validationError('duplicate_allocation_target') }
  }

  const [gateSnap, publicationSnap, agencySnap, customerSnap] = await Promise.all([
    tx.get(db.doc('financialOpeningGate/default')),
    tx.get(db.doc('financePublication/current')),
    tx.get(db.collection('settings').doc('agency')),
    tx.get(db.collection('customers').doc(input.customerId)),
  ])
  const gateState = gateSnap.exists ? String(gateSnap.data()?.state ?? '') : 'not_opened'
  const publishedSessionId =
    typeof publicationSnap.data()?.publishedSessionId === 'string' ? publicationSnap.data()?.publishedSessionId : null
  const publishedGenerationId =
    typeof publicationSnap.data()?.publishedGenerationId === 'string'
      ? publicationSnap.data()?.publishedGenerationId
      : null
  if (gateState !== 'published' || !publishedSessionId || !publishedGenerationId) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
  if (!agency.financialOpeningDate) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }
  if (
    paymentBusinessDateCode({
      selected: input.businessDate,
      financialOpeningDate: agency.financialOpeningDate,
      today: input.today,
    })
  ) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  if (!customerSnap.exists) {
    return { ok: false, ...validationError('customer_not_eligible') }
  }
  const customerData = customerSnap.data() ?? {}
  const registered = registeredCustomerSnapshot({
    status: typeof customerData.status === 'string' ? customerData.status : '',
    displayName: typeof customerData.displayName === 'string' ? customerData.displayName : null,
    firstName: typeof customerData.firstName === 'string' ? customerData.firstName : null,
    lastName: typeof customerData.lastName === 'string' ? customerData.lastName : null,
    consumerNumber: typeof customerData.consumerNumber === 'string' ? customerData.consumerNumber : null,
  })
  if (!registered.ok) return { ok: false, ...validationError(registered.code) }

  const payer = {
    customerKind: 'registered' as const,
    customerId: input.customerId,
    customCustomerName: null,
  }

  const creditObligationId = customerCreditObligationId(input.customerId)
  const creditSnap = await tx.get(db.collection('obligations').doc(creditObligationId))
  if (!creditSnap.exists) {
    return { ok: false, ...validationError('credit_insufficient') }
  }
  const creditBalance = asCreditBalance(creditSnap.data() ?? {})
  if (!creditBalance) {
    return { ok: false, ...validationError('obligation_changed') }
  }

  const obligations: AllocationObligation[] = []
  for (const line of input.proposedApplications) {
    const obligationSnap = await tx.get(db.collection('obligations').doc(line.obligationId))
    if (!obligationSnap.exists) {
      return { ok: false, ...validationError('obligation_changed') }
    }
    const obligation = asObligation(line.obligationId, obligationSnap.data() ?? {})
    const eligibility = obligationEligibleForAllocation({
      obligation,
      payer,
      publication: { publishedSessionId, publishedGenerationId },
    })
    if (eligibility) return { ok: false, ...validationError(eligibility) }
    obligations.push(obligation)
  }

  const plan = planCreditApplications({
    lines: input.proposedApplications,
    creditOutstandingPaise: creditBalance.outstandingAmountPaise,
    payer,
    obligations,
    publication: { publishedSessionId, publishedGenerationId },
  })
  if (!plan.ok) return { ok: false, ...validationError(plan.code) }

  const creditNext = nextCreditAfterConsume(creditBalance, plan.totalPaise)
  if (!creditNext.ok) return { ok: false, ...validationError(creditNext.code) }

  const settlements: ValidatedCreditApplicationPlan['settlements'] = []
  for (const line of input.proposedApplications) {
    const obligation = obligations.find((row) => row.obligationId === line.obligationId)
    if (!obligation) return { ok: false, ...validationError('obligation_changed') }
    const next = nextMoneySettlement({
      kind: obligation.kind,
      status: obligation.status,
      originalAmountPaise: obligation.originalAmountPaise,
      settledAmountPaise: obligation.settledAmountPaise,
      outstandingAmountPaise: obligation.outstandingAmountPaise,
      amountPaise: line.amountPaise,
    })
    if (!next.ok) return { ok: false, ...validationError(next.code) }
    settlements.push({ obligationId: line.obligationId, amountPaise: line.amountPaise, next: next.next })
  }

  return {
    ok: true,
    value: {
      publishedSessionId,
      publishedGenerationId,
      customerId: input.customerId,
      snapshot: registered.snapshot,
      businessDate: input.businessDate,
      proposedApplications: input.proposedApplications.map((line) => ({
        obligationId: line.obligationId,
        amountPaise: line.amountPaise,
      })),
      totalPaise: plan.totalPaise,
      creditObligationId,
      creditNext: creditNext.next,
      settlements,
    },
  }
}

/** Apply credit and settle money obligations. No ledger or destination balance writes. */
export async function commitCustomerCreditApplicationFinancialsInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    actorUid: string
    transactionId: string
    validated: ValidatedCreditApplicationPlan
  },
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const { validated, actorUid, transactionId } = input

  for (const line of validated.settlements) {
    const applicationDocId = creditApplicationId(transactionId, line.obligationId)
    const existing = await tx.get(db.collection('creditApplications').doc(applicationDocId))
    if (existing.exists) {
      return { ok: false, ...validationError('credit_application_conflict') }
    }
  }

  for (const line of validated.settlements) {
    const applicationDocId = creditApplicationId(transactionId, line.obligationId)
    tx.set(db.collection('creditApplications').doc(applicationDocId), {
      id: applicationDocId,
      applicationTransactionId: transactionId,
      customerId: validated.customerId,
      creditObligationId: validated.creditObligationId,
      targetObligationId: line.obligationId,
      amountPaise: line.amountPaise,
      businessDate: validated.businessDate,
      recordScope: 'operational',
      createdBy: actorUid,
      createdAt: FieldValue.serverTimestamp(),
    })
    tx.update(db.collection('obligations').doc(line.obligationId), {
      settledAmountPaise: line.next.settledAmountPaise,
      outstandingAmountPaise: line.next.outstandingAmountPaise,
      status: line.next.status,
      updatedBy: actorUid,
      updatedAt: FieldValue.serverTimestamp(),
    })
  }

  tx.update(db.collection('obligations').doc(validated.creditObligationId), {
    settledAmountPaise: validated.creditNext.settledAmountPaise,
    outstandingAmountPaise: validated.creditNext.outstandingAmountPaise,
    status: validated.creditNext.status,
    customerName: validated.snapshot.displayName,
    updatedBy: actorUid,
    updatedAt: FieldValue.serverTimestamp(),
  })

  return { ok: true }
}

export function creditApplicationFinancePayload(
  validated: ValidatedCreditApplicationPlan,
): Record<string, unknown> {
  return {
    customerId: validated.customerId,
    proposedApplications: validated.proposedApplications,
    totalPaise: validated.totalPaise,
  }
}

export function refundRequestHash(input: {
  actorUid: string
  customerId: string
  amountPaise: number
  businessDate: string
  destinationAccountId: string
  reason: string
}): string {
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'refund_customer_credit',
      customerId: input.customerId,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate,
      destinationAccountId: input.destinationAccountId,
      reason: input.reason,
    }),
  )
}

export type ValidatedCreditRefundPlan = {
  publishedSessionId: string
  publishedGenerationId: string
  customerId: string
  snapshot: PaymentSnapshot
  businessDate: string
  amountPaise: number
  reason: string
  destinationAccountId: string
  destinationName: string
  creditObligationId: string
  creditNext: CreditBalance
  balances: Map<string, DocumentData | null>
}

/**
 * Validate a customer-credit refund against live documents inside a transaction.
 * Admin-only path. Blocks only when needsReconciliation === true.
 */
export async function validateCustomerCreditRefundInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    customerId: string
    destinationAccountId: string
    amountPaise: number
    businessDate: string
    reason: string
    today: string
  },
): Promise<{ ok: true; value: ValidatedCreditRefundPlan } | { ok: false; code: string; message: string }> {
  if (!isPositiveIntegerPaise(input.amountPaise)) {
    return { ok: false, ...validationError('invalid_amount') }
  }

  const [gateSnap, publicationSnap, agencySnap, customerSnap] = await Promise.all([
    tx.get(db.doc('financialOpeningGate/default')),
    tx.get(db.doc('financePublication/current')),
    tx.get(db.collection('settings').doc('agency')),
    tx.get(db.collection('customers').doc(input.customerId)),
  ])
  const gateState = gateSnap.exists ? String(gateSnap.data()?.state ?? '') : 'not_opened'
  const publishedSessionId =
    typeof publicationSnap.data()?.publishedSessionId === 'string' ? publicationSnap.data()?.publishedSessionId : null
  const publishedGenerationId =
    typeof publicationSnap.data()?.publishedGenerationId === 'string'
      ? publicationSnap.data()?.publishedGenerationId
      : null
  if (gateState !== 'published' || !publishedSessionId || !publishedGenerationId) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
  if (!agency.financialOpeningDate) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }
  if (
    paymentBusinessDateCode({
      selected: input.businessDate,
      financialOpeningDate: agency.financialOpeningDate,
      today: input.today,
    })
  ) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }

  const account = agency.receivingAccounts.find((row) => row.id === input.destinationAccountId) ?? null
  if (!account || !account.active) {
    return { ok: false, ...validationError('destination_not_eligible') }
  }

  if (!customerSnap.exists) {
    return { ok: false, ...validationError('customer_not_eligible') }
  }
  const customerData = customerSnap.data() ?? {}
  const registered = registeredCustomerSnapshot({
    status: typeof customerData.status === 'string' ? customerData.status : '',
    displayName: typeof customerData.displayName === 'string' ? customerData.displayName : null,
    firstName: typeof customerData.firstName === 'string' ? customerData.firstName : null,
    lastName: typeof customerData.lastName === 'string' ? customerData.lastName : null,
    consumerNumber: typeof customerData.consumerNumber === 'string' ? customerData.consumerNumber : null,
  })
  if (!registered.ok) return { ok: false, ...validationError(registered.code) }

  const balances = await prepareBalanceDocsInTx(tx, db, [input.destinationAccountId])
  const destinationBalance = balances.get(input.destinationAccountId)
  if (!destinationBalance) {
    return { ok: false, ...validationError('destination_balance_missing') }
  }
  if (
    destinationBalance.publishedSessionId !== publishedSessionId ||
    destinationBalance.publishedGenerationId !== publishedGenerationId
  ) {
    return { ok: false, ...validationError('opening_or_date_invalid') }
  }
  if (postingBlockedByReconciliation(destinationBalance.needsReconciliation)) {
    return { ok: false, ...validationError('destination_needs_reconciliation') }
  }
  const balancePaise = Number(destinationBalance.balancePaise ?? 0)
  if (!Number.isSafeInteger(balancePaise) || balancePaise < input.amountPaise) {
    return { ok: false, ...validationError('destination_balance_insufficient') }
  }

  const creditObligationId = customerCreditObligationId(input.customerId)
  const creditSnap = await tx.get(db.collection('obligations').doc(creditObligationId))
  if (!creditSnap.exists) {
    return { ok: false, ...validationError('credit_insufficient') }
  }
  const creditBalance = asCreditBalance(creditSnap.data() ?? {})
  if (!creditBalance) {
    return { ok: false, ...validationError('obligation_changed') }
  }
  const creditNext = nextCreditAfterConsume(creditBalance, input.amountPaise)
  if (!creditNext.ok) return { ok: false, ...validationError(creditNext.code) }

  return {
    ok: true,
    value: {
      publishedSessionId,
      publishedGenerationId,
      customerId: input.customerId,
      snapshot: registered.snapshot,
      businessDate: input.businessDate,
      amountPaise: input.amountPaise,
      reason: input.reason,
      destinationAccountId: input.destinationAccountId,
      destinationName: account.name,
      creditObligationId,
      creditNext: creditNext.next,
      balances,
    },
  }
}

/** Debit destination and consume credit. Does not write the transaction document. */
export async function commitCustomerCreditRefundFinancialsInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    actorUid: string
    transactionId: string
    idempotencyKey: string
    validated: ValidatedCreditRefundPlan
  },
): Promise<{ ok: true; ledgerEntryId: string } | { ok: false; code: string; message: string }> {
  const { validated, actorUid, transactionId, idempotencyKey } = input
  const ledgerEntryId = customerCreditRefundLedgerId(transactionId)
  const preparedLedger = await prepareLedgerLinesInTx(tx, db, [
    {
      entryId: ledgerEntryId,
      accountId: validated.destinationAccountId,
      amountPaise: validated.amountPaise,
      direction: 'debit',
      entryClass: 'customer_credit_refund',
      businessDate: validated.businessDate,
      transactionId,
      recordScope: 'operational',
      customerId: validated.customerId,
      obligationId: validated.creditObligationId,
      idempotencyKey,
    },
  ])
  if (preparedLedger.some((line) => line.conflict || line.existsWithSameHash)) {
    return { ok: false, ...validationError('ledger_conflict') }
  }

  commitLedgerLinesInTx(tx, db, preparedLedger, actorUid)
  commitBalanceDeltasInTx(tx, db, {
    balances: validated.balances,
    deltas: [
      {
        accountId: validated.destinationAccountId,
        deltaPaise: -validated.amountPaise,
        transactionId,
      },
    ],
    publishedSessionId: validated.publishedSessionId,
    publishedGenerationId: validated.publishedGenerationId,
  })

  tx.update(db.collection('obligations').doc(validated.creditObligationId), {
    settledAmountPaise: validated.creditNext.settledAmountPaise,
    outstandingAmountPaise: validated.creditNext.outstandingAmountPaise,
    status: validated.creditNext.status,
    customerName: validated.snapshot.displayName,
    updatedBy: actorUid,
    updatedAt: FieldValue.serverTimestamp(),
  })

  return { ok: true, ledgerEntryId }
}

export function creditRefundFinancePayload(
  validated: ValidatedCreditRefundPlan,
  ledgerEntryId: string,
): Record<string, unknown> {
  return {
    customerId: validated.customerId,
    creditObligationId: validated.creditObligationId,
    destinationAccountId: validated.destinationAccountId,
    destinationName: validated.destinationName,
    amountPaise: validated.amountPaise,
    reason: validated.reason,
    ledgerEntryId,
  }
}

export function transactionTimezone(): string {
  return CUSTOMER_PAYMENT_TIMEZONE
}

export type { AgencySettingsDoc }
