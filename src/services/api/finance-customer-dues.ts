import { httpsCallable } from 'firebase/functions'
import { getFirebase } from '@/services/firebase/client'

export type CustomerDuesListItem = {
  customerId: string
  displayName: string
  consumerNumber: string | null
  totalOutstandingPaise: number
  obligationCount: number
  oldestBusinessDate: string | null
  agingDays: number | null
  creditOutstandingPaise: number
}

export type CustomerDueObligation = {
  obligationId: string
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  businessDate: string
  status: string
  recordScope: string
  label: string
  agingDays: number | null
  originTransactionId: string | null
}

export type CustomerCreditSummary = {
  creditObligationId: string
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  status: string
  businessDate: string | null
}

export type CustomerPaymentHistoryItem = {
  transactionId: string
  type: string
  status: string
  approval: string | null
  businessDate: string
  amountPaise: number
  paymentMethodName: string | null
  destinationName: string | null
  note: string | null
  reference: string | null
  creditCreatedPaise: number
  reason: string | null
  receiptEligible: boolean
}

export type CustomerPaymentDetail = {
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
  reason: string | null
  creditObligationId: string | null
  allocations: Array<{
    obligationId: string
    amountPaise: number
    businessDate: string | null
    label: string
  }>
  applications: Array<{
    targetObligationId: string
    amountPaise: number
    businessDate: string | null
  }>
  proposedAllocations: Array<{ obligationId: string; amountPaise: number }>
  proposedApplications: Array<{ obligationId: string; amountPaise: number }>
  receiptEligible: boolean
  agency: { name: string }
}

export async function listCustomerDues(input?: {
  search?: string | null
  cursor?: string | null
  limit?: number
}) {
  const callable = httpsCallable(getFirebase().functions, 'listCustomerDues')
  const result = await callable(input ?? {})
  return result.data as {
    published: boolean
    today: string
    items: CustomerDuesListItem[]
    nextCursor: string | null
    hasMore: boolean
  }
}

export async function getCustomerDueDetail(input: { customerId: string }) {
  const callable = httpsCallable(getFirebase().functions, 'getCustomerDueDetail')
  const result = await callable(input)
  return result.data as {
    published: boolean
    today: string
    customer: { customerId: string; displayName: string; consumerNumber: string | null }
    totalOutstandingPaise: number
    obligations: CustomerDueObligation[]
    credit: CustomerCreditSummary | null
    recentHistory: CustomerPaymentHistoryItem[]
  }
}

export async function listCustomerPaymentHistory(input: {
  customerId: string
  cursor?: string | null
  limit?: number
}) {
  const callable = httpsCallable(getFirebase().functions, 'listCustomerPaymentHistory')
  const result = await callable(input)
  return result.data as {
    customerId: string
    items: CustomerPaymentHistoryItem[]
    nextCursor: string | null
    hasMore: boolean
  }
}

export async function getCustomerPayment(input: { transactionId: string }) {
  const callable = httpsCallable(getFirebase().functions, 'getCustomerPayment')
  const result = await callable(input)
  return result.data as CustomerPaymentDetail
}
