import {
  FieldValue,
  getFirestore,
  type DocumentData,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import type { CallableContext } from 'firebase-functions/v1/https'
import { isFinancialDecisionType, type FinancialApprovalDecisionType } from '../../../shared/rules/financial-approvals'
import { todayHisabBusinessDate } from '../../../shared/rules/hisab-date'
import { approveFinancialTransactionSchema } from '../../../shared/schemas/finance-customer-payments'
import { isAdminRole } from '../../../shared/rules/permissions'
import { requirePermission } from '../auth/permission-guards'
import {
  approvalRequestHash,
  commitCustomerCreditApplicationFinancialsInTx,
  commitCustomerPaymentFinancialsInTx,
  creditApplicationFinancePayload,
  fail,
  financePayloadFromValidated,
  firstZodMessage,
  validateCustomerCreditApplicationInTx,
  validateCustomerPaymentInTx,
} from './customer-payment-core'
import { approvePendingExpenseInTx } from './approve-expense'

/**
 * Stage 5A Admin approval for pending customer_payment and customer_credit_application.
 * Stage 5B adds the expense branch. Payment and credit branches are unchanged.
 * Callback returns a structured outcome so validation_failed can commit lastAttempt.
 */

type ApproveResult = {
  transactionId: string
  reused: boolean
  status: 'posted'
  type: 'customer_payment' | 'customer_credit_application' | 'expense'
  amountPaise: number
  creditCreatedPaise: number
  businessDate: string
  destinationAccountId: string
}

type CallbackOutcome =
  | { outcome: 'posted'; result: ApproveResult; storeIdempotency?: 'posted' }
  | { outcome: 'validation_failed'; code: string; message: string }
  | { outcome: 'terminal'; code: string; message: string }
  | { outcome: 'conflict'; code: string; message: string }

function writeApprovalIdempotency(
  tx: Transaction,
  db: Firestore,
  input: {
    key: string
    actorUid: string
    requestHash: string
    transactionId: string
    state: 'validation_failed' | 'posted' | 'terminal'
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

function postedResultFromRow(
  transactionId: string,
  type: 'customer_payment' | 'customer_credit_application' | 'expense',
  row: DocumentData,
): ApproveResult {
  const payload = (row.financePayload ?? {}) as DocumentData
  if (type === 'expense') {
    return {
      transactionId,
      reused: true,
      status: 'posted',
      type,
      amountPaise: Number(row.amountsPaise?.amountPaise ?? 0),
      creditCreatedPaise: 0,
      businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
      destinationAccountId: typeof payload.accountId === 'string' ? payload.accountId : '',
    }
  }
  if (type === 'customer_credit_application') {
    return {
      transactionId,
      reused: true,
      status: 'posted',
      type,
      amountPaise: Number(row.amountsPaise?.amountPaise ?? payload.totalPaise ?? 0),
      creditCreatedPaise: 0,
      businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
      destinationAccountId: '',
    }
  }
  return {
    transactionId,
    reused: true,
    status: 'posted',
    type,
    amountPaise: Number(row.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0),
    creditCreatedPaise: Number(payload.creditCreatedPaise ?? 0),
    businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
    destinationAccountId: typeof payload.destinationAccountId === 'string' ? payload.destinationAccountId : '',
  }
}

function isSupportedApprovalType(value: unknown): value is FinancialApprovalDecisionType {
  return typeof value === 'string' && isFinancialDecisionType(value)
}

export async function authorizeApproveFinancialTransaction(context: CallableContext): Promise<string> {
  const actorUid = await requirePermission(context, 'payments.create')
  if (!context.auth || !isAdminRole(context.auth.token.role)) {
    fail('permission-denied', 'admin_required', 'Only an administrator can approve a financial transaction.')
  }
  return actorUid
}

export async function runApproveFinancialTransaction(command: {
  actorUid: string
  data: { idempotencyKey: string; transactionId: string; note?: string | null }
  db?: Firestore
  today?: string
}): Promise<{ ok: true } & ApproveResult> {
  const actorUid = command.actorUid
  const input = command.data
  const note = input.note ?? null
  const hash = approvalRequestHash({
    actorUid,
    transactionId: input.transactionId,
    note,
  })

  const db = command.db ?? getFirestore()
  const today = command.today ?? todayHisabBusinessDate()

  let outcome: CallbackOutcome
  try {
    outcome = await db.runTransaction(async (tx): Promise<CallbackOutcome> => {
      const idemRef = db.collection('idempotencyRecords').doc(input.idempotencyKey)
      const idemSnap = await tx.get(idemRef)
      const idemData = idemSnap.exists ? idemSnap.data() ?? {} : null
      if (idemData) {
        const owner = typeof idemData.actorUid === 'string' ? idemData.actorUid : ''
        if (owner !== actorUid) {
          fail('permission-denied', 'permission_denied', 'You do not have permission to do that.')
        }
        if (idemData.requestHash !== hash) {
          return {
            outcome: 'conflict',
            code: 'idempotency_conflict',
            message: 'This request conflicts with a previous submission that used the same idempotency key.',
          }
        }
        if (idemData.state === 'posted' && typeof idemData.transactionId === 'string') {
          const postedSnap = await tx.get(db.collection('transactions').doc(idemData.transactionId))
          const postedData = postedSnap.data() ?? {}
          if (
            postedSnap.exists &&
            postedData.status === 'posted' &&
            isSupportedApprovalType(postedData.type)
          ) {
            return {
              outcome: 'posted',
              result: postedResultFromRow(idemData.transactionId, postedData.type, postedData),
            }
          }
        }
        if (idemData.state === 'terminal') {
          return {
            outcome: 'terminal',
            code: 'transaction_terminal',
            message: 'This financial transaction can no longer be approved.',
          }
        }
        // validation_failed with same hash: fall through and revalidate.
      }

      const txRef = db.collection('transactions').doc(input.transactionId)
      const approvalRef = db.collection('approvalRequests').doc(input.transactionId)
      const [txSnap, approvalSnap] = await Promise.all([tx.get(txRef), tx.get(approvalRef)])
      const row = txSnap.data() ?? {}
      const approval = approvalSnap.data() ?? {}

      if (!txSnap.exists) {
        return { outcome: 'terminal', code: 'transaction_not_found', message: 'Transaction not found.' }
      }
      if (!isSupportedApprovalType(row.type)) {
        return {
          outcome: 'terminal',
          code: 'unsupported_type',
          message: 'Only customer payments and credit applications can be approved.',
        }
      }
      const type = row.type

      if (row.status === 'posted') {
        const result = postedResultFromRow(input.transactionId, type, row)
        if (!idemData || idemData.state === 'validation_failed') {
          writeApprovalIdempotency(tx, db, {
            key: input.idempotencyKey,
            actorUid,
            requestHash: hash,
            transactionId: input.transactionId,
            state: 'posted',
          })
        }
        return { outcome: 'posted', result }
      }

      if (row.status === 'rejected' || row.status !== 'pending_approval') {
        if (!idemData || idemData.state === 'validation_failed') {
          writeApprovalIdempotency(tx, db, {
            key: input.idempotencyKey,
            actorUid,
            requestHash: hash,
            transactionId: input.transactionId,
            state: 'terminal',
          })
        }
        return {
          outcome: 'terminal',
          code: 'transaction_terminal',
          message: 'This financial transaction can no longer be approved.',
        }
      }

      if (!approvalSnap.exists || approval.status !== 'pending') {
        if (type === 'expense' && !approvalSnap.exists) {
          return {
            outcome: 'terminal',
            code: 'approval_request_missing',
            message: 'Approval request was not found.',
          }
        }
        return {
          outcome: 'terminal',
          code: 'transaction_terminal',
          message: 'This financial transaction can no longer be approved.',
        }
      }

      if (type === 'expense') {
        return approvePendingExpenseInTx(tx, db, {
          actorUid,
          idempotencyKey: input.idempotencyKey,
          transactionId: input.transactionId,
          note,
          hash,
          today,
          row,
          approval,
          txRef,
          approvalRef,
        })
      }

      const payload = (row.financePayload ?? {}) as DocumentData

      if (type === 'customer_payment') {
        const proposedAllocations = Array.isArray(payload.proposedAllocations)
          ? payload.proposedAllocations
              .map((line: DocumentData) => ({
                obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
                amountPaise: Number(line?.amountPaise),
              }))
              .filter((line: { obligationId: string; amountPaise: number }) => line.obligationId)
          : []

        const validated = await validateCustomerPaymentInTx(tx, db, {
          customerKind: row.customerKind === 'custom' ? 'custom' : 'registered',
          customerId: typeof row.customerId === 'string' ? row.customerId : null,
          customCustomerName:
            row.customerKind === 'custom' && typeof row.customerSnapshot?.displayName === 'string'
              ? row.customerSnapshot.displayName
              : null,
          amountPaise: Number(row.amountsPaise?.amountPaise ?? payload.amountPaise ?? 0),
          paymentMethodId: typeof payload.paymentMethodId === 'string' ? payload.paymentMethodId : '',
          destinationAccountId:
            typeof payload.destinationAccountId === 'string' ? payload.destinationAccountId : '',
          businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
          note: typeof payload.note === 'string' ? payload.note : null,
          reference: typeof payload.reference === 'string' ? payload.reference : null,
          proposedAllocations,
          today,
          enforceReconciliation: true,
          refreshRegisteredSnapshot: true,
        })

        if (!validated.ok) {
          tx.update(approvalRef, {
            lastAttempt: {
              at: FieldValue.serverTimestamp(),
              by: actorUid,
              code: validated.code,
              message: validated.message,
            },
          })
          writeApprovalIdempotency(tx, db, {
            key: input.idempotencyKey,
            actorUid,
            requestHash: hash,
            transactionId: input.transactionId,
            state: 'validation_failed',
          })
          return {
            outcome: 'validation_failed',
            code: validated.code,
            message: validated.message,
          }
        }

        const plan = validated.value
        const financial = await commitCustomerPaymentFinancialsInTx(tx, db, {
          actorUid,
          transactionId: input.transactionId,
          idempotencyKey: input.idempotencyKey,
          validated: plan,
        })
        if (!financial.ok) {
          tx.update(approvalRef, {
            lastAttempt: {
              at: FieldValue.serverTimestamp(),
              by: actorUid,
              code: financial.code,
              message: financial.message,
            },
          })
          writeApprovalIdempotency(tx, db, {
            key: input.idempotencyKey,
            actorUid,
            requestHash: hash,
            transactionId: input.transactionId,
            state: 'validation_failed',
          })
          return {
            outcome: 'validation_failed',
            code: financial.code,
            message: financial.message,
          }
        }

        tx.update(txRef, {
          status: 'posted',
          approval: 'approved',
          customerSnapshot: plan.snapshot,
          decidedBy: actorUid,
          decidedAt: FieldValue.serverTimestamp(),
          decisionReason: note,
          updatedAt: FieldValue.serverTimestamp(),
          financePayload: financePayloadFromValidated(plan, financial.ledgerEntryId),
        })
        tx.update(approvalRef, {
          status: 'approved',
          decision: 'approved',
          decidedBy: actorUid,
          decidedAt: FieldValue.serverTimestamp(),
          reason: note,
          lastAttempt: null,
        })
        tx.set(db.collection('auditLogs').doc(), {
          action: 'finance.financial_transaction_approved',
          actorUid,
          transactionId: input.transactionId,
          type: 'customer_payment',
          amountPaise: plan.amountPaise,
          creditCreatedPaise: plan.plan.creditCreatedPaise,
          businessDate: plan.businessDate,
          createdAt: FieldValue.serverTimestamp(),
        })
        writeApprovalIdempotency(tx, db, {
          key: input.idempotencyKey,
          actorUid,
          requestHash: hash,
          transactionId: input.transactionId,
          state: 'posted',
        })

        return {
          outcome: 'posted',
          result: {
            transactionId: input.transactionId,
            reused: false,
            status: 'posted',
            type: 'customer_payment',
            amountPaise: plan.amountPaise,
            creditCreatedPaise: plan.plan.creditCreatedPaise,
            businessDate: plan.businessDate,
            destinationAccountId: plan.destinationAccountId,
          },
        }
      }

      // customer_credit_application
      const proposedApplications = Array.isArray(payload.proposedApplications)
        ? payload.proposedApplications
            .map((line: DocumentData) => ({
              obligationId: typeof line?.obligationId === 'string' ? line.obligationId : '',
              amountPaise: Number(line?.amountPaise),
            }))
            .filter((line: { obligationId: string; amountPaise: number }) => line.obligationId)
        : []

      const customerId = typeof row.customerId === 'string' ? row.customerId : ''
      const validated = await validateCustomerCreditApplicationInTx(tx, db, {
        customerId,
        businessDate: typeof row.businessDate === 'string' ? row.businessDate : '',
        proposedApplications,
        today,
      })

      if (!validated.ok) {
        tx.update(approvalRef, {
          lastAttempt: {
            at: FieldValue.serverTimestamp(),
            by: actorUid,
            code: validated.code,
            message: validated.message,
          },
        })
        writeApprovalIdempotency(tx, db, {
          key: input.idempotencyKey,
          actorUid,
          requestHash: hash,
          transactionId: input.transactionId,
          state: 'validation_failed',
        })
        return {
          outcome: 'validation_failed',
          code: validated.code,
          message: validated.message,
        }
      }

      const plan = validated.value
      const financial = await commitCustomerCreditApplicationFinancialsInTx(tx, db, {
        actorUid,
        transactionId: input.transactionId,
        validated: plan,
      })
      if (!financial.ok) {
        tx.update(approvalRef, {
          lastAttempt: {
            at: FieldValue.serverTimestamp(),
            by: actorUid,
            code: financial.code,
            message: financial.message,
          },
        })
        writeApprovalIdempotency(tx, db, {
          key: input.idempotencyKey,
          actorUid,
          requestHash: hash,
          transactionId: input.transactionId,
          state: 'validation_failed',
        })
        return {
          outcome: 'validation_failed',
          code: financial.code,
          message: financial.message,
        }
      }

      tx.update(txRef, {
        status: 'posted',
        approval: 'approved',
        customerSnapshot: plan.snapshot,
        decidedBy: actorUid,
        decidedAt: FieldValue.serverTimestamp(),
        decisionReason: note,
        updatedAt: FieldValue.serverTimestamp(),
        amountsPaise: { amountPaise: plan.totalPaise },
        financePayload: creditApplicationFinancePayload(plan),
      })
      tx.update(approvalRef, {
        status: 'approved',
        decision: 'approved',
        decidedBy: actorUid,
        decidedAt: FieldValue.serverTimestamp(),
        reason: note,
        lastAttempt: null,
      })
      tx.set(db.collection('auditLogs').doc(), {
        action: 'finance.financial_transaction_approved',
        actorUid,
        transactionId: input.transactionId,
        type: 'customer_credit_application',
        totalPaise: plan.totalPaise,
        businessDate: plan.businessDate,
        createdAt: FieldValue.serverTimestamp(),
      })
      writeApprovalIdempotency(tx, db, {
        key: input.idempotencyKey,
        actorUid,
        requestHash: hash,
        transactionId: input.transactionId,
        state: 'posted',
      })

      return {
        outcome: 'posted',
        result: {
          transactionId: input.transactionId,
          reused: false,
          status: 'posted',
          type: 'customer_credit_application',
          amountPaise: plan.totalPaise,
          creditCreatedPaise: 0,
          businessDate: plan.businessDate,
          destinationAccountId: '',
        },
      }
    })
  } catch (error) {
    // Do not claim lastAttempt or idempotency was saved when the transaction aborted.
    throw error
  }

  if (outcome.outcome === 'posted') {
    return { ok: true, ...outcome.result }
  }
  if (outcome.outcome === 'validation_failed') {
    throw new functions.https.HttpsError('failed-precondition', outcome.message, { code: outcome.code })
  }
  if (outcome.outcome === 'conflict') {
    throw new functions.https.HttpsError('already-exists', outcome.message, { code: outcome.code })
  }
  throw new functions.https.HttpsError('failed-precondition', outcome.message, { code: outcome.code })
}

export const approveFinancialTransaction = functions.region('asia-south1').https.onCall(async (data, context) => {
  const actorUid = await authorizeApproveFinancialTransaction(context)
  const parsed = approveFinancialTransactionSchema.safeParse(data)
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  return runApproveFinancialTransaction({ actorUid, data: parsed.data })
})
