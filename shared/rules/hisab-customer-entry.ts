import { expenseCashbookDetailPath } from './expenses'

/** Pure Main Hisab / Cashbook helpers for Stage 5A customer money. No Firebase access. */

export type HisabEntryLink = {
  entryClass: string
  transactionId: string | null
}

const TRANSFER_FORWARD = new Set(['fund_transfer_out', 'fund_transfer_in'])
const TRANSFER_REVERSAL = new Set(['fund_transfer_reversal_debit', 'fund_transfer_reversal_credit'])

/** Posted cash movement only. Credit applications are not cash. Pending rows have no ledger line. */
export function cashbookMoneyDirection(entryClass: string): 'received' | 'paid' | null {
  if (entryClass === 'customer_payment' || entryClass === 'sale_collection') return 'received'
  if (entryClass === 'customer_credit_refund') return 'paid'
  return null
}

export function isCustomerCreditApplicationCash(entryClass: string): boolean {
  return entryClass === 'customer_credit_application'
}

export function hisabLedgerDetailPath(entry: HisabEntryLink): string | null {
  if (!entry.transactionId) return null
  const expensePath = expenseCashbookDetailPath(entry)
  if (expensePath) return expensePath
  if (entry.entryClass === 'customer_payment' || entry.entryClass === 'customer_credit_refund') {
    return `/hisab/payments/${entry.transactionId}`
  }
  const isForward = TRANSFER_FORWARD.has(entry.entryClass)
  const isReversal = TRANSFER_REVERSAL.has(entry.entryClass)
  if (!isForward && !isReversal) return null
  const originalId =
    isReversal && entry.transactionId.endsWith('_reversal')
      ? entry.transactionId.slice(0, -'_reversal'.length)
      : entry.transactionId
  return `/hisab/transfers/${originalId}`
}

export type PaymentEntryPreview =
  | { ok: true; allocatedPaise: number; creditCreatedPaise: number }
  | { ok: false; code: 'allocation_exceeds_amount' | 'walk_in_overpayment' | 'invalid_amount' }

export function previewCustomerPaymentEntry(input: {
  customerKind: 'registered' | 'custom'
  amountPaise: number
  allocationPaise: readonly number[]
}): PaymentEntryPreview {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    return { ok: false, code: 'invalid_amount' }
  }
  const allocatedPaise = input.allocationPaise.reduce((sum, value) => sum + value, 0)
  if (!Number.isSafeInteger(allocatedPaise) || allocatedPaise < 0) {
    return { ok: false, code: 'invalid_amount' }
  }
  if (allocatedPaise > input.amountPaise) {
    return { ok: false, code: 'allocation_exceeds_amount' }
  }
  const creditCreatedPaise = input.amountPaise - allocatedPaise
  if (input.customerKind === 'custom' && creditCreatedPaise > 0) {
    return { ok: false, code: 'walk_in_overpayment' }
  }
  return { ok: true, allocatedPaise, creditCreatedPaise }
}

export type CreditApplyPreview =
  | { ok: true; totalPaise: number }
  | { ok: false; code: 'empty' | 'exceeds_credit' | 'invalid_amount' }

export function previewCreditApplicationEntry(input: {
  creditAvailablePaise: number
  applicationPaise: readonly number[]
}): CreditApplyPreview {
  const totalPaise = input.applicationPaise.reduce((sum, value) => sum + value, 0)
  if (!Number.isSafeInteger(totalPaise) || input.applicationPaise.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    return { ok: false, code: 'invalid_amount' }
  }
  if (totalPaise <= 0) return { ok: false, code: 'empty' }
  if (totalPaise > input.creditAvailablePaise) return { ok: false, code: 'exceeds_credit' }
  return { ok: true, totalPaise }
}
