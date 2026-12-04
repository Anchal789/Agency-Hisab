/** Stage 5A pending-list and detail types. Expense reads stay out until a later step. */

export const FINANCIAL_APPROVAL_READ_TYPES = ['customer_payment', 'customer_credit_application'] as const
export type FinancialApprovalReadType = (typeof FINANCIAL_APPROVAL_READ_TYPES)[number]

/** Types approve and reject may decide. This list is not used by list or detail. */
export const FINANCIAL_APPROVAL_DECISION_TYPES = [
  'customer_payment',
  'customer_credit_application',
  'expense',
] as const
export type FinancialApprovalDecisionType = (typeof FINANCIAL_APPROVAL_DECISION_TYPES)[number]

/** Read allow-list. The original name stays bound to list and detail, not to expense decisions. */
export const FINANCIAL_APPROVAL_TYPES = FINANCIAL_APPROVAL_READ_TYPES
export type FinancialApprovalType = FinancialApprovalReadType

export function isFinancialApprovalType(value: string): value is FinancialApprovalType {
  return (FINANCIAL_APPROVAL_READ_TYPES as readonly string[]).includes(value)
}

export function isFinancialDecisionType(value: string): value is FinancialApprovalDecisionType {
  return (FINANCIAL_APPROVAL_DECISION_TYPES as readonly string[]).includes(value)
}

export function isPendingApprovalStatus(value: string): boolean {
  return value === 'pending'
}
