import {
  FieldValue,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore'
import { AGENCY_TIME_ZONE } from '../../../shared/calculations/business-date'
import { parseAgencySettings } from '../../../shared/models/agency-config'
import { validateHisabBusinessDate } from '../../../shared/rules/hisab-date'
import {
  validateActiveExpenseCategory,
  validateExpenseAmountPaise,
  validateExpenseDestination,
  validateExpenseDestinationBalance,
} from '../../../shared/rules/expenses'
import { commitBalanceDeltasInTx, commitLedgerLinesInTx, prepareBalanceDocsInTx, prepareLedgerLinesInTx } from './ledger-write'

/**
 * Stage 5B Step 6. Admin approval of a pending expense.
 * Reads finish before writes. This function does not call Storage.
 * A validation failure stores lastAttempt and leaves the expense pending.
 */

export type ExpenseApprovalResult = {
  transactionId: string
  reused: boolean
  status: 'posted'
  type: 'expense'
  amountPaise: number
  creditCreatedPaise: number
  businessDate: string
  destinationAccountId: string
}

export type ExpenseApprovalOutcome =
  | { outcome: 'posted'; result: ExpenseApprovalResult }
  | { outcome: 'validation_failed'; code: string; message: string }
  | { outcome: 'terminal'; code: string; message: string }

const FAILURE_MESSAGES: Record<string, string> = {
  invalid_amount: 'Expense amount is not valid.',
  opening_not_published: 'Financial opening is not published.',
  opening_date_missing: 'Financial opening date is missing.',
  business_date_future: 'Invalid business date.',
  business_date_before_opening: 'Invalid business date.',
  business_date_invalid: 'Invalid business date.',
  category_missing: 'Expense category was not found.',
  category_inactive: 'Expense category is inactive.',
  payment_method_missing: 'Payment method was not found.',
  payment_method_inactive: 'Payment method is inactive.',
  destination_missing: 'Destination was not found.',
  destination_inactive: 'Destination is inactive.',
  incompatible_destination: 'Destination cannot receive this expense.',
  ownership_missing: 'Destination cannot receive this expense.',
  ownership_not_allowed: 'Destination cannot receive this expense.',
  balance_missing: 'Financial balance is missing for this destination.',
  publication_mismatch: 'Balance publication identifiers do not match the pointer.',
  needs_reconciliation: 'Destination needs reconciliation.',
  insufficient_balance: 'Destination balance cannot cover this expense.',
  invalid_balance: 'Destination balance cannot cover this expense.',
  ledger_conflict: 'Ledger integrity conflict for this expense.',
}

function failure(code: string): { code: string; message: string } {
  return { code, message: FAILURE_MESSAGES[code] ?? 'Expense approval failed validation.' }
}

function writeApprovalIdempotency(
  tx: Transaction,
  db: Firestore,
  input: {
    key: string
    actorUid: string
    requestHash: string
    transactionId: string
    state: 'validation_failed' | 'posted'
  },
): void {
  tx.set(db.collection('idempotencyRecords').doc(input.key), {
    actorUid: input.actorUid,
    requestHash: input.requestHash,
    transactionId: input.transactionId,
    state: input.state,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  })
}

function recordValidationFailure(
  tx: Transaction,
  db: Firestore,
  input: {
    actorUid: string
    idempotencyKey: string
    transactionId: string
    hash: string
    approvalRef: DocumentReference
    code: string
    message: string
  },
): ExpenseApprovalOutcome {
  tx.update(input.approvalRef, {
    lastAttempt: {
      at: FieldValue.serverTimestamp(),
      by: input.actorUid,
      code: input.code,
      message: input.message,
    },
  })
  writeApprovalIdempotency(tx, db, {
    key: input.idempotencyKey,
    actorUid: input.actorUid,
    requestHash: input.hash,
    transactionId: input.transactionId,
    state: 'validation_failed',
  })
  return { outcome: 'validation_failed', code: input.code, message: input.message }
}

export async function approvePendingExpenseInTx(
  tx: Transaction,
  db: Firestore,
  input: {
    actorUid: string
    idempotencyKey: string
    transactionId: string
    note: string | null
    hash: string
    today: string
    row: DocumentData
    approval: DocumentData
    txRef: DocumentReference
    approvalRef: DocumentReference
  },
): Promise<ExpenseApprovalOutcome> {
  const businessDate = typeof input.row.businessDate === 'string' ? input.row.businessDate : ''
  const payload = (input.row.financePayload ?? {}) as DocumentData
  const accountId = typeof payload.accountId === 'string' ? payload.accountId : ''
  const paymentMethodId = typeof payload.paymentMethodId === 'string' ? payload.paymentMethodId : ''
  const categoryId =
    typeof input.row.categorySnapshot?.categoryId === 'string' ? input.row.categorySnapshot.categoryId : ''
  if (input.approval.type !== 'expense' || input.approval.transactionId !== input.transactionId) {
    return {
      outcome: 'terminal',
      code: 'approval_request_mismatch',
      message: 'The approval request does not match this expense.',
    }
  }
  const amount = validateExpenseAmountPaise(input.row.amountsPaise?.amountPaise)
  if (!amount.ok) {
    const reason = failure('invalid_amount')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const approvalAmount = Number(input.approval.amountPaise)
  const approvalDate = typeof input.approval.businessDate === 'string' ? input.approval.businessDate : ''
  if (approvalAmount !== amount.amountPaise || approvalDate !== businessDate) {
    return {
      outcome: 'terminal',
      code: 'approval_request_mismatch',
      message: 'The approval request does not match this expense.',
    }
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
    const reason = failure('opening_not_published')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }

  const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
  if (!agency.financialOpeningDate) {
    const reason = failure('opening_date_missing')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const dateCheck = validateHisabBusinessDate({
    selected: businessDate,
    financialOpeningDate: agency.financialOpeningDate,
    today: input.today,
  })
  if (!dateCheck.ok) {
    const reason = failure(
      dateCheck.code === 'future'
        ? 'business_date_future'
        : dateCheck.code === 'before_opening'
          ? 'business_date_before_opening'
          : 'business_date_invalid',
    )
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }

  const categoryResult = validateActiveExpenseCategory(agency.expenseCategories, categoryId)
  if (!categoryResult.ok) {
    const reason = failure(categoryResult.code)
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const method = agency.paymentMethods.find((item) => item.id === paymentMethodId) ?? null
  if (!method) {
    const reason = failure('payment_method_missing')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  if (method.active !== true) {
    const reason = failure('payment_method_inactive')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const account = agency.receivingAccounts.find((item) => item.id === accountId) ?? null
  if (!account) {
    const reason = failure('destination_missing')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  if (account.active !== true) {
    const reason = failure('destination_inactive')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const destination = validateExpenseDestination({ method, account })
  if (!destination.ok) {
    const reason = failure(destination.code)
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }

  const balances = await prepareBalanceDocsInTx(tx, db, [accountId])
  const balance = balances.get(accountId)
  if (!balance) {
    const reason = failure('balance_missing')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  if (balance.publishedSessionId !== publishedSessionId || balance.publishedGenerationId !== publishedGenerationId) {
    const reason = failure('publication_mismatch')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  if (balance.needsReconciliation === true) {
    const reason = failure('needs_reconciliation')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }
  const balanceCheck = validateExpenseDestinationBalance(Number(balance.balancePaise ?? NaN), amount.amountPaise)
  if (!balanceCheck.ok) {
    const reason = failure(balanceCheck.code)
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }

  const entryId = `expense_${input.transactionId}`
  const prepared = await prepareLedgerLinesInTx(tx, db, [
    {
      entryId,
      accountId,
      amountPaise: amount.amountPaise,
      direction: 'debit',
      entryClass: 'expense',
      businessDate,
      transactionId: input.transactionId,
      recordScope: 'operational',
      idempotencyKey: input.idempotencyKey,
    },
  ])
  if (prepared.some((line) => line.conflict)) {
    const reason = failure('ledger_conflict')
    return recordValidationFailure(tx, db, { ...input, approvalRef: input.approvalRef, ...reason })
  }

  commitLedgerLinesInTx(tx, db, prepared, input.actorUid)
  commitBalanceDeltasInTx(tx, db, {
    balances,
    deltas: [{ accountId, deltaPaise: -amount.amountPaise, transactionId: input.transactionId }],
    publishedSessionId,
    publishedGenerationId,
  })
  tx.update(input.txRef, {
    status: 'posted',
    approval: 'approved',
    decidedBy: input.actorUid,
    decidedAt: FieldValue.serverTimestamp(),
    decisionReason: input.note,
    updatedAt: FieldValue.serverTimestamp(),
    'financePayload.ledgerEntryId': entryId,
  })
  tx.update(input.approvalRef, {
    status: 'approved',
    decision: 'approved',
    decidedBy: input.actorUid,
    decidedAt: FieldValue.serverTimestamp(),
    reason: input.note,
    lastAttempt: null,
  })
  const receiptGeneration = typeof payload.receipt?.generation === 'string' ? payload.receipt.generation : null
  tx.set(db.collection('auditLogs').doc(), {
    action: 'finance.financial_transaction_approved',
    actorUid: input.actorUid,
    transactionId: input.transactionId,
    type: 'expense',
    amountPaise: amount.amountPaise,
    businessDate,
    accountId,
    receiptGeneration,
    timezone: AGENCY_TIME_ZONE,
    createdAt: FieldValue.serverTimestamp(),
  })
  writeApprovalIdempotency(tx, db, {
    key: input.idempotencyKey,
    actorUid: input.actorUid,
    requestHash: input.hash,
    transactionId: input.transactionId,
    state: 'posted',
  })

  return {
    outcome: 'posted',
    result: {
      transactionId: input.transactionId,
      reused: false,
      status: 'posted',
      type: 'expense',
      amountPaise: amount.amountPaise,
      creditCreatedPaise: 0,
      businessDate,
      destinationAccountId: accountId,
    },
  }
}
