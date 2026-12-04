import { describe, expect, it } from 'vitest'
import {
  FINANCIAL_APPROVAL_DECISION_TYPES,
  FINANCIAL_APPROVAL_TYPES,
  isFinancialApprovalType,
  isFinancialDecisionType,
  isPendingApprovalStatus,
} from '../../shared/rules/financial-approvals'
import {
  APPROVAL_QUEUE_TYPES,
  getPendingFinancialApprovalSchema,
  listPendingFinancialApprovalsSchema,
} from '../../shared/schemas/finance-approvals'
import {
  canAccessFinancialApprovals,
  canViewNavModule,
  emptyPermissions,
  isNavModuleImplemented,
} from '../../shared/rules/permissions'
import { en } from '../../src/i18n/en'
import { hi } from '../../src/i18n/hi'

describe('Stage 5A financial approvals helpers', () => {
  it('keeps expense off the read list and on the decision list', () => {
    expect(FINANCIAL_APPROVAL_TYPES).toEqual(['customer_payment', 'customer_credit_application'])
    expect(APPROVAL_QUEUE_TYPES).toEqual(['customer_payment', 'customer_credit_application'])
    expect(FINANCIAL_APPROVAL_DECISION_TYPES).toEqual([
      'customer_payment',
      'customer_credit_application',
      'expense',
    ])
    expect(isFinancialApprovalType('customer_payment')).toBe(true)
    expect(isFinancialApprovalType('customer_credit_application')).toBe(true)
    expect(isFinancialApprovalType('expense')).toBe(false)
    expect(isFinancialDecisionType('expense')).toBe(true)
    expect(isFinancialDecisionType('customer_payment')).toBe(true)
    expect(isFinancialDecisionType('fund_transfer')).toBe(false)
    expect(isFinancialApprovalType('fund_transfer')).toBe(false)
    expect(isFinancialApprovalType('customer_credit_refund')).toBe(false)
    expect(isFinancialApprovalType('godown_sale')).toBe(false)
  })

  it('recognizes pending approval status only', () => {
    expect(isPendingApprovalStatus('pending')).toBe(true)
    expect(isPendingApprovalStatus('approved')).toBe(false)
    expect(isPendingApprovalStatus('rejected')).toBe(false)
  })

  it('parses list and detail request schemas with bounded limit', () => {
    expect(listPendingFinancialApprovalsSchema.parse({}).limit).toBe(25)
    expect(listPendingFinancialApprovalsSchema.parse({ limit: 10, cursor: null }).limit).toBe(10)
    expect(() => listPendingFinancialApprovalsSchema.parse({ limit: 100 })).toThrow()
    expect(getPendingFinancialApprovalSchema.parse({ transactionId: 'tx_abc12345' }).transactionId).toBe(
      'tx_abc12345',
    )
    expect(() => getPendingFinancialApprovalSchema.parse({ transactionId: 'bad' })).toThrow()
  })

  it('allows Admin Approvals access and blocks Staff', () => {
    expect(canAccessFinancialApprovals('admin')).toBe(true)
    expect(canAccessFinancialApprovals('staff')).toBe(false)
    expect(canAccessFinancialApprovals(null)).toBe(false)
    expect(canViewNavModule('admin', emptyPermissions(), 'approvals')).toBe(true)
    expect(canViewNavModule('staff', emptyPermissions(), 'approvals')).toBe(false)
    expect(isNavModuleImplemented('approvals')).toBe(true)
  })

  it('includes English and Hindi approvals strings', () => {
    expect(en.approvals.title).toBeTruthy()
    expect(en.approvals.typeLabel.customer_payment).toBeTruthy()
    expect(en.approvals.typeLabel.customer_credit_application).toBeTruthy()
    expect(hi.approvals.title).toBeTruthy()
    expect(hi.approvals.typeLabel.customer_payment).toBeTruthy()
    expect(hi.approvals.typeLabel.customer_credit_application).toBeTruthy()
    expect(en.nav.approvals).toBeTruthy()
    expect(hi.nav.approvals).toBeTruthy()
  })
})
