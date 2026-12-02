/**
 * Stage 5A read callables: dues list/detail, payment history, payment/refund detail for receipts.
 * Cloud Functions only. Does not widen Firestore Rules.
 */
import { getFirestore, type DocumentData } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { parseAgencySettings } from '../../../shared/models/agency-config'
import { customerCreditObligationId } from '../../../shared/models/customer-payments'
import {
  duesAgingDays,
  isDuesHistoryType,
  isOutstandingMoneyDue,
  obligationLabel,
  type DueMoneyObligation,
} from '../../../shared/rules/customer-dues'
import { todayHisabBusinessDate } from '../../../shared/rules/hisab-date'
import { isAdminRole } from '../../../shared/rules/permissions'
import {
  getCustomerDueDetailSchema,
  getCustomerPaymentSchema,
  listCustomerDuesSchema,
  listCustomerPaymentHistorySchema,
} from '../../../shared/schemas/finance-customer-dues'
import { requirePermission } from '../auth/permission-guards'
import { getGateState, getPublicationPointer } from './opening-context'

function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

function fail(status: functions.https.FunctionsErrorCode, code: string, message: string): never {
  throw new functions.https.HttpsError(status, message, { code })
}

/** Admin or staff with payments.create + customers.view. */
async function requireRegisteredDuesAccess(context: functions.https.CallableContext): Promise<string> {
  const uid = await requirePermission(context, 'payments.create')
  if (context.auth && isAdminRole(context.auth.token.role)) return uid
  await requirePermission(context, 'customers.view')
  return uid
}

/** Walk-in payment/receipt: Admin or payments.create only. */
async function requireWalkInPaymentAccess(context: functions.https.CallableContext): Promise<string> {
  return requirePermission(context, 'payments.create')
}

function asDueObligation(id: string, data: DocumentData): DueMoneyObligation {
  return {
    obligationId: id,
    kind: typeof data.kind === 'string' ? data.kind : '',
    status: typeof data.status === 'string' ? data.status : '',
    originalAmountPaise: Number(data.originalAmountPaise),
    settledAmountPaise: Number(data.settledAmountPaise),
    outstandingAmountPaise: Number(data.outstandingAmountPaise),
    businessDate: typeof data.businessDate === 'string' ? data.businessDate : '',
    recordScope: typeof data.recordScope === 'string' ? data.recordScope : '',
    openingSessionId: typeof data.openingSessionId === 'string' ? data.openingSessionId : null,
    openingGenerationId: typeof data.openingGenerationId === 'string' ? data.openingGenerationId : null,
    originTransactionId: typeof data.originTransactionId === 'string' ? data.originTransactionId : null,
    customerId: typeof data.customerId === 'string' ? data.customerId : null,
    customerName: typeof data.customerName === 'string' ? data.customerName : null,
  }
}

function customerDisplay(data: DocumentData | undefined): { displayName: string; consumerNumber: string | null } {
  const displayName =
    (typeof data?.displayName === 'string' && data.displayName.trim()) ||
    [data?.firstName, data?.lastName].filter((part) => typeof part === 'string' && part.trim()).join(' ').trim() ||
    'Customer'
  const consumerNumber =
    typeof data?.consumerNumber === 'string' && data.consumerNumber.trim() ? data.consumerNumber.trim() : null
  return { displayName, consumerNumber }
}

function matchesSearch(
  search: string | null,
  displayName: string,
  consumerNumber: string | null,
): boolean {
  if (!search) return true
  const needle = search.toLowerCase()
  return displayName.toLowerCase().includes(needle) || Boolean(consumerNumber?.toLowerCase().includes(needle))
}

async function loadPublication() {
  const [gate, publication] = await Promise.all([getGateState(), getPublicationPointer()])
  if (gate.state !== 'published' || !publication.publishedSessionId || !publication.publishedGenerationId) {
    return null
  }
  return {
    publishedSessionId: publication.publishedSessionId,
    publishedGenerationId: publication.publishedGenerationId,
  }
}

async function fetchOutstandingMoneyDocs(limitPerStatus: number) {
  const db = getFirestore()
  const [openSnap, partialSnap] = await Promise.all([
    db.collection('obligations').where('kind', '==', 'money').where('status', '==', 'open').limit(limitPerStatus).get(),
    db
      .collection('obligations')
      .where('kind', '==', 'money')
      .where('status', '==', 'partial')
      .limit(limitPerStatus)
      .get(),
  ])
  return [...openSnap.docs, ...partialSnap.docs]
}

function serializeHistoryRow(id: string, data: DocumentData) {
  const payload = (data.financePayload ?? {}) as DocumentData
  const type = typeof data.type === 'string' ? data.type : ''
  const amountPaise =
    type === 'customer_credit_application'
      ? Number(data.amountsPaise?.amountPaise ?? payload.totalPaise ?? 0)
      : Number(data.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0)
  return {
    transactionId: id,
    type,
    status: typeof data.status === 'string' ? data.status : '',
    approval: typeof data.approval === 'string' ? data.approval : null,
    businessDate: typeof data.businessDate === 'string' ? data.businessDate : '',
    amountPaise,
    paymentMethodName: typeof payload.paymentMethodName === 'string' ? payload.paymentMethodName : null,
    destinationName: typeof payload.destinationName === 'string' ? payload.destinationName : null,
    note: typeof payload.note === 'string' ? payload.note : null,
    reference: typeof payload.reference === 'string' ? payload.reference : null,
    creditCreatedPaise: Number(payload.creditCreatedPaise ?? 0),
    reason: typeof payload.reason === 'string' ? payload.reason : null,
    receiptEligible:
      data.status === 'posted' && (type === 'customer_payment' || type === 'customer_credit_refund'),
  }
}

export const listCustomerDues = functions.region('asia-south1').https.onCall(async (data, context) => {
  await requireRegisteredDuesAccess(context)
  const parsed = listCustomerDuesSchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const input = parsed.data
  const today = todayHisabBusinessDate()
  const publication = await loadPublication()
  if (!publication) {
    return {
      published: false,
      today,
      items: [] as unknown[],
      nextCursor: null as string | null,
      hasMore: false,
    }
  }

  const docs = await fetchOutstandingMoneyDocs(200)
  const byCustomer = new Map<
    string,
    {
      totalOutstandingPaise: number
      obligationCount: number
      oldestBusinessDate: string | null
    }
  >()

  for (const doc of docs) {
    const obligation = asDueObligation(doc.id, doc.data())
    if (!isOutstandingMoneyDue(obligation, publication) || !obligation.customerId) continue
    const current = byCustomer.get(obligation.customerId) ?? {
      totalOutstandingPaise: 0,
      obligationCount: 0,
      oldestBusinessDate: null as string | null,
    }
    current.totalOutstandingPaise += obligation.outstandingAmountPaise
    current.obligationCount += 1
    if (
      !current.oldestBusinessDate ||
      (obligation.businessDate && obligation.businessDate < current.oldestBusinessDate)
    ) {
      current.oldestBusinessDate = obligation.businessDate || current.oldestBusinessDate
    }
    byCustomer.set(obligation.customerId, current)
  }

  let customerIds = [...byCustomer.keys()].sort()
  if (input.cursor) {
    customerIds = customerIds.filter((id) => id > input.cursor!)
  }

  const db = getFirestore()
  const items: Array<{
    customerId: string
    displayName: string
    consumerNumber: string | null
    totalOutstandingPaise: number
    obligationCount: number
    oldestBusinessDate: string | null
    agingDays: number | null
    creditOutstandingPaise: number
  }> = []

  // Fetch customer pages until we fill the limit (search may skip some).
  let scanIndex = 0
  while (items.length < input.limit && scanIndex < customerIds.length) {
    const batchIds = customerIds.slice(scanIndex, scanIndex + Math.max(input.limit * 2, 20))
    scanIndex += batchIds.length
    if (batchIds.length === 0) break

    const customerSnaps = await Promise.all(batchIds.map((id) => db.collection('customers').doc(id).get()))
    const creditSnaps = await Promise.all(
      batchIds.map((id) => db.collection('obligations').doc(customerCreditObligationId(id)).get()),
    )

    for (let i = 0; i < batchIds.length; i += 1) {
      if (items.length >= input.limit) break
      const customerId = batchIds[i]
      const customerSnap = customerSnaps[i]
      if (!customerSnap.exists) continue
      const { displayName, consumerNumber } = customerDisplay(customerSnap.data())
      if (!matchesSearch(input.search, displayName, consumerNumber)) continue
      const agg = byCustomer.get(customerId)
      if (!agg) continue
      const creditData = creditSnaps[i].exists ? creditSnaps[i].data() : null
      const creditOutstandingPaise =
        creditData?.kind === 'customer_credit' && Number.isSafeInteger(Number(creditData.outstandingAmountPaise))
          ? Number(creditData.outstandingAmountPaise)
          : 0
      items.push({
        customerId,
        displayName,
        consumerNumber,
        totalOutstandingPaise: agg.totalOutstandingPaise,
        obligationCount: agg.obligationCount,
        oldestBusinessDate: agg.oldestBusinessDate,
        agingDays: agg.oldestBusinessDate ? duesAgingDays(agg.oldestBusinessDate, today) : null,
        creditOutstandingPaise,
      })
    }
  }

  const lastId = items.length > 0 ? items[items.length - 1].customerId : null
  const hasMore = Boolean(lastId) && customerIds.some((id) => id > lastId!)

  return {
    published: true,
    today,
    items,
    nextCursor: hasMore ? lastId : null,
    hasMore,
  }
})

export const getCustomerDueDetail = functions.region('asia-south1').https.onCall(async (data, context) => {
  await requireRegisteredDuesAccess(context)
  const parsed = getCustomerDueDetailSchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const { customerId } = parsed.data
  const db = getFirestore()
  const today = todayHisabBusinessDate()
  const publication = await loadPublication()

  const customerSnap = await db.collection('customers').doc(customerId).get()
  if (!customerSnap.exists) {
    fail('not-found', 'customer_not_found', 'Customer not found.')
  }
  const { displayName, consumerNumber } = customerDisplay(customerSnap.data())

  const [openSnap, partialSnap, creditSnap, historySnap] = await Promise.all([
    db
      .collection('obligations')
      .where('kind', '==', 'money')
      .where('customerId', '==', customerId)
      .where('status', '==', 'open')
      .limit(100)
      .get(),
    db
      .collection('obligations')
      .where('kind', '==', 'money')
      .where('customerId', '==', customerId)
      .where('status', '==', 'partial')
      .limit(100)
      .get(),
    db.collection('obligations').doc(customerCreditObligationId(customerId)).get(),
    db
      .collection('transactions')
      .where('customerId', '==', customerId)
      .orderBy('businessDate', 'desc')
      .limit(40)
      .get(),
  ])

  const obligations = [...openSnap.docs, ...partialSnap.docs]
    .map((doc) => asDueObligation(doc.id, doc.data()))
    .filter((row) => isOutstandingMoneyDue(row, publication))
    .sort((left, right) => left.businessDate.localeCompare(right.businessDate))
    .map((row) => ({
      obligationId: row.obligationId,
      originalAmountPaise: row.originalAmountPaise,
      settledAmountPaise: row.settledAmountPaise,
      outstandingAmountPaise: row.outstandingAmountPaise,
      businessDate: row.businessDate,
      status: row.status,
      recordScope: row.recordScope,
      label: obligationLabel(row),
      agingDays: duesAgingDays(row.businessDate, today),
      originTransactionId: row.originTransactionId,
    }))

  const totalOutstandingPaise = obligations.reduce((sum, row) => sum + row.outstandingAmountPaise, 0)

  const creditData = creditSnap.exists ? creditSnap.data() : null
  const credit =
    creditData?.kind === 'customer_credit'
      ? {
          creditObligationId: creditSnap.id,
          originalAmountPaise: Number(creditData.originalAmountPaise ?? 0),
          settledAmountPaise: Number(creditData.settledAmountPaise ?? 0),
          outstandingAmountPaise: Number(creditData.outstandingAmountPaise ?? 0),
          status: typeof creditData.status === 'string' ? creditData.status : 'open',
          businessDate: typeof creditData.businessDate === 'string' ? creditData.businessDate : null,
        }
      : null

  const recentHistory = historySnap.docs
    .filter((doc) => isDuesHistoryType(String(doc.data()?.type ?? '')))
    .slice(0, 20)
    .map((doc) => serializeHistoryRow(doc.id, doc.data()))

  return {
    published: Boolean(publication),
    today,
    customer: { customerId, displayName, consumerNumber },
    totalOutstandingPaise,
    obligations,
    credit,
    recentHistory,
  }
})

export const listCustomerPaymentHistory = functions.region('asia-south1').https.onCall(async (data, context) => {
  await requireRegisteredDuesAccess(context)
  const parsed = listCustomerPaymentHistorySchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const input = parsed.data
  const db = getFirestore()

  // Verify customer exists so a raw unknown id does not invent empty "authorized" history for leaks via timing alone.
  const customerSnap = await db.collection('customers').doc(input.customerId).get()
  if (!customerSnap.exists) {
    fail('not-found', 'customer_not_found', 'Customer not found.')
  }

  let query = db
    .collection('transactions')
    .where('customerId', '==', input.customerId)
    .orderBy('businessDate', 'desc')
    .limit(input.limit + 15)

  if (input.cursor) {
    const cursorSnap = await db.collection('transactions').doc(input.cursor).get()
    if (cursorSnap.exists) {
      query = db
        .collection('transactions')
        .where('customerId', '==', input.customerId)
        .orderBy('businessDate', 'desc')
        .startAfter(cursorSnap)
        .limit(input.limit + 15)
    }
  }

  const snap = await query.get()
  const filtered = snap.docs.filter((doc) => isDuesHistoryType(String(doc.data()?.type ?? '')))
  const page = filtered.slice(0, input.limit)
  const hasMore = filtered.length > input.limit || snap.size > page.length

  return {
    customerId: input.customerId,
    items: page.map((doc) => serializeHistoryRow(doc.id, doc.data())),
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
    hasMore,
  }
})

export const getCustomerPayment = functions.region('asia-south1').https.onCall(async (data, context) => {
  const parsed = getCustomerPaymentSchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const { transactionId } = parsed.data
  const db = getFirestore()
  const txSnap = await db.collection('transactions').doc(transactionId).get()
  if (!txSnap.exists) {
    fail('not-found', 'transaction_not_found', 'Transaction not found.')
  }
  const row = txSnap.data() ?? {}
  const type = typeof row.type === 'string' ? row.type : ''
  if (!isDuesHistoryType(type)) {
    fail('failed-precondition', 'unsupported_type', 'This transaction is not a customer payment record.')
  }

  const customerKind = row.customerKind === 'custom' ? 'custom' : 'registered'
  if (customerKind === 'registered') {
    await requireRegisteredDuesAccess(context)
  } else {
    await requireWalkInPaymentAccess(context)
  }

  const payload = (row.financePayload ?? {}) as DocumentData
  const agencySnap = await db.collection('settings').doc('agency').get()
  const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)

  let allocations: Array<{
    obligationId: string
    amountPaise: number
    businessDate: string | null
    label: string
  }> = []
  let applications: Array<{
    targetObligationId: string
    amountPaise: number
    businessDate: string | null
  }> = []

  if (type === 'customer_payment' && row.status === 'posted') {
    const allocSnap = await db
      .collection('paymentAllocations')
      .where('paymentTransactionId', '==', transactionId)
      .limit(100)
      .get()
    const obligationIds = allocSnap.docs
      .map((doc) => String(doc.data()?.obligationId ?? ''))
      .filter(Boolean)
    const obligationSnaps = await Promise.all(
      obligationIds.map((id) => db.collection('obligations').doc(id).get()),
    )
    const obligationById = new Map(
      obligationSnaps.filter((snap) => snap.exists).map((snap) => [snap.id, asDueObligation(snap.id, snap.data() ?? {})]),
    )
    allocations = allocSnap.docs.map((doc) => {
      const data = doc.data()
      const obligationId = String(data.obligationId ?? '')
      const obligation = obligationById.get(obligationId)
      return {
        obligationId,
        amountPaise: Number(data.amountPaise ?? 0),
        businessDate: obligation?.businessDate ?? (typeof data.businessDate === 'string' ? data.businessDate : null),
        label: obligation ? obligationLabel(obligation) : 'Money due',
      }
    })
  }

  if (type === 'customer_credit_application' && row.status === 'posted') {
    const appSnap = await db
      .collection('creditApplications')
      .where('applicationTransactionId', '==', transactionId)
      .limit(100)
      .get()
    applications = appSnap.docs.map((doc) => {
      const data = doc.data()
      return {
        targetObligationId: String(data.targetObligationId ?? ''),
        amountPaise: Number(data.amountPaise ?? 0),
        businessDate: typeof data.businessDate === 'string' ? data.businessDate : null,
      }
    })
  }

  // Pending proposals for detail view (not financial effects).
  const proposedAllocations = Array.isArray(payload.proposedAllocations)
    ? payload.proposedAllocations.map((line: DocumentData) => ({
        obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
        amountPaise: Number(line?.amountPaise ?? 0),
      }))
    : []
  const proposedApplications = Array.isArray(payload.proposedApplications)
    ? payload.proposedApplications.map((line: DocumentData) => ({
        obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
        amountPaise: Number(line?.amountPaise ?? 0),
      }))
    : []

  const amountPaise =
    type === 'customer_credit_application'
      ? Number(row.amountsPaise?.amountPaise ?? payload.totalPaise ?? 0)
      : Number(row.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0)

  const snapshot = (row.customerSnapshot ?? {}) as DocumentData

  return {
    transactionId,
    type,
    status: typeof row.status === 'string' ? row.status : '',
    approval: typeof row.approval === 'string' ? row.approval : null,
    businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
    customerKind,
    customerId: typeof row.customerId === 'string' ? row.customerId : null,
    customerSnapshot: {
      displayName: typeof snapshot.displayName === 'string' ? snapshot.displayName : '',
      consumerNumber: typeof snapshot.consumerNumber === 'string' ? snapshot.consumerNumber : null,
    },
    amountPaise,
    paymentMethodName: typeof payload.paymentMethodName === 'string' ? payload.paymentMethodName : null,
    destinationName: typeof payload.destinationName === 'string' ? payload.destinationName : null,
    note: typeof payload.note === 'string' ? payload.note : null,
    reference: typeof payload.reference === 'string' ? payload.reference : null,
    creditCreatedPaise: Number(payload.creditCreatedPaise ?? 0),
    reason: typeof payload.reason === 'string' ? payload.reason : null,
    creditObligationId: typeof payload.creditObligationId === 'string' ? payload.creditObligationId : null,
    allocations,
    applications,
    proposedAllocations,
    proposedApplications,
    receiptEligible: row.status === 'posted' && (type === 'customer_payment' || type === 'customer_credit_refund'),
    agency: {
      name: agency.name || 'Agency',
    },
  }
})
