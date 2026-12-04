import { httpsCallable } from 'firebase/functions'
import { getFirebase } from '@/services/firebase/client'

export type ExpenseLastAttempt = {
  code: string | null
  message: string | null
  by: string | null
  at: unknown
} | null

export type ExpenseReadItem = {
  transactionId: string
  businessDate: string | null
  amountPaise: number
  status: string | null
  categorySnapshot: { categoryId: string; name: string } | null
  destination: { accountId: string | null; name: string | null; ownership: string | null }
  paymentMethod: { id: string | null; name: string | null }
  note: string | null
  createdAt: unknown
  createdBy: string | null
  decidedBy: string | null
  decidedAt: unknown
  decisionReason: string | null
  receiptPresent: boolean
  lastAttempt: ExpenseLastAttempt
  approval?: string | null
  timezone?: string | null
  ledgerEntryId?: string | null
}

export async function listExpenses(input?: {
  businessDateFrom?: string | null
  businessDateTo?: string | null
  categoryId?: string | null
  accountId?: string | null
  status?: 'posted' | 'pending_approval' | 'rejected' | null
  cursor?: string | null
  limit?: number
}) {
  const callable = httpsCallable(getFirebase().functions, 'listExpenses')
  const result = await callable(input ?? {})
  return result.data as {
    items: ExpenseReadItem[]
    nextCursor: string | null
    hasMore: boolean
  }
}

export async function getExpense(input: { transactionId: string }) {
  const callable = httpsCallable(getFirebase().functions, 'getExpense')
  const result = await callable(input)
  return result.data as ExpenseReadItem
}

export async function getExpenseReceiptUrl(input: { transactionId: string }) {
  const callable = httpsCallable(getFirebase().functions, 'getExpenseReceiptUrl')
  const result = await callable({ transactionId: input.transactionId })
  return result.data as { url: string; expiresAt: string; method: 'GET' }
}
