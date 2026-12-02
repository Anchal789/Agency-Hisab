import { FieldValue, getFirestore, type DocumentData } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { todayHisabBusinessDate } from '../../../shared/rules/hisab-date'
import { receiveCustomerPaymentSchema } from '../../../shared/schemas/finance-customer-payments'
import { isAdminRole } from '../../../shared/rules/permissions'
import { requirePermission } from '../auth/permission-guards'
import { writeIdempotencyInTx } from './financial-ledger'
import {
  commitCustomerPaymentFinancialsInTx,
  fail,
  financePayloadFromValidated,
  firstZodMessage,
  paymentRequestHash,
  transactionTimezone,
  validateCustomerPaymentInTx,
} from './customer-payment-core'

/**
 * Stage 5A receiveCustomerPayment.
 * Admin: posts immediately (Step 2).
 * Staff with payments.create: pending_approval only (Step 3). Registered also needs customers.view.
 */

type ReceiveResult = {
  transactionId: string
  reused: boolean
  status: 'posted' | 'pending_approval'
  amountPaise: number
  creditCreatedPaise: number
  businessDate: string
  destinationAccountId: string
}

export const receiveCustomerPayment = functions.region('asia-south1').https.onCall(async (data, context) => {
  const actorUid = await requirePermission(context, 'payments.create')
  const isAdmin = !!context.auth && isAdminRole(context.auth.token.role)

  const parsed = receiveCustomerPaymentSchema.safeParse(data)
  if (!parsed.success) {
    const message = firstZodMessage(parsed.error)
    throw new functions.https.HttpsError(
      'invalid-argument',
      message,
      message === 'duplicate_allocation_target' ? { code: message } : undefined,
    )
  }
  const input = parsed.data

  if (!isAdmin && input.customerKind === 'registered') {
    await requirePermission(context, 'customers.view')
  }

  const hash = paymentRequestHash({
    actorUid,
    customerKind: input.customerKind,
    customerId: input.customerId ?? null,
    customCustomerName: input.customCustomerName ?? null,
    amountPaise: input.amountPaise,
    businessDate: input.businessDate,
    destinationAccountId: input.destinationAccountId,
    paymentMethodId: input.paymentMethodId,
    allocations: input.proposedAllocations,
  })

  const db = getFirestore()
  const today = todayHisabBusinessDate()

  const result = await db.runTransaction(async (tx): Promise<ReceiveResult> => {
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
        if (!existing.exists || existingData.type !== 'customer_payment') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored payment result is incomplete.')
        }
        const status = existingData.status
        if (status !== 'posted' && status !== 'pending_approval') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored payment result is incomplete.')
        }
        if (isAdmin && status !== 'posted') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored payment result is incomplete.')
        }
        const payload = (existingData.financePayload ?? {}) as DocumentData
        return {
          transactionId: row.transactionId,
          reused: true,
          status,
          amountPaise: Number(existingData.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0),
          creditCreatedPaise: Number(payload.creditCreatedPaise ?? 0),
          businessDate: typeof existingData.businessDate === 'string' ? existingData.businessDate : input.businessDate,
          destinationAccountId:
            typeof payload.destinationAccountId === 'string' ? payload.destinationAccountId : input.destinationAccountId,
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

    const validated = await validateCustomerPaymentInTx(tx, db, {
      customerKind: input.customerKind,
      customerId: input.customerId ?? null,
      customCustomerName: input.customCustomerName ?? null,
      amountPaise: input.amountPaise,
      paymentMethodId: input.paymentMethodId,
      destinationAccountId: input.destinationAccountId,
      businessDate: input.businessDate,
      note: input.note ?? null,
      reference: input.reference ?? null,
      proposedAllocations: input.proposedAllocations,
      today,
      enforceReconciliation: isAdmin,
      refreshRegisteredSnapshot: true,
    })
    if (!validated.ok) {
      fail('failed-precondition', validated.code, validated.message)
    }
    const plan = validated.value

    if (isAdmin) {
      const financial = await commitCustomerPaymentFinancialsInTx(tx, db, {
        actorUid,
        transactionId: input.transactionId,
        idempotencyKey: input.idempotencyKey,
        validated: plan,
      })
      if (!financial.ok) fail('failed-precondition', financial.code, financial.message)

      tx.set(db.collection('transactions').doc(input.transactionId), {
        type: 'customer_payment',
        status: 'posted',
        approval: 'not_required',
        businessDate: plan.businessDate,
        timezone: transactionTimezone(),
        customerId: plan.customerId,
        customerKind: plan.customerKind,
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
        financePayload: financePayloadFromValidated(plan, financial.ledgerEntryId),
      })

      tx.set(db.collection('auditLogs').doc(), {
        action: 'finance.customer_payment_posted',
        actorUid,
        transactionId: input.transactionId,
        customerId: plan.customerId,
        customerKind: plan.customerKind,
        amountPaise: plan.amountPaise,
        creditCreatedPaise: plan.plan.creditCreatedPaise,
        destinationAccountId: plan.destinationAccountId,
        businessDate: plan.businessDate,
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
        creditCreatedPaise: plan.plan.creditCreatedPaise,
        businessDate: plan.businessDate,
        destinationAccountId: plan.destinationAccountId,
      }
    }

    // Staff pending: zero financial effects. Reconciliation flag does not block submit.
    tx.set(db.collection('transactions').doc(input.transactionId), {
      type: 'customer_payment',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: plan.businessDate,
      timezone: transactionTimezone(),
      customerId: plan.customerId,
      customerKind: plan.customerKind,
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
      financePayload: financePayloadFromValidated(plan, null),
    })

    tx.set(db.collection('approvalRequests').doc(input.transactionId), {
      transactionId: input.transactionId,
      type: 'customer_payment',
      status: 'pending',
      submittedBy: actorUid,
      submittedAt: FieldValue.serverTimestamp(),
      businessDate: plan.businessDate,
      customerId: plan.customerId,
      customerName: plan.snapshot.displayName,
      amountPaise: plan.amountPaise,
      summary: `${plan.snapshot.displayName} · ${plan.amountPaise} paise`,
      decision: null,
      decidedBy: null,
      decidedAt: null,
      reason: null,
      lastAttempt: null,
    })

    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.customer_payment_submitted',
      actorUid,
      transactionId: input.transactionId,
      customerId: plan.customerId,
      customerKind: plan.customerKind,
      amountPaise: plan.amountPaise,
      creditCreatedPaise: plan.plan.creditCreatedPaise,
      destinationAccountId: plan.destinationAccountId,
      businessDate: plan.businessDate,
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
      status: 'pending_approval',
      amountPaise: plan.amountPaise,
      creditCreatedPaise: plan.plan.creditCreatedPaise,
      businessDate: plan.businessDate,
      destinationAccountId: plan.destinationAccountId,
    }
  })

  return { ok: true, ...result }
})
