/**
 * Stage 5A Admin-only pending financial approvals list and detail.
 * Supports customer_payment and customer_credit_application only.
 * Uses the read allow-list. Expense decisions stay on approve and reject.
 */
import { getFirestore, type DocumentData, type Firestore, type Query } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { FINANCIAL_APPROVAL_READ_TYPES, isFinancialApprovalType } from '../../../shared/rules/financial-approvals'
import {
  getPendingFinancialApprovalSchema,
  listPendingFinancialApprovalsSchema,
} from '../../../shared/schemas/finance-approvals'
import { requireAdmin } from '../auth/guards'

function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

function fail(status: functions.https.FunctionsErrorCode, code: string, message: string): never {
  throw new functions.https.HttpsError(status, message, { code })
}

function serializeApproval(id: string, data: DocumentData) {
  const lastAttempt =
    data.lastAttempt && typeof data.lastAttempt === 'object'
      ? {
          code: typeof data.lastAttempt.code === 'string' ? data.lastAttempt.code : null,
          message: typeof data.lastAttempt.message === 'string' ? data.lastAttempt.message : null,
          by: typeof data.lastAttempt.by === 'string' ? data.lastAttempt.by : null,
          at: data.lastAttempt.at ?? null,
        }
      : null

  return {
    transactionId: id,
    type: typeof data.type === 'string' ? data.type : '',
    status: typeof data.status === 'string' ? data.status : '',
    submittedBy: typeof data.submittedBy === 'string' ? data.submittedBy : '',
    submittedAt: data.submittedAt ?? null,
    businessDate: typeof data.businessDate === 'string' ? data.businessDate : '',
    customerId: typeof data.customerId === 'string' ? data.customerId : null,
    customerName: typeof data.customerName === 'string' ? data.customerName : '',
    amountPaise: Number(data.amountPaise ?? 0),
    summary: typeof data.summary === 'string' ? data.summary : '',
    lastAttempt,
  }
}

export async function runListPendingFinancialApprovals(input: {
  limit: number
  cursor: string | null
  db?: Firestore
}) {
  const db = input.db ?? getFirestore()
  // Type is part of the query so pending expenses cannot fill the page.
  // One extra row sets hasMore. The old limit+20 buffer existed only for in-memory filtering.
  let query: Query = db
    .collection('approvalRequests')
    .where('status', '==', 'pending')
    .where('type', 'in', [...FINANCIAL_APPROVAL_READ_TYPES])
    .orderBy('submittedAt', 'desc')

  if (input.cursor) {
    const cursorSnap = await db.collection('approvalRequests').doc(input.cursor).get()
    if (cursorSnap.exists) query = query.startAfter(cursorSnap)
  }

  const snap = await query.limit(input.limit + 1).get()
  const filtered = snap.docs.filter((doc) => isFinancialApprovalType(String(doc.data()?.type ?? '')))
  const page = filtered.slice(0, input.limit)
  const hasMore = filtered.length > input.limit

  // Enrich with consumer numbers from transaction snapshots only (no other customer PII).
  const txSnaps = await Promise.all(page.map((doc) => db.collection('transactions').doc(doc.id).get()))
  const items = page.map((doc, index) => {
    const base = serializeApproval(doc.id, doc.data())
    const tx = txSnaps[index].exists ? txSnaps[index].data() ?? {} : {}
    const snapshot = (tx.customerSnapshot ?? {}) as DocumentData
    return {
      ...base,
      consumerNumber: typeof snapshot.consumerNumber === 'string' ? snapshot.consumerNumber : null,
      note:
        typeof (tx.financePayload as DocumentData | undefined)?.note === 'string'
          ? ((tx.financePayload as DocumentData).note as string)
          : null,
      reference:
        typeof (tx.financePayload as DocumentData | undefined)?.reference === 'string'
          ? ((tx.financePayload as DocumentData).reference as string)
          : null,
    }
  })

  return {
    items,
    nextCursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
    hasMore: Boolean(hasMore && page.length > 0),
  }
}

export const listPendingFinancialApprovals = functions.region('asia-south1').https.onCall(async (data, context) => {
  requireAdmin(context)
  const parsed = listPendingFinancialApprovalsSchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  return runListPendingFinancialApprovals(parsed.data)
})

export async function runGetPendingFinancialApproval(input: { transactionId: string; db?: Firestore }) {
  const db = input.db ?? getFirestore()
  const { transactionId } = input
  const [approvalSnap, txSnap] = await Promise.all([
    db.collection('approvalRequests').doc(transactionId).get(),
    db.collection('transactions').doc(transactionId).get(),
  ])

  if (!txSnap.exists) {
    fail('not-found', 'transaction_not_found', 'Transaction not found.')
  }
  const tx = txSnap.data() ?? {}
  const type = typeof tx.type === 'string' ? tx.type : ''
  if (!isFinancialApprovalType(type)) {
    fail('failed-precondition', 'unsupported_type', 'Only customer payments and credit applications are supported.')
  }

  const approval = approvalSnap.exists
    ? serializeApproval(approvalSnap.id, approvalSnap.data() ?? {})
    : {
        transactionId,
        type,
        status: typeof tx.approval === 'string' ? tx.approval : '',
        submittedBy: typeof tx.createdBy === 'string' ? tx.createdBy : '',
        submittedAt: tx.createdAt ?? null,
        businessDate: typeof tx.businessDate === 'string' ? tx.businessDate : '',
        customerId: typeof tx.customerId === 'string' ? tx.customerId : null,
        customerName:
          typeof tx.customerSnapshot?.displayName === 'string' ? tx.customerSnapshot.displayName : '',
        amountPaise: Number(tx.amountsPaise?.amountPaise ?? 0),
        summary: '',
        lastAttempt: null,
      }

  const payload = (tx.financePayload ?? {}) as DocumentData
  const snapshot = (tx.customerSnapshot ?? {}) as DocumentData

  return {
    approval,
    transaction: {
      transactionId,
      type,
      status: typeof tx.status === 'string' ? tx.status : '',
      approval: typeof tx.approval === 'string' ? tx.approval : null,
      businessDate: typeof tx.businessDate === 'string' ? tx.businessDate : '',
      customerKind: tx.customerKind === 'custom' ? 'custom' : 'registered',
      customerId: typeof tx.customerId === 'string' ? tx.customerId : null,
      customerSnapshot: {
        displayName: typeof snapshot.displayName === 'string' ? snapshot.displayName : '',
        consumerNumber: typeof snapshot.consumerNumber === 'string' ? snapshot.consumerNumber : null,
      },
      amountPaise: Number(tx.amountsPaise?.amountPaise ?? payload.amountPaise ?? payload.totalPaise ?? 0),
      paymentMethodName: typeof payload.paymentMethodName === 'string' ? payload.paymentMethodName : null,
      destinationName: typeof payload.destinationName === 'string' ? payload.destinationName : null,
      note: typeof payload.note === 'string' ? payload.note : null,
      reference: typeof payload.reference === 'string' ? payload.reference : null,
      creditCreatedPaise: Number(payload.creditCreatedPaise ?? 0),
      proposedAllocations: Array.isArray(payload.proposedAllocations)
        ? payload.proposedAllocations.map((line: DocumentData) => ({
            obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
            amountPaise: Number(line?.amountPaise ?? 0),
          }))
        : [],
      proposedApplications: Array.isArray(payload.proposedApplications)
        ? payload.proposedApplications.map((line: DocumentData) => ({
            obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
            amountPaise: Number(line?.amountPaise ?? 0),
          }))
        : [],
      createdBy: typeof tx.createdBy === 'string' ? tx.createdBy : null,
      decisionReason: typeof tx.decisionReason === 'string' ? tx.decisionReason : null,
    },
    revalidationNotice: true,
  }
}

export const getPendingFinancialApproval = functions.region('asia-south1').https.onCall(async (data, context) => {
  requireAdmin(context)
  const parsed = getPendingFinancialApprovalSchema.safeParse(data ?? {})
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  return runGetPendingFinancialApproval(parsed.data)
})
