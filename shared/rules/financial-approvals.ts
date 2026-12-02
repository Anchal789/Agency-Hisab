/** Pure Stage 5A financial Approvals helpers. No Firebase access. */

export const FINANCIAL_APPROVAL_TYPES = ['customer_payment', 'customer_credit_application'] as const
export type FinancialApprovalType = (typeof FINANCIAL_APPROVAL_TYPES)[number]

export function isFinancialApprovalType(value: string): value is FinancialApprovalType {
  return (FINANCIAL_APPROVAL_TYPES as readonly string[]).includes(value)
}

export function isPendingApprovalStatus(value: string): boolean {
  return value === 'pending'
}
