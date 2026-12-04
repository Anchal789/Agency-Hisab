import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import type { CallableContext } from 'firebase-functions/v1/https'
import { AGENCY_TIME_ZONE } from '../../../shared/calculations/business-date'
import { parseAgencySettings } from '../../../shared/models/agency-config'
import { todayHisabBusinessDate, validateHisabBusinessDate } from '../../../shared/rules/hisab-date'
import {
  validateActiveExpenseCategory,
  validateExpenseDestination,
  validateExpenseDestinationBalance,
} from '../../../shared/rules/expenses'
import { isAdminRole } from '../../../shared/rules/permissions'
import { createExpenseSchema, type CreateExpenseInput } from '../../../shared/schemas/finance-expenses'
import { requirePermission } from '../auth/permission-guards'
import {
  createAdminExpenseReceiptStore,
  verifyExpenseReceipt,
  type ExpenseReceiptFailureCode,
  type ExpenseReceiptStore,
  type VerifiedExpenseReceipt,
} from './expense-receipt'
import { commitBalanceDeltasInTx, commitLedgerLinesInTx, prepareBalanceDocsInTx, prepareLedgerLinesInTx } from './ledger-write'
import { sha256Hex } from './opening-context'

/**
 * Stage 5B createExpense.
 * Admin posts immediately. Staff with expenses.create submits pending_approval only.
 * Receipt verification finishes before runTransaction. The callback does not call Storage.
 * After the transaction starts, this function does not delete the receipt.
 */

export type ExpenseCreateMode = 'post' | 'pending'

export type CreateExpenseResult = {
  transactionId: string
  reused: boolean
  status: 'posted' | 'pending_approval'
  amountPaise: number
  businessDate: string
  accountId: string
}

function fail(status: functions.https.FunctionsErrorCode, code: string, message: string): never {
  throw new functions.https.HttpsError(status, message, { code })
}

function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

/** Keeps the posting function off the staff path. */
export function rejectNonAdminExpensePost(role: unknown): void {
  if (!isAdminRole(role)) {
    fail('permission-denied', 'admin_posting_only', 'Only an administrator can post an expense.')
  }
}

export async function authorizeCreateExpense(
  context: CallableContext,
): Promise<{ actorUid: string; mode: ExpenseCreateMode }> {
  const actorUid = await requirePermission(context, 'expenses.create')
  const mode: ExpenseCreateMode = isAdminRole(context.auth?.token.role) ? 'post' : 'pending'
  return { actorUid, mode }
}

export function expenseRequestHash(input: {
  actorUid: string
  accountId: string
  paymentMethodId: string
  categoryId: string
  amountPaise: number
  businessDate: string
  note: string | null
  receiptPath: string | null
  receiptGeneration: string | null
}): string {
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      operation: 'create_expense',
      accountId: input.accountId,
      paymentMethodId: input.paymentMethodId,
      categoryId: input.categoryId,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate,
      note: input.note,
      receiptPath: input.receiptPath,
      receiptGeneration: input.receiptGeneration,
    }),
  )
}

function ledgerEntryId(transactionId: string): string {
  return `expense_${transactionId}`
}

const RECEIPT_FAILURES: Record<ExpenseReceiptFailureCode, { status: functions.https.FunctionsErrorCode; message: string }> = {
  invalid_receipt_path: { status: 'invalid-argument', message: 'Receipt path is not the caller’s object.' },
  missing_object: { status: 'failed-precondition', message: 'Receipt object is missing.' },
  oversized: { status: 'failed-precondition', message: 'Receipt is larger than 5 MiB.' },
  unsupported_mime: { status: 'failed-precondition', message: 'Receipt type is not allowed.' },
  invalid_signature: { status: 'failed-precondition', message: 'Receipt file signature is not allowed.' },
  metadata_signature_mismatch: { status: 'failed-precondition', message: 'Receipt content does not match its type.' },
  generation_mismatch: { status: 'failed-precondition', message: 'Receipt generation does not match.' },
  storage_read_failed: { status: 'failed-precondition', message: 'Receipt could not be read.' },
}

async function verifyReceiptIfPresent(input: {
  actorUid: string
  request: CreateExpenseInput
  store: ExpenseReceiptStore
}): Promise<VerifiedExpenseReceipt | null> {
  if (input.request.receiptPath == null) return null
  const result = await verifyExpenseReceipt({
    actorUid: input.actorUid,
    transactionId: input.request.transactionId,
    receiptPath: input.request.receiptPath,
    store: input.store,
  })
  if (!result.ok) {
    const mapped = RECEIPT_FAILURES[result.code]
    fail(mapped.status, result.code, mapped.message)
  }
  return result.receipt
}

export async function createAdminExpense(input: {
  actorUid: string
  data: CreateExpenseInput
  today?: string
  store?: ExpenseReceiptStore
  db?: Firestore
  abort?: 'before_writes' | 'after_schedule'
}): Promise<CreateExpenseResult> {
  const store = input.store ?? createAdminExpenseReceiptStore()
  const receipt = await verifyReceiptIfPresent({
    actorUid: input.actorUid,
    request: input.data,
    store,
  })
  return postVerifiedAdminExpense({
    actorUid: input.actorUid,
    data: input.data,
    receipt,
    today: input.today ?? todayHisabBusinessDate(),
    db: input.db ?? getFirestore(),
    abort: input.abort,
  })
}

export async function postVerifiedAdminExpense(input: {
  actorUid: string
  data: CreateExpenseInput
  receipt: VerifiedExpenseReceipt | null
  today: string
  db?: Firestore
  abort?: 'before_writes' | 'after_schedule'
}): Promise<CreateExpenseResult> {
  const db = input.db ?? getFirestore()
  const request = input.data
  const receiptPath = input.receipt?.storagePath ?? null
  const receiptGeneration = input.receipt?.generation ?? null
  const note = request.note ?? null
  const hash = expenseRequestHash({
    actorUid: input.actorUid,
    accountId: request.accountId,
    paymentMethodId: request.paymentMethodId,
    categoryId: request.categoryId,
    amountPaise: request.amountPaise,
    businessDate: request.businessDate,
    note,
    receiptPath,
    receiptGeneration,
  })
  const entryId = ledgerEntryId(request.transactionId)

  return db.runTransaction(async (tx) => {
    const idemSnap = await tx.get(db.collection('idempotencyRecords').doc(request.idempotencyKey))
    if (idemSnap.exists) {
      const row = idemSnap.data() ?? {}
      const owner = typeof row.actorUid === 'string' ? row.actorUid : ''
      if (owner !== input.actorUid) {
        fail('permission-denied', 'idempotency_actor_mismatch', 'You do not have permission to do that.')
      }
      const storedPath = typeof row.receiptPath === 'string' ? row.receiptPath : null
      const storedGeneration = typeof row.receiptGeneration === 'string' ? row.receiptGeneration : null
      if (
        row.requestHash === hash &&
        storedPath === receiptPath &&
        storedGeneration === receiptGeneration &&
        typeof row.transactionId === 'string'
      ) {
        const existing = await tx.get(db.collection('transactions').doc(row.transactionId))
        const existingData = existing.data() ?? {}
        if (!existing.exists || existingData.type !== 'expense' || existingData.status !== 'posted') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored expense result is incomplete.')
        }
        return {
          transactionId: row.transactionId,
          reused: true,
          status: 'posted' as const,
          amountPaise: Number(existingData.amountsPaise?.amountPaise ?? request.amountPaise),
          businessDate: typeof existingData.businessDate === 'string' ? existingData.businessDate : request.businessDate,
          accountId: typeof existingData.financePayload?.accountId === 'string' ? existingData.financePayload.accountId : request.accountId,
        }
      }
      fail('already-exists', 'idempotency_conflict', 'This request conflicts with a previous submission that used the same idempotency key.')
    }

    const existingTx = await tx.get(db.collection('transactions').doc(request.transactionId))
    if (existingTx.exists) {
      fail('already-exists', 'transaction_id_used', 'Transaction id is already used.')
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
      fail('failed-precondition', 'opening_not_published', 'Financial opening is not published.')
    }

    const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
    if (!agency.financialOpeningDate) {
      fail('failed-precondition', 'opening_date_missing', 'Financial opening date is missing.')
    }
    const dateCheck = validateHisabBusinessDate({
      selected: request.businessDate,
      financialOpeningDate: agency.financialOpeningDate,
      today: input.today,
    })
    if (!dateCheck.ok) {
      fail(
        'invalid-argument',
        dateCheck.code === 'future' ? 'business_date_future' : dateCheck.code === 'before_opening' ? 'business_date_before_opening' : 'business_date_invalid',
        'Invalid business date.',
      )
    }

    const categoryResult = validateActiveExpenseCategory(agency.expenseCategories, request.categoryId)
    if (!categoryResult.ok) {
      fail(
        'failed-precondition',
        categoryResult.code,
        categoryResult.code === 'category_inactive' ? 'Expense category is inactive.' : 'Expense category was not found.',
      )
    }

    const method = agency.paymentMethods.find((item) => item.id === request.paymentMethodId) ?? null
    if (!method) fail('failed-precondition', 'payment_method_missing', 'Payment method was not found.')
    if (method.active !== true) fail('failed-precondition', 'payment_method_inactive', 'Payment method is inactive.')

    const account = agency.receivingAccounts.find((item) => item.id === request.accountId) ?? null
    if (!account) fail('failed-precondition', 'destination_missing', 'Destination was not found.')
    if (account.active !== true) fail('failed-precondition', 'destination_inactive', 'Destination is inactive.')
    const destination = validateExpenseDestination({ method, account })
    if (!destination.ok) {
      fail('failed-precondition', destination.code, 'Destination cannot receive this expense.')
    }

    const balances = await prepareBalanceDocsInTx(tx, db, [request.accountId])
    const balance = balances.get(request.accountId)
    if (!balance) fail('failed-precondition', 'balance_missing', 'Financial balance is missing for this destination.')
    if (balance.publishedSessionId !== publishedSessionId || balance.publishedGenerationId !== publishedGenerationId) {
      fail('failed-precondition', 'publication_mismatch', 'Balance publication identifiers do not match the pointer.')
    }
    if (balance.needsReconciliation === true) {
      fail('failed-precondition', 'needs_reconciliation', 'Destination needs reconciliation.')
    }
    const balancePaise = Number(balance.balancePaise ?? NaN)
    const balanceCheck = validateExpenseDestinationBalance(balancePaise, request.amountPaise)
    if (!balanceCheck.ok) {
      fail('failed-precondition', balanceCheck.code, 'Destination balance cannot cover this expense.')
    }

    const prepared = await prepareLedgerLinesInTx(tx, db, [
      {
        entryId,
        accountId: request.accountId,
        amountPaise: request.amountPaise,
        direction: 'debit',
        entryClass: 'expense',
        businessDate: request.businessDate,
        transactionId: request.transactionId,
        recordScope: 'operational',
        idempotencyKey: request.idempotencyKey,
      },
    ])
    if (prepared.some((line) => line.conflict)) {
      fail('failed-precondition', 'ledger_conflict', 'Ledger integrity conflict for this expense.')
    }

    if (input.abort === 'before_writes') throw new Error('test_abort_before_writes')

    commitLedgerLinesInTx(tx, db, prepared, input.actorUid)
    commitBalanceDeltasInTx(tx, db, {
      balances,
      deltas: [{ accountId: request.accountId, deltaPaise: -request.amountPaise, transactionId: request.transactionId }],
      publishedSessionId,
      publishedGenerationId,
    })

    const uploadedAt = input.receipt ? new Date().toISOString() : null
    tx.set(db.collection('transactions').doc(request.transactionId), {
      type: 'expense',
      status: 'posted',
      approval: null,
      businessDate: request.businessDate,
      timezone: AGENCY_TIME_ZONE,
      recordScope: 'operational',
      createdBy: input.actorUid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      idempotencyKey: request.idempotencyKey,
      amountsPaise: { amountPaise: request.amountPaise },
      categorySnapshot: { categoryId: categoryResult.category.id, name: categoryResult.category.name },
      financePayload: {
        accountId: account.id,
        destinationName: account.name,
        destinationOwnership: destination.ownership,
        paymentMethodId: method.id,
        paymentMethodName: method.name,
        categoryId: categoryResult.category.id,
        categoryName: categoryResult.category.name,
        note,
        receipt: input.receipt
          ? {
              storagePath: input.receipt.storagePath,
              generation: input.receipt.generation,
              contentType: input.receipt.contentType,
              sizeBytes: input.receipt.sizeBytes,
              uploadedAt,
            }
          : null,
        ledgerEntryId: entryId,
      },
    })
    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.expense_posted',
      actorUid: input.actorUid,
      transactionId: request.transactionId,
      accountId: account.id,
      categoryId: categoryResult.category.id,
      amountPaise: request.amountPaise,
      businessDate: request.businessDate,
      receiptPath,
      receiptGeneration,
      createdAt: FieldValue.serverTimestamp(),
    })
    tx.set(db.collection('idempotencyRecords').doc(request.idempotencyKey), {
      actorUid: input.actorUid,
      requestHash: hash,
      transactionId: request.transactionId,
      receiptPath,
      receiptGeneration,
      createdAt: FieldValue.serverTimestamp(),
    })

    if (input.abort === 'after_schedule') throw new Error('test_abort_after_schedule')

    return {
      transactionId: request.transactionId,
      reused: false,
      status: 'posted' as const,
      amountPaise: request.amountPaise,
      businessDate: request.businessDate,
      accountId: account.id,
    }
  })
}

export async function createStaffPendingExpense(input: {
  actorUid: string
  data: CreateExpenseInput
  today?: string
  store?: ExpenseReceiptStore
  db?: Firestore
  abort?: 'before_writes' | 'after_schedule'
}): Promise<CreateExpenseResult> {
  const store = input.store ?? createAdminExpenseReceiptStore()
  const receipt = await verifyReceiptIfPresent({
    actorUid: input.actorUid,
    request: input.data,
    store,
  })
  return submitVerifiedStaffExpense({
    actorUid: input.actorUid,
    data: input.data,
    receipt,
    today: input.today ?? todayHisabBusinessDate(),
    db: input.db ?? getFirestore(),
    abort: input.abort,
  })
}

/**
 * Staff pending path. No ledger helper and no balance helper.
 * A low balance or needsReconciliation does not reject submission.
 * The balance document is read only to confirm the publication pointer.
 */
export async function submitVerifiedStaffExpense(input: {
  actorUid: string
  data: CreateExpenseInput
  receipt: VerifiedExpenseReceipt | null
  today: string
  db?: Firestore
  abort?: 'before_writes' | 'after_schedule'
}): Promise<CreateExpenseResult> {
  const db = input.db ?? getFirestore()
  const request = input.data
  const receiptPath = input.receipt?.storagePath ?? null
  const receiptGeneration = input.receipt?.generation ?? null
  const note = request.note ?? null
  const hash = expenseRequestHash({
    actorUid: input.actorUid,
    accountId: request.accountId,
    paymentMethodId: request.paymentMethodId,
    categoryId: request.categoryId,
    amountPaise: request.amountPaise,
    businessDate: request.businessDate,
    note,
    receiptPath,
    receiptGeneration,
  })

  return db.runTransaction(async (tx) => {
    const idemSnap = await tx.get(db.collection('idempotencyRecords').doc(request.idempotencyKey))
    if (idemSnap.exists) {
      const row = idemSnap.data() ?? {}
      const owner = typeof row.actorUid === 'string' ? row.actorUid : ''
      if (owner !== input.actorUid) {
        fail('permission-denied', 'idempotency_actor_mismatch', 'You do not have permission to do that.')
      }
      const storedPath = typeof row.receiptPath === 'string' ? row.receiptPath : null
      const storedGeneration = typeof row.receiptGeneration === 'string' ? row.receiptGeneration : null
      if (
        row.requestHash === hash &&
        storedPath === receiptPath &&
        storedGeneration === receiptGeneration &&
        typeof row.transactionId === 'string'
      ) {
        const existing = await tx.get(db.collection('transactions').doc(row.transactionId))
        const existingData = existing.data() ?? {}
        if (!existing.exists || existingData.type !== 'expense' || existingData.status !== 'pending_approval') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored expense result is incomplete.')
        }
        return {
          transactionId: row.transactionId,
          reused: true,
          status: 'pending_approval' as const,
          amountPaise: Number(existingData.amountsPaise?.amountPaise ?? request.amountPaise),
          businessDate: typeof existingData.businessDate === 'string' ? existingData.businessDate : request.businessDate,
          accountId: typeof existingData.financePayload?.accountId === 'string' ? existingData.financePayload.accountId : request.accountId,
        }
      }
      fail('already-exists', 'idempotency_conflict', 'This request conflicts with a previous submission that used the same idempotency key.')
    }

    const existingTx = await tx.get(db.collection('transactions').doc(request.transactionId))
    if (existingTx.exists) {
      fail('already-exists', 'transaction_id_used', 'Transaction id is already used.')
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
      fail('failed-precondition', 'opening_not_published', 'Financial opening is not published.')
    }

    const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
    if (!agency.financialOpeningDate) {
      fail('failed-precondition', 'opening_date_missing', 'Financial opening date is missing.')
    }
    const dateCheck = validateHisabBusinessDate({
      selected: request.businessDate,
      financialOpeningDate: agency.financialOpeningDate,
      today: input.today,
    })
    if (!dateCheck.ok) {
      fail(
        'invalid-argument',
        dateCheck.code === 'future' ? 'business_date_future' : dateCheck.code === 'before_opening' ? 'business_date_before_opening' : 'business_date_invalid',
        'Invalid business date.',
      )
    }

    const categoryResult = validateActiveExpenseCategory(agency.expenseCategories, request.categoryId)
    if (!categoryResult.ok) {
      fail(
        'failed-precondition',
        categoryResult.code,
        categoryResult.code === 'category_inactive' ? 'Expense category is inactive.' : 'Expense category was not found.',
      )
    }

    const method = agency.paymentMethods.find((item) => item.id === request.paymentMethodId) ?? null
    if (!method) fail('failed-precondition', 'payment_method_missing', 'Payment method was not found.')
    if (method.active !== true) fail('failed-precondition', 'payment_method_inactive', 'Payment method is inactive.')

    const account = agency.receivingAccounts.find((item) => item.id === request.accountId) ?? null
    if (!account) fail('failed-precondition', 'destination_missing', 'Destination was not found.')
    if (account.active !== true) fail('failed-precondition', 'destination_inactive', 'Destination is inactive.')
    const destination = validateExpenseDestination({ method, account })
    if (!destination.ok) {
      fail('failed-precondition', destination.code, 'Destination cannot receive this expense.')
    }

    const balanceSnap = await tx.get(db.collection('financialBalances').doc(request.accountId))
    const balance = balanceSnap.exists ? balanceSnap.data() ?? null : null
    if (!balance) fail('failed-precondition', 'balance_missing', 'Financial balance is missing for this destination.')
    if (balance.publishedSessionId !== publishedSessionId || balance.publishedGenerationId !== publishedGenerationId) {
      fail('failed-precondition', 'publication_mismatch', 'Balance publication identifiers do not match the pointer.')
    }

    if (input.abort === 'before_writes') throw new Error('test_abort_before_writes')

    const uploadedAt = input.receipt ? new Date().toISOString() : null
    const summary = `${categoryResult.category.name} · ${account.name} · ${request.amountPaise} paise`
    tx.set(db.collection('transactions').doc(request.transactionId), {
      type: 'expense',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: request.businessDate,
      timezone: AGENCY_TIME_ZONE,
      recordScope: 'operational',
      createdBy: input.actorUid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      idempotencyKey: request.idempotencyKey,
      amountsPaise: { amountPaise: request.amountPaise },
      categorySnapshot: { categoryId: categoryResult.category.id, name: categoryResult.category.name },
      financePayload: {
        accountId: account.id,
        destinationName: account.name,
        destinationOwnership: destination.ownership,
        paymentMethodId: method.id,
        paymentMethodName: method.name,
        categoryId: categoryResult.category.id,
        categoryName: categoryResult.category.name,
        note,
        receipt: input.receipt
          ? {
              storagePath: input.receipt.storagePath,
              generation: input.receipt.generation,
              contentType: input.receipt.contentType,
              sizeBytes: input.receipt.sizeBytes,
              uploadedAt,
            }
          : null,
        ledgerEntryId: null,
      },
    })
    tx.set(db.collection('approvalRequests').doc(request.transactionId), {
      transactionId: request.transactionId,
      type: 'expense',
      status: 'pending',
      submittedBy: input.actorUid,
      submittedAt: FieldValue.serverTimestamp(),
      businessDate: request.businessDate,
      amountPaise: request.amountPaise,
      summary,
      customerId: null,
      decision: null,
      decidedBy: null,
      decidedAt: null,
      reason: null,
      lastAttempt: null,
    })
    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.expense_submitted',
      actorUid: input.actorUid,
      transactionId: request.transactionId,
      accountId: account.id,
      categoryId: categoryResult.category.id,
      amountPaise: request.amountPaise,
      businessDate: request.businessDate,
      receiptPath,
      receiptGeneration,
      createdAt: FieldValue.serverTimestamp(),
    })
    tx.set(db.collection('idempotencyRecords').doc(request.idempotencyKey), {
      actorUid: input.actorUid,
      requestHash: hash,
      transactionId: request.transactionId,
      receiptPath,
      receiptGeneration,
      createdAt: FieldValue.serverTimestamp(),
    })

    if (input.abort === 'after_schedule') throw new Error('test_abort_after_schedule')

    return {
      transactionId: request.transactionId,
      reused: false,
      status: 'pending_approval' as const,
      amountPaise: request.amountPaise,
      businessDate: request.businessDate,
      accountId: account.id,
    }
  })
}

export const createExpense = functions.region('asia-south1').https.onCall(async (data, context) => {
  const { actorUid, mode } = await authorizeCreateExpense(context)
  const parsed = createExpenseSchema.safeParse(data)
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  if (mode === 'post') {
    rejectNonAdminExpensePost(context.auth?.token.role)
    return createAdminExpense({ actorUid, data: parsed.data })
  }
  return createStaffPendingExpense({ actorUid, data: parsed.data })
})
