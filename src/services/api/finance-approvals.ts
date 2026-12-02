import { httpsCallable } from 'firebase/functions'
import { getFirebase } from '@/services/firebase/client'

export type PendingApprovalListItem = {
  transactionId: string
  type: string
  status: string
  submittedBy: string
  submittedAt: unknown
  businessDate: string
  customerId: string | null
  customerName: string
  consumerNumber: string | null
  amountPaise: number
  summary: string
  note: string | null
  reference: string | null
  lastAttempt: {
    code: string | null
    message: string | null
    by: string | null
    at: unknown
  } | null
}

export type PendingApprovalDetail = {
  approval: {
    transactionId: string
    type: string
    status: string
    submittedBy: string
    submittedAt: unknown
    businessDate: string
    customerId: string | null
    customerName: string
    amountPaise: number
    summary: string
    lastAttempt: {
      code: string | null
      message: string | null
      by: string | null
      at: unknown
    } | null
  }
  transaction: {
    transactionId: string
    type: string
    status: string
    approval: string | null
    businessDate: string
    customerKind: 'registered' | 'custom'
    customerId: string | null
    customerSnapshot: { displayName: string; consumerNumber: string | null }
    amountPaise: number
    paymentMethodName: string | null
    destinationName: string | null
    note: string | null
    reference: string | null
    creditCreatedPaise: number
    proposedAllocations: Array<{ obligationId: string; amountPaise: number }>
    proposedApplications: Array<{ obligationId: string; amountPaise: number }>
    createdBy: string | null
    decisionReason: string | null
  }
  revalidationNotice: boolean
}

export async function listPendingFinancialApprovals(input?: {
  cursor?: string | null
  limit?: number
}) {
  const callable = httpsCallable(getFirebase().functions, 'listPendingFinancialApprovals')
  const result = await callable(input ?? {})
  return result.data as {
    items: PendingApprovalListItem[]
    nextCursor: string | null
    hasMore: boolean
  }
}

export async function getPendingFinancialApproval(input: { transactionId: string }) {
  const callable = httpsCallable(getFirebase().functions, 'getPendingFinancialApproval')
  const result = await callable(input)
  return result.data as PendingApprovalDetail
}

export async function approveFinancialTransaction(input: {
  idempotencyKey: string
  transactionId: string
  note?: string | null
}) {
  const callable = httpsCallable(getFirebase().functions, 'approveFinancialTransaction')
  const result = await callable(input)
  return result.data as {
    ok: boolean
    transactionId: string
    reused: boolean
    status: string
    type?: string
    amountPaise: number
  }
}

export async function rejectFinancialTransaction(input: {
  idempotencyKey: string
  transactionId: string
  reason: string
}) {
  const callable = httpsCallable(getFirebase().functions, 'rejectFinancialTransaction')
  const result = await callable(input)
  return result.data as {
    ok: boolean
    transactionId: string
    reused: boolean
    status: string
    reason: string
  }
}
