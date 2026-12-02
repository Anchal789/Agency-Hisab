import { describe, expect, it } from 'vitest'
import {
  duesAgingDays,
  isDuesHistoryType,
  isOutstandingMoneyDue,
  obligationLabel,
} from '../../shared/rules/customer-dues'
import { canViewCustomerDues, canViewWalkInPayment, emptyPermissions } from '../../shared/rules/permissions'

const publication = { publishedSessionId: 'sess', publishedGenerationId: 'gen' }

describe('customer dues helpers', () => {
  it('includes only open/partial money obligations with consistent outstanding', () => {
    expect(
      isOutstandingMoneyDue(
        {
          obligationId: 'm1',
          kind: 'money',
          status: 'open',
          originalAmountPaise: 1000,
          settledAmountPaise: 0,
          outstandingAmountPaise: 1000,
          businessDate: '2026-12-01',
          recordScope: 'operational',
          openingSessionId: null,
          openingGenerationId: null,
          originTransactionId: 'sale1',
          customerId: 'c1',
          customerName: 'A',
        },
        publication,
      ),
    ).toBe(true)

    expect(
      isOutstandingMoneyDue(
        {
          obligationId: 'm2',
          kind: 'money',
          status: 'settled',
          originalAmountPaise: 1000,
          settledAmountPaise: 1000,
          outstandingAmountPaise: 0,
          businessDate: '2026-12-01',
          recordScope: 'operational',
          openingSessionId: null,
          openingGenerationId: null,
          originTransactionId: null,
          customerId: 'c1',
          customerName: 'A',
        },
        publication,
      ),
    ).toBe(false)

    expect(
      isOutstandingMoneyDue(
        {
          obligationId: 'e1',
          kind: 'empty_cylinder',
          status: 'open',
          originalAmountPaise: 1,
          settledAmountPaise: 0,
          outstandingAmountPaise: 1,
          businessDate: '2026-12-01',
          recordScope: 'operational',
          openingSessionId: null,
          openingGenerationId: null,
          originTransactionId: null,
          customerId: 'c1',
          customerName: 'A',
        },
        publication,
      ),
    ).toBe(false)

    expect(
      isOutstandingMoneyDue(
        {
          obligationId: 'cr1',
          kind: 'customer_credit',
          status: 'open',
          originalAmountPaise: 500,
          settledAmountPaise: 0,
          outstandingAmountPaise: 500,
          businessDate: '2026-12-01',
          recordScope: 'operational',
          openingSessionId: null,
          openingGenerationId: null,
          originTransactionId: null,
          customerId: 'c1',
          customerName: 'A',
        },
        publication,
      ),
    ).toBe(false)
  })

  it('includes published opening receivables and excludes unpublished ones', () => {
    const opening = {
      obligationId: 'o1',
      kind: 'money',
      status: 'open' as const,
      originalAmountPaise: 2000,
      settledAmountPaise: 0,
      outstandingAmountPaise: 2000,
      businessDate: '2026-11-01',
      recordScope: 'opening',
      openingSessionId: 'sess',
      openingGenerationId: 'gen',
      originTransactionId: null,
      customerId: 'c1',
      customerName: 'A',
    }
    expect(isOutstandingMoneyDue(opening, publication)).toBe(true)
    expect(
      isOutstandingMoneyDue(
        { ...opening, openingSessionId: 'other' },
        publication,
      ),
    ).toBe(false)
  })

  it('computes aging days and obligation labels', () => {
    expect(duesAgingDays('2026-12-01', '2026-12-01')).toBe(0)
    expect(duesAgingDays('2026-11-30', '2026-12-01')).toBe(1)
    expect(duesAgingDays('bad', '2026-12-01')).toBeNull()
    expect(
      obligationLabel({
        obligationId: 'm1',
        kind: 'money',
        status: 'open',
        originalAmountPaise: 1,
        settledAmountPaise: 0,
        outstandingAmountPaise: 1,
        businessDate: '2026-12-01',
        recordScope: 'opening',
        openingSessionId: 'sess',
        openingGenerationId: 'gen',
        originTransactionId: null,
        customerId: 'c1',
        customerName: 'A',
      }),
    ).toBe('Opening receivable')
  })

  it('recognizes dues history types only', () => {
    expect(isDuesHistoryType('customer_payment')).toBe(true)
    expect(isDuesHistoryType('customer_credit_application')).toBe(true)
    expect(isDuesHistoryType('customer_credit_refund')).toBe(true)
    expect(isDuesHistoryType('fund_transfer')).toBe(false)
  })

  it('requires payments.create and customers.view for staff dues', () => {
    expect(canViewCustomerDues('admin', emptyPermissions())).toBe(true)
    expect(
      canViewCustomerDues('staff', { ...emptyPermissions(), 'payments.create': true, 'customers.view': true }),
    ).toBe(true)
    expect(
      canViewCustomerDues('staff', { ...emptyPermissions(), 'payments.create': true, 'customers.view': false }),
    ).toBe(false)
    expect(
      canViewCustomerDues('staff', { ...emptyPermissions(), 'payments.create': false, 'customers.view': true }),
    ).toBe(false)
    expect(canViewWalkInPayment('staff', { ...emptyPermissions(), 'payments.create': true })).toBe(true)
    expect(canViewWalkInPayment('staff', { ...emptyPermissions(), 'payments.create': false })).toBe(false)
  })
})
