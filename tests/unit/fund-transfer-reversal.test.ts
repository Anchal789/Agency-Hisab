import { describe, expect, it } from 'vitest'
import {
  fundTransferReversalAuditId,
  fundTransferReversalCreditLedgerId,
  fundTransferReversalDebitLedgerId,
  fundTransferReversalTransactionId,
  FINANCIAL_ENTRY_CLASSES,
} from '../../shared/models/finance'
import { reverseFundTransferSchema } from '../../shared/schemas/finance-hisab'
import { canCreateFundTransfer, canReverseFundTransfer, emptyPermissions } from '../../shared/rules/permissions'
import { isSameDayFundTransferReversalEligible, todayHisabBusinessDate } from '../../shared/rules/hisab-date'

describe('fund transfer reversal ids (U01)', () => {
  it('uses deterministic reversal ids', () => {
    expect(fundTransferReversalTransactionId('tx1')).toBe('tx1_reversal')
    expect(fundTransferReversalDebitLedgerId('tx1')).toBe('tx1_reversal_fund_transfer_reversal_debit')
    expect(fundTransferReversalCreditLedgerId('tx1')).toBe('tx1_reversal_fund_transfer_reversal_credit')
    expect(fundTransferReversalAuditId('tx1')).toBe('tx1_fund_transfer_reversed_audit')
  })
})

describe('reverseFundTransfer schema (U02/U03)', () => {
  const base = {
    idempotencyKey: '11111111-1111-1111-1111-111111111111',
    originalTransactionId: '22222222-2222-2222-2222-222222222222',
    reason: 'Wrong destination',
    confirmPhrase: 'REVERSE' as const,
  }

  it('rejects short or missing reason', () => {
    expect(reverseFundTransferSchema.safeParse({ ...base, reason: 'ab' }).success).toBe(false)
    expect(reverseFundTransferSchema.safeParse({ ...base, reason: '' }).success).toBe(false)
    expect(reverseFundTransferSchema.safeParse({ ...base, reason: 'abc' }).success).toBe(true)
  })

  it('rejects confirmPhrase other than REVERSE', () => {
    expect(reverseFundTransferSchema.safeParse({ ...base, confirmPhrase: 'DELETE' }).success).toBe(false)
    expect(reverseFundTransferSchema.safeParse({ ...base, confirmPhrase: 'reverse' }).success).toBe(false)
    expect(reverseFundTransferSchema.safeParse(base).success).toBe(true)
  })
})

describe('canReverseFundTransfer (U04)', () => {
  it('allows Admin only; staff with finance.transfer cannot reverse', () => {
    expect(canReverseFundTransfer('admin')).toBe(true)
    expect(canReverseFundTransfer('staff')).toBe(false)
    expect(canReverseFundTransfer(null)).toBe(false)
    const withTransfer = { ...emptyPermissions(), 'finance.transfer': true }
    expect(canCreateFundTransfer('staff', withTransfer)).toBe(true)
    expect(canReverseFundTransfer('staff')).toBe(false)
  })
})

describe('reversal entry classes (U05)', () => {
  it('includes both reverse classes', () => {
    expect(FINANCIAL_ENTRY_CLASSES).toContain('fund_transfer_reversal_debit')
    expect(FINANCIAL_ENTRY_CLASSES).toContain('fund_transfer_reversal_credit')
  })
})

describe('same-day eligibility helper (U06)', () => {
  it('accepts only when businessDate and createdAt are both today Asia/Kolkata', () => {
    const now = new Date('2026-11-25T12:00:00+05:30')
    const today = todayHisabBusinessDate(now)
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: today,
        createdAt: new Date('2026-11-25T08:00:00+05:30'),
        now,
      }).ok,
    ).toBe(true)
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: today,
        createdAt: new Date('2026-11-24T23:30:00+05:30'),
        now,
      }),
    ).toEqual({ ok: false, code: 'created_at_day' })
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: '2026-11-24',
        createdAt: new Date('2026-11-25T08:00:00+05:30'),
        now,
      }),
    ).toEqual({ ok: false, code: 'business_date' })
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: today,
        createdAt: null,
        now,
      }),
    ).toEqual({ ok: false, code: 'created_at_missing' })
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: today,
        createdAt: new Date('2026-11-24T23:59:59+05:30'),
        now,
      }),
    ).toEqual({ ok: false, code: 'created_at_day' })
    expect(
      isSameDayFundTransferReversalEligible({
        businessDate: today,
        createdAt: new Date('2026-11-26T08:00:00+05:30'),
        now,
      }),
    ).toEqual({ ok: false, code: 'created_at_day' })
  })
})
