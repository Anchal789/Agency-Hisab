import { FieldValue, getFirestore, type DocumentData } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { todayHisabBusinessDate } from '../../../shared/rules/hisab-date'
import { applyCustomerCreditSchema } from '../../../shared/schemas/finance-customer-payments'
import { isAdminRole } from '../../../shared/rules/permissions'
import { requirePermission } from '../auth/permission-guards'
import { writeIdempotencyInTx } from './financial-ledger'
import {
  commitCustomerCreditApplicationFinancialsInTx,
  creditApplicationFinancePayload,
  creditApplicationRequestHash,
  fail,
  firstZodMessage,
  transactionTimezone,
  validateCustomerCreditApplicationInTx,
} from './customer-payment-core'

/**
 * Stage 5A applyCustomerCredit.
 * Admin: posts immediately (no cash movement).
 * Staff with payments.create + customers.view: pending_approval only.
 */

type ApplyResult = {
  transactionId: string
  reused: boolean
  status: 'posted' | 'pending_approval'
  totalPaise: number
  businessDate: string
  customerId: string
}

export const applyCustomerCredit = functions.region('asia-south1').https.onCall(async (data, context) => {
  const actorUid = await requirePermission(context, 'payments.create')
  const isAdmin = !!context.auth && isAdminRole(context.auth.token.role)

  const parsed = applyCustomerCreditSchema.safeParse(data)
  if (!parsed.success) {
    const message = firstZodMessage(parsed.error)
    throw new functions.https.HttpsError(
      'invalid-argument',
      message,
      message === 'duplicate_allocation_target' ? { code: message } : undefined,
    )
  }
  const input = parsed.data

  if (!isAdmin) {
    await requirePermission(context, 'customers.view')
  }

  const hash = creditApplicationRequestHash({
    actorUid,
    customerId: input.customerId,
    businessDate: input.businessDate,
    applications: input.proposedApplications,
  })

  const db = getFirestore()
  const today = todayHisabBusinessDate()

  const result = await db.runTransaction(async (tx): Promise<ApplyResult> => {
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
        if (!existing.exists || existingData.type !== 'customer_credit_application') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored credit application result is incomplete.')
        }
        const status = existingData.status
        if (status !== 'posted' && status !== 'pending_approval') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored credit application result is incomplete.')
        }
        if (isAdmin && status !== 'posted') {
          fail('failed-precondition', 'idempotency_incomplete', 'Stored credit application result is incomplete.')
        }
        const payload = (existingData.financePayload ?? {}) as DocumentData
        return {
          transactionId: row.transactionId,
          reused: true,
          status,
          totalPaise: Number(existingData.amountsPaise?.amountPaise ?? payload.totalPaise ?? 0),
          businessDate: typeof existingData.businessDate === 'string' ? existingData.businessDate : input.businessDate,
          customerId:
            typeof existingData.customerId === 'string' ? existingData.customerId : input.customerId,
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

    const validated = await validateCustomerCreditApplicationInTx(tx, db, {
      customerId: input.customerId,
      businessDate: input.businessDate,
      proposedApplications: input.proposedApplications,
      today,
    })
    if (!validated.ok) {
      fail('failed-precondition', validated.code, validated.message)
    }
    const plan = validated.value

    if (isAdmin) {
      const financial = await commitCustomerCreditApplicationFinancialsInTx(tx, db, {
        actorUid,
        transactionId: input.transactionId,
        validated: plan,
      })
      if (!financial.ok) fail('failed-precondition', financial.code, financial.message)

      tx.set(db.collection('transactions').doc(input.transactionId), {
        type: 'customer_credit_application',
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
        amountsPaise: { amountPaise: plan.totalPaise },
        financePayload: creditApplicationFinancePayload(plan),
      })

      tx.set(db.collection('auditLogs').doc(), {
        action: 'finance.customer_credit_application_posted',
        actorUid,
        transactionId: input.transactionId,
        customerId: plan.customerId,
        totalPaise: plan.totalPaise,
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
        totalPaise: plan.totalPaise,
        businessDate: plan.businessDate,
        customerId: plan.customerId,
      }
    }

    // Staff pending: zero financial effects. No cash movement even after approval.
    tx.set(db.collection('transactions').doc(input.transactionId), {
      type: 'customer_credit_application',
      status: 'pending_approval',
      approval: 'pending',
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
      amountsPaise: { amountPaise: plan.totalPaise },
      financePayload: creditApplicationFinancePayload(plan),
    })

    tx.set(db.collection('approvalRequests').doc(input.transactionId), {
      transactionId: input.transactionId,
      type: 'customer_credit_application',
      status: 'pending',
      submittedBy: actorUid,
      submittedAt: FieldValue.serverTimestamp(),
      businessDate: plan.businessDate,
      customerId: plan.customerId,
      customerName: plan.snapshot.displayName,
      amountPaise: plan.totalPaise,
      summary: `${plan.snapshot.displayName} · credit apply ${plan.totalPaise} paise`,
      decision: null,
      decidedBy: null,
      decidedAt: null,
      reason: null,
      lastAttempt: null,
    })

    tx.set(db.collection('auditLogs').doc(), {
      action: 'finance.customer_credit_application_submitted',
      actorUid,
      transactionId: input.transactionId,
      customerId: plan.customerId,
      totalPaise: plan.totalPaise,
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
      totalPaise: plan.totalPaise,
      businessDate: plan.businessDate,
      customerId: plan.customerId,
    }
  })

  return { ok: true, ...result }
})
