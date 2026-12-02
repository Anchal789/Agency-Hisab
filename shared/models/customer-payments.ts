/** Stage 5A shared ids and document shapes. Pure data. No Firebase access. */

export const CUSTOMER_PAYMENT_TRANSACTION_TYPES = [
  'customer_payment',
  'customer_credit_application',
  'customer_credit_refund',
] as const
export type CustomerPaymentTransactionType = (typeof CUSTOMER_PAYMENT_TRANSACTION_TYPES)[number]

export const CUSTOMER_PAYMENT_STATUSES = ['posted', 'pending_approval', 'rejected'] as const
export type CustomerPaymentStatus = (typeof CUSTOMER_PAYMENT_STATUSES)[number]

export const CUSTOMER_PAYMENT_APPROVALS = ['not_required', 'pending', 'approved', 'rejected'] as const
export type CustomerPaymentApproval = (typeof CUSTOMER_PAYMENT_APPROVALS)[number]

export const CUSTOMER_PAYMENT_KINDS = ['registered', 'custom'] as const
export type CustomerPaymentKind = (typeof CUSTOMER_PAYMENT_KINDS)[number]

/** Obligation kinds that must never be payment or credit-application targets. */
export const NON_MONEY_ALLOCATION_KINDS = [
  'empty_cylinder',
  'customer_credit',
  'purchase_payable',
  'salary_payable',
] as const

export const ALLOCATION_TARGET_KIND = 'money' as const

export const APPROVAL_IDEMPOTENCY_STATES = ['validation_failed', 'posted', 'terminal'] as const
export type ApprovalIdempotencyState = (typeof APPROVAL_IDEMPOTENCY_STATES)[number]

export const CUSTOMER_PAYMENT_TIMEZONE = 'Asia/Kolkata' as const

export type CustomerPaymentSnapshot = {
  displayName: string
  consumerNumber: string | null
}

export type ProposedAllocationLine = {
  obligationId: string
  amountPaise: number
}

export function isCustomerPaymentTransactionType(value: string): value is CustomerPaymentTransactionType {
  return (CUSTOMER_PAYMENT_TRANSACTION_TYPES as readonly string[]).includes(value)
}

export function isCustomerPaymentStatus(value: string): value is CustomerPaymentStatus {
  return (CUSTOMER_PAYMENT_STATUSES as readonly string[]).includes(value)
}

export function customerCreditObligationId(customerId: string): string {
  return `credit_${customerId}`
}

export function paymentAllocationId(paymentTransactionId: string, obligationId: string): string {
  return `${paymentTransactionId}_${obligationId}`
}

export function creditApplicationId(applicationTransactionId: string, targetObligationId: string): string {
  return `${applicationTransactionId}_${targetObligationId}`
}

export function customerPaymentLedgerId(transactionId: string): string {
  return `${transactionId}_customer_payment`
}

export function customerCreditRefundLedgerId(transactionId: string): string {
  return `${transactionId}_customer_credit_refund`
}

/** Approval request document id equals the business transaction id. */
export function approvalRequestId(transactionId: string): string {
  return transactionId
}
