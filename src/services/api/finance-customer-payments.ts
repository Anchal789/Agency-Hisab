import { httpsCallable } from 'firebase/functions'
import { getFirebase } from '@/services/firebase/client'

export type ReceiveCustomerPaymentResult = {
  ok: boolean
  transactionId: string
  reused: boolean
  status: 'posted' | 'pending_approval'
  amountPaise: number
  creditCreatedPaise: number
  businessDate: string
  destinationAccountId: string
}

export type ApplyCustomerCreditResult = {
  ok: boolean
  transactionId: string
  reused: boolean
  status: 'posted' | 'pending_approval'
  totalPaise: number
  businessDate: string
  customerId: string
}

export async function receiveCustomerPayment(input: {
  idempotencyKey: string
  transactionId: string
  customerKind: 'registered' | 'custom'
  customerId?: string | null
  customCustomerName?: string | null
  amountPaise: number
  paymentMethodId: string
  destinationAccountId: string
  businessDate: string
  note?: string | null
  reference?: string | null
  proposedAllocations: Array<{ obligationId: string; amountPaise: number }>
}) {
  const callable = httpsCallable(getFirebase().functions, 'receiveCustomerPayment')
  const result = await callable(input)
  return result.data as ReceiveCustomerPaymentResult
}

export async function applyCustomerCredit(input: {
  idempotencyKey: string
  transactionId: string
  customerId: string
  businessDate: string
  proposedApplications: Array<{ obligationId: string; amountPaise: number }>
}) {
  const callable = httpsCallable(getFirebase().functions, 'applyCustomerCredit')
  const result = await callable(input)
  return result.data as ApplyCustomerCreditResult
}
