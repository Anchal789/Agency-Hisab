import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { rejectFinancialTransactionSchema } from '../../../shared/schemas/finance-customer-payments'
import { isAdminRole } from '../../../shared/rules/permissions'
import { requirePermission } from '../auth/permission-guards'
import { fail, firstZodMessage, rejectRequestHash } from './customer-payment-core'

/**
 * Stage 5A Admin rejection for pending customer_payment and customer_credit_application.
 * Creates no financial effects. Terminal once rejected.
 */

function isSupportedRejectType(value: unknown): value is 'customer_payment' | 'customer_credit_application' {
  return value === 'customer_payment' || value === 'customer_credit_application'
}

type RejectResult = {
  transactionId: string
  reused: boolean
  status: 'rejected'
  reason: string
}

export const rejectFinancialTransaction = functions.region('asia-south1').https.onCall(async (data, context) => {
  const actorUid = await requirePermission(context, 'payments.create')
  if (!context.auth || !isAdminRole(context.auth.token.role)) {
    fail('permission-denied', 'admin_required', 'Only an administrator can reject a financial transaction.')
  }

  const parsed = rejectFinancialTransactionSchema.safeParse(data)
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const input = parsed.data
  const hash = rejectRequestHash({
    actorUid,
    transactionId: input.transactionId,
    reason: input.reason,
  })

  const db = getFirestore()
  const result = await db.runTransaction(async (tx): Promise<RejectResult> => {
    const idemRef = db.collection('idempotencyRecords').doc(input.idempotencyKey)
    const idemSnap = await tx.get(idemRef)
    if (idemSnap.exists) {
      const row = idemSnap.data() ?? {}
      const owner = typeof row.actorUid === 'string' ? row.actorUid : ''
      if (owner !== actorUid) {
        fail('permission-denied', 'permission_denied', 'You do not have permission to do that.')
      }
      if (row.requestHash === hash && typeof row.transactionId === 'string') {
        const existing = await tx.get(db.collection('transactions').doc(row.transactionId))
        const existingData = existing.data() ?? {}
        if (existing.exists && existingData.status === 'rejected') {
          return {
            transactionId: row.transactionId,
            reused: true,
            status: 'rejected',
            reason: typeof existingData.decisionReason === 'string' ? existingData.decisionReason : input.reason,
          }
        }
      }
      fail(
        'already-exists',
        'idempotency_conflict',
        'This request conflicts with a previous submission that used the same idempotency key.',
      )
    }

    const txRef = db.collection('transactions').doc(input.transactionId)
    const approvalRef = db.collection('approvalRequests').doc(input.transactionId)
    const [txSnap, approvalSnap] = await Promise.all([tx.get(txRef), tx.get(approvalRef)])
    const row = txSnap.data() ?? {}

    if (!txSnap.exists) {
      fail('not-found', 'transaction_not_found', 'Transaction not found.')
    }
    if (!isSupportedRejectType(row.type)) {
      fail(
        'failed-precondition',
        'unsupported_type',
        'Only customer payments and credit applications can be rejected.',
      )
    }
    if (row.status === 'rejected') {
      // Same actor / different key observing rejected: store alias without rewriting history.
      tx.set(idemRef, {
        actorUid,
        requestHash: hash,
        transactionId: input.transactionId,
        state: 'terminal',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
      return {
        transactionId: input.transactionId,
        reused: true,
        status: 'rejected',
        reason: typeof row.decisionReason === 'string' ? row.decisionReason : input.reason,
      }
    }
    if (row.status !== 'pending_approval') {
      fail('failed-precondition', 'transaction_terminal', 'Only a pending transaction can be rejected.')
    }
    if (approvalSnap.exists && approvalSnap.data()?.status !== 'pending') {
      fail('failed-precondition', 'transaction_terminal', 'Only a pending transaction can be rejected.')
    }

    tx.update(txRef, {
      status: 'rejected',
      approval: 'rejected',
      decidedBy: actorUid,
      decidedAt: FieldValue.serverTimestamp(),
      decisionReason: input.reason,
      updatedAt: FieldValue.serverTimestamp(),
    })
    if (approvalSnap.exists) {
      tx.update(approvalRef, {
        status: 'rejected',
        decision: 'rejected',
        decidedBy: actorUid,
        decidedAt: FieldValue.serverTimestamp(),
        reason: input.reason,
        lastAttempt: null,
      })
    }
    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.financial_transaction_rejected',
      actorUid,
      transactionId: input.transactionId,
      type: row.type,
      reason: input.reason,
      createdAt: FieldValue.serverTimestamp(),
    })
    tx.set(idemRef, {
      actorUid,
      requestHash: hash,
      transactionId: input.transactionId,
      state: 'terminal',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    return {
      transactionId: input.transactionId,
      reused: false,
      status: 'rejected',
      reason: input.reason,
    }
  })

  return { ok: true, ...result }
})
