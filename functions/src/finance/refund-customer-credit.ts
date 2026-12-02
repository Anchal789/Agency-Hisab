import { FieldValue, getFirestore, type DocumentData } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { todayHisabBusinessDate } from '../../../shared/rules/hisab-date'
import { refundCustomerCreditSchema } from '../../../shared/schemas/finance-customer-payments'
import { requireAdmin } from '../auth/guards'
import { writeIdempotencyInTx } from './financial-ledger'
import {
  commitCustomerCreditRefundFinancialsInTx,
  creditRefundFinancePayload,
  fail,
  firstZodMessage,
  refundRequestHash,
  transactionTimezone,
  validateCustomerCreditRefundInTx,
} from './customer-payment-core'

/**
 * Stage 5A refundCustomerCredit.
 * Admin-only immediate post. Debits destination and reduces customer credit.
 * Not an expense. Staff cannot refund, including by replaying an Admin key.
 */

type RefundResult = {
  transactionId: string
  reused: boolean
  status: 'posted'
  amountPaise: number
  businessDate: string
  customerId: string
  destinationAccountId: string
  creditObligationId: string
}

export const refundCustomerCredit = functions.region('asia-south1').https.onCall(async (data, context) => {
  // Authorization before any stored idempotency result is returned.
  const actorUid = requireAdmin(context)

  const parsed = refundCustomerCreditSchema.safeParse(data)
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const input = parsed.data

  const hash = refundRequestHash({
    actorUid,
    customerId: input.customerId,
    amountPaise: input.amountPaise,
    businessDate: input.businessDate,
    destinationAccountId: input.destinationAccountId,
    reason: input.reason,
  })

  const db = getFirestore()
  const today = todayHisabBusinessDate()

  const result = await db.runTransaction(async (tx): Promise<RefundResult> => {
    const idemSnap = await tx.get(db.collection('idempotencyRecords').doc(input.idempotencyKey))
    if (idemSnap.exists) {
      const row = idemSnap.data() ?? {}
      const owner = typeof row.actorUid === 'string' ? row.actorUid : ''
      if (owner !== actorUid) {
        fail('permission-denied', 'permission_denied', 'You do not have permission to do that.')
      }
      if (row.requestHash === hash && typeof row.transactionId === 'string') {
        const existing = await tx.get(db.collection('transactions').doc(row.transactionId))
        const existingData = existing.data() ?? {}
        if (!existing.exists || existingData.type !== 'customer_credit_refund' || existingData.status !== 'posted') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored refund result is incomplete.')
        }
        const payload = (existingData.financePayload ?? {}) as DocumentData
        return {
          transactionId: row.transactionId,
          reused: true,
          status: 'posted',
          amountPaise: Number(existingData.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0),
          businessDate: typeof existingData.businessDate === 'string' ? existingData.businessDate : input.businessDate,
          customerId: typeof existingData.customerId === 'string' ? existingData.customerId : input.customerId,
          destinationAccountId:
            typeof payload.destinationAccountId === 'string' ? payload.destinationAccountId : input.destinationAccountId,
          creditObligationId:
            typeof payload.creditObligationId === 'string' ? payload.creditObligationId : '',
        }
      }
      fail(
        'already-exists',
        'idempotency_conflict',
        'This request conflicts with a previous submission that used the same idempotency key.',
      )
    }

    const existingTx = await tx.get(db.collection('transactions').doc(input.transactionId))
    if (existingTx.exists) {
      fail('already-exists', 'transaction_id_used', 'Transaction id is already used.')
    }

    const validated = await validateCustomerCreditRefundInTx(tx, db, {
      customerId: input.customerId,
      destinationAccountId: input.destinationAccountId,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate,
      reason: input.reason,
      today,
    })
    if (!validated.ok) {
      fail('failed-precondition', validated.code, validated.message)
    }
    const plan = validated.value

    const financial = await commitCustomerCreditRefundFinancialsInTx(tx, db, {
      actorUid,
      transactionId: input.transactionId,
      idempotencyKey: input.idempotencyKey,
      validated: plan,
    })
    if (!financial.ok) fail('failed-precondition', financial.code, financial.message)

    tx.set(db.collection('transactions').doc(input.transactionId), {
      type: 'customer_credit_refund',
      status: 'posted',
      approval: 'not_required',
      businessDate: plan.businessDate,
      timezone: transactionTimezone(),
      customerId: plan.customerId,
      customerKind: 'registered',
      customerSnapshot: plan.snapshot,
      idempotencyKey: input.idempotencyKey,
      createdBy: actorUid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      recordScope: 'operational',
      amountsPaise: { amountPaise: plan.amountPaise },
      financePayload: creditRefundFinancePayload(plan, financial.ledgerEntryId),
    })

    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.customer_credit_refund_posted',
      actorUid,
      transactionId: input.transactionId,
      customerId: plan.customerId,
      amountPaise: plan.amountPaise,
      destinationAccountId: plan.destinationAccountId,
      creditObligationId: plan.creditObligationId,
      businessDate: plan.businessDate,
      reason: plan.reason,
      createdAt: FieldValue.serverTimestamp(),
    })

    writeIdempotencyInTx(tx, db, {
      key: input.idempotencyKey,
      actorUid,
      requestHash: hash,
      transactionId: input.transactionId,
    })

    return {
      transactionId: input.transactionId,
      reused: false,
      status: 'posted',
      amountPaise: plan.amountPaise,
      businessDate: plan.businessDate,
      customerId: plan.customerId,
      destinationAccountId: plan.destinationAccountId,
      creditObligationId: plan.creditObligationId,
    }
  })

  return { ok: true, ...result }
})
