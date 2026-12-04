import * as functions from 'firebase-functions/v1'
import type { CallableContext } from 'firebase-functions/v1/https'
import { FieldPath, getFirestore, type DocumentData, type Firestore, type Query } from 'firebase-admin/firestore'
import { isAdminRole } from '../../../shared/rules/permissions'
import { validateExpenseReceiptPath } from '../../../shared/rules/expenses'
import {
  EXPENSE_TRANSACTION_TYPE,
  getExpenseReceiptUrlSchema,
  getExpenseSchema,
  listExpensesSchema,
  type ListExpensesInput,
} from '../../../shared/schemas/finance-expenses'
import { requirePermission } from '../auth/permission-guards'
import {
  EXPENSE_RECEIPT_URL_TTL_MS,
  exactGenerationString,
  signExpenseReceiptReadUrl,
} from './expense-receipt'

/**
 * Read-only expense history, detail, and receipt URL.
 * No ledger, balance, status, snapshot, or Storage mutation.
 */

const NOT_FOUND = 'Transaction not found.'

export type ExpenseReceiptUrlSigner = (input: {
  storagePath: string
  generation: string
  nowMs: number
}) => Promise<string>

export type ExpenseReader = {
  uid: string
  scope: 'all' | 'own'
}

function fail(status: functions.https.FunctionsErrorCode, code: string, message: string): never {
  throw new functions.https.HttpsError(status, message, { code })
}

function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

export async function authorizeExpenseReader(context: CallableContext): Promise<ExpenseReader> {
  const uid = await requirePermission(context, 'expenses.create')
  return {
    uid,
    scope: isAdminRole(context.auth?.token.role) ? 'all' : 'own',
  }
}

function amountPaise(data: DocumentData): number {
  const value = data.amountsPaise?.amountPaise
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0
}

function receiptPresent(payload: DocumentData): boolean {
  const receipt = payload.receipt
  return receipt != null && typeof receipt === 'object'
}

/** Safe approval-attempt fields. Idempotency and Storage metadata stay out. */
export function publicExpenseLastAttempt(data: DocumentData | undefined) {
  if (!data || data.type !== EXPENSE_TRANSACTION_TYPE) return null
  const last = data.lastAttempt
  if (!last || typeof last !== 'object') return null
  const attempt = last as DocumentData
  return {
    code: typeof attempt.code === 'string' ? attempt.code : null,
    message: typeof attempt.message === 'string' ? attempt.message : null,
    by: typeof attempt.by === 'string' ? attempt.by : null,
    at: attempt.at ?? null,
  }
}

async function lastAttemptsById(db: Firestore, ids: string[]) {
  const found = new Map<string, ReturnType<typeof publicExpenseLastAttempt>>()
  if (ids.length === 0) return found
  const snaps = await db.getAll(...ids.map((id) => db.collection('approvalRequests').doc(id)))
  for (const snap of snaps) found.set(snap.id, publicExpenseLastAttempt(snap.data()))
  return found
}

/** Display fields only. Stored snapshots are returned as written. */
export function publicExpenseView(
  id: string,
  data: DocumentData,
  detail: boolean,
  lastAttempt: ReturnType<typeof publicExpenseLastAttempt> = null,
) {
  const payload = (data.financePayload ?? {}) as DocumentData
  const posted = data.status === 'posted'
  const view = {
    transactionId: id,
    businessDate: typeof data.businessDate === 'string' ? data.businessDate : null,
    amountPaise: amountPaise(data),
    status: data.status ?? null,
    categorySnapshot: data.categorySnapshot ?? null,
    destination: {
      accountId: typeof payload.accountId === 'string' ? payload.accountId : null,
      name: typeof payload.destinationName === 'string' ? payload.destinationName : null,
      ownership: typeof payload.destinationOwnership === 'string' ? payload.destinationOwnership : null,
    },
    paymentMethod: {
      id: typeof payload.paymentMethodId === 'string' ? payload.paymentMethodId : null,
      name: typeof payload.paymentMethodName === 'string' ? payload.paymentMethodName : null,
    },
    note: typeof payload.note === 'string' ? payload.note : null,
    createdAt: data.createdAt ?? null,
    createdBy: typeof data.createdBy === 'string' ? data.createdBy : null,
    decidedBy: typeof data.decidedBy === 'string' ? data.decidedBy : null,
    decidedAt: data.decidedAt ?? null,
    decisionReason: typeof data.decisionReason === 'string' ? data.decisionReason : null,
    receiptPresent: receiptPresent(payload),
    lastAttempt,
  }
  if (!detail) return view
  return {
    ...view,
    approval: data.approval ?? null,
    timezone: typeof data.timezone === 'string' ? data.timezone : null,
    ledgerEntryId: posted && typeof payload.ledgerEntryId === 'string' ? payload.ledgerEntryId : null,
  }
}

function visibleExpense(data: DocumentData | undefined, reader: ExpenseReader): boolean {
  if (!data || data.type !== EXPENSE_TRANSACTION_TYPE) return false
  if (reader.scope === 'own' && data.createdBy !== reader.uid) return false
  return true
}

function matchesFilters(data: DocumentData, filters: ListExpensesInput): boolean {
  if (filters.categoryId && data.categorySnapshot?.categoryId !== filters.categoryId) return false
  if (filters.accountId && data.financePayload?.accountId !== filters.accountId) return false
  if (filters.status && data.status !== filters.status) return false
  const businessDate = typeof data.businessDate === 'string' ? data.businessDate : ''
  if (filters.businessDateFrom && businessDate < filters.businessDateFrom) return false
  if (filters.businessDateTo && businessDate > filters.businessDateTo) return false
  return true
}

function expenseQuery(db: Firestore, reader: ExpenseReader, filters: ListExpensesInput): Query {
  let query: Query = db.collection('transactions').where('type', '==', EXPENSE_TRANSACTION_TYPE)
  if (reader.scope === 'own') query = query.where('createdBy', '==', reader.uid)
  if (filters.categoryId) query = query.where('categorySnapshot.categoryId', '==', filters.categoryId)
  if (filters.accountId) query = query.where('financePayload.accountId', '==', filters.accountId)
  if (filters.status) query = query.where('status', '==', filters.status)
  if (filters.businessDateFrom) query = query.where('businessDate', '>=', filters.businessDateFrom)
  if (filters.businessDateTo) query = query.where('businessDate', '<=', filters.businessDateTo)
  return query.orderBy('businessDate', 'desc').orderBy(FieldPath.documentId(), 'desc')
}

export async function runListExpenses(input: { context: CallableContext; data: unknown; db?: Firestore }) {
  const reader = await authorizeExpenseReader(input.context)
  const parsed = listExpensesSchema.safeParse(input.data ?? {})
  if (!parsed.success) fail('invalid-argument', 'invalid_request', firstZodMessage(parsed.error))
  const filters = parsed.data
  const db = input.db ?? getFirestore()
  let query = expenseQuery(db, reader, filters)
  if (filters.cursor) {
    const cursorSnap = await db.collection('transactions').doc(filters.cursor).get()
    if (!visibleExpense(cursorSnap.data(), reader) || !matchesFilters(cursorSnap.data() ?? {}, filters)) {
      fail('invalid-argument', 'invalid_cursor', 'Invalid cursor.')
    }
    query = query.startAfter(cursorSnap)
  }
  const snap = await query.limit(filters.limit + 1).get()
  const page = snap.docs.slice(0, filters.limit)
  const hasMore = snap.docs.length > filters.limit
  const attempts = await lastAttemptsById(db, page.map((doc) => doc.id))
  return {
    items: page.map((doc) => publicExpenseView(doc.id, doc.data(), false, attempts.get(doc.id) ?? null)),
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
    hasMore,
  }
}

export async function runGetExpense(input: { context: CallableContext; data: unknown; db?: Firestore }) {
  const reader = await authorizeExpenseReader(input.context)
  const parsed = getExpenseSchema.safeParse(input.data ?? {})
  if (!parsed.success) fail('invalid-argument', 'invalid_request', firstZodMessage(parsed.error))
  const db = input.db ?? getFirestore()
  const snap = await db.collection('transactions').doc(parsed.data.transactionId).get()
  if (!visibleExpense(snap.data(), reader)) fail('not-found', 'transaction_not_found', NOT_FOUND)
  const attempts = await lastAttemptsById(db, [snap.id])
  return publicExpenseView(snap.id, snap.data() ?? {}, true, attempts.get(snap.id) ?? null)
}

export async function runGetExpenseReceiptUrl(input: {
  context: CallableContext
  data: unknown
  db?: Firestore
  signer?: ExpenseReceiptUrlSigner
  nowMs?: number
}) {
  const reader = await authorizeExpenseReader(input.context)
  const parsed = getExpenseReceiptUrlSchema.safeParse(input.data ?? {})
  if (!parsed.success) fail('invalid-argument', 'invalid_request', firstZodMessage(parsed.error))
  const db = input.db ?? getFirestore()
  const snap = await db.collection('transactions').doc(parsed.data.transactionId).get()
  const data = snap.data()
  if (!visibleExpense(data, reader)) fail('not-found', 'transaction_not_found', NOT_FOUND)
  const payload = (data?.financePayload ?? {}) as DocumentData
  const receipt = payload.receipt
  if (receipt == null || typeof receipt !== 'object') {
    fail('not-found', 'receipt_missing', 'This expense has no receipt.')
  }
  const createdBy = typeof data?.createdBy === 'string' ? data.createdBy : ''
  const pathCheck = validateExpenseReceiptPath({
    receiptPath: typeof receipt.storagePath === 'string' ? receipt.storagePath : '',
    actorUid: createdBy,
    transactionId: snap.id,
  })
  if (!pathCheck.ok || pathCheck.receiptPath == null) {
    fail('failed-precondition', 'invalid_receipt_path', 'Receipt path is not valid.')
  }
  const storedGeneration = receipt.generation
  const generation = typeof storedGeneration === 'string' ? exactGenerationString(storedGeneration) : null
  if (generation == null || generation !== storedGeneration) {
    fail('failed-precondition', 'receipt_generation_invalid', 'Receipt generation is not valid.')
  }
  const nowMs = input.nowMs ?? Date.now()
  const signer = input.signer ?? (async (request) => (await signExpenseReceiptReadUrl(request)).url)
  let url: string
  try {
    url = await signer({ storagePath: pathCheck.receiptPath, generation, nowMs })
  } catch {
    fail('failed-precondition', 'receipt_sign_failed', 'Receipt URL could not be signed.')
  }
  if (!url.includes(`generation=${generation}`)) {
    fail('failed-precondition', 'receipt_generation_invalid', 'Receipt generation is not valid.')
  }
  return {
    url,
    expiresAt: new Date(nowMs + EXPENSE_RECEIPT_URL_TTL_MS).toISOString(),
    method: 'GET' as const,
  }
}

export const listExpenses = functions.region('asia-south1').https.onCall(async (data, context) => {
  return runListExpenses({ context, data })
})

export const getExpense = functions.region('asia-south1').https.onCall(async (data, context) => {
  return runGetExpense({ context, data })
})

export const getExpenseReceiptUrl = functions.region('asia-south1').https.onCall(async (data, context) => {
  return runGetExpenseReceiptUrl({ context, data })
})
