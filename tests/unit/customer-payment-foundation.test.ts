import { describe, expect, it } from 'vitest'
import {
  approvalRequestId,
  creditApplicationId,
  customerCreditObligationId,
  customerCreditRefundLedgerId,
  customerPaymentLedgerId,
  isCustomerPaymentStatus,
  isCustomerPaymentTransactionType,
  paymentAllocationId,
} from '../../shared/models/customer-payments'
import {
  applyCustomerCreditSchema,
  positivePaiseSchema,
  receiveCustomerPaymentSchema,
  refundCustomerCreditSchema,
} from '../../shared/schemas/finance-customer-payments'
import {
  customCustomerSnapshot,
  duplicateObligationId,
  nextCreditAfterConsume,
  nextCreditAfterCreate,
  nextMoneySettlement,
  obligationEligibleForAllocation,
  paymentBusinessDateCode,
  planCreditApplications,
  planPaymentAllocations,
  postingBlockedByReconciliation,
  registeredCustomerSnapshot,
  type AllocationObligation,
} from '../../shared/rules/customer-payment'

const publication = { publishedSessionId: 'sess-1', publishedGenerationId: 'gen-1' }

function moneyObligation(overrides: Partial<AllocationObligation> = {}): AllocationObligation {
  return {
    obligationId: 'money_sale-1',
    kind: 'money',
    status: 'open',
    originalAmountPaise: 10_000,
    settledAmountPaise: 0,
    outstandingAmountPaise: 10_000,
    customerId: 'cust-12345678',
    customerKind: 'registered',
    customerName: 'Registered Customer',
    recordScope: 'operational',
    openingSessionId: null,
    openingGenerationId: null,
    ...overrides,
  }
}

const paymentBase = {
  idempotencyKey: 'idem-key-1',
  transactionId: 'tx-12345678',
  customerKind: 'registered' as const,
  customerId: 'cust-12345678',
  amountPaise: 5000,
  paymentMethodId: 'pm_cash_01',
  destinationAccountId: 'ra_cash_001',
  businessDate: '2026-11-30',
  proposedAllocations: [{ obligationId: 'money_sale-1', amountPaise: 5000 }],
}

describe('customer payment ids', () => {
  it('builds deterministic credit, allocation, ledger, and approval ids', () => {
    expect(customerCreditObligationId('cust-1')).toBe('credit_cust-1')
    expect(paymentAllocationId('tx-1', 'money_sale-1')).toBe('tx-1_money_sale-1')
    expect(creditApplicationId('app-1', 'money_sale-1')).toBe('app-1_money_sale-1')
    expect(customerPaymentLedgerId('tx-1')).toBe('tx-1_customer_payment')
    expect(customerCreditRefundLedgerId('tx-1')).toBe('tx-1_customer_credit_refund')
    expect(approvalRequestId('tx-1')).toBe('tx-1')
  })

  it('accepts supported transaction types and statuses and rejects others', () => {
    expect(isCustomerPaymentTransactionType('customer_payment')).toBe(true)
    expect(isCustomerPaymentTransactionType('customer_credit_application')).toBe(true)
    expect(isCustomerPaymentTransactionType('customer_credit_refund')).toBe(true)
    expect(isCustomerPaymentTransactionType('fund_transfer')).toBe(false)
    expect(isCustomerPaymentStatus('pending_approval')).toBe(true)
    expect(isCustomerPaymentStatus('draft')).toBe(false)
  })
})

describe('positive paise and ids', () => {
  it('accepts a positive integer and rejects zero, negative, fractional, and non-finite values', () => {
    expect(positivePaiseSchema.safeParse(1).success).toBe(true)
    expect(positivePaiseSchema.safeParse(0).success).toBe(false)
    expect(positivePaiseSchema.safeParse(-1).success).toBe(false)
    expect(positivePaiseSchema.safeParse(10.5).success).toBe(false)
    expect(positivePaiseSchema.safeParse(Number.NaN).success).toBe(false)
    expect(positivePaiseSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(false)
    expect(positivePaiseSchema.safeParse('100').success).toBe(false)
  })

  it('accepts a transaction id and rejects empty, short, and malformed ids', () => {
    const parsed = receiveCustomerPaymentSchema.safeParse(paymentBase)
    expect(parsed.success).toBe(true)
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, transactionId: '' }).success).toBe(false)
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, transactionId: 'short' }).success).toBe(false)
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, transactionId: 'bad id !!' }).success).toBe(false)
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, transactionId: 'ok_id-12' }).success).toBe(true)
  })
})

describe('receiveCustomerPaymentSchema', () => {
  it('strips a client-supplied credit amount and registered snapshot fields', () => {
    const parsed = receiveCustomerPaymentSchema.parse({
      ...paymentBase,
      creditCreatedPaise: 1,
      customerSnapshot: { displayName: 'Spoofed', consumerNumber: '999' },
      destinationName: 'Spoofed cash',
    })
    expect(parsed).not.toHaveProperty('creditCreatedPaise')
    expect(parsed).not.toHaveProperty('customerSnapshot')
    expect(parsed).not.toHaveProperty('destinationName')
  })

  it('requires a registered customer id and rejects a custom name on that path', () => {
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, customerId: null }).success).toBe(false)
    expect(
      receiveCustomerPaymentSchema.safeParse({ ...paymentBase, customCustomerName: 'Walk in' }).success,
    ).toBe(false)
  })

  it('requires a custom name and rejects a customer id for walk-in payments', () => {
    expect(
      receiveCustomerPaymentSchema.safeParse({
        ...paymentBase,
        customerKind: 'custom',
        customerId: null,
        customCustomerName: 'Walk in',
        proposedAllocations: [{ obligationId: 'money_walk-1', amountPaise: 5000 }],
      }).success,
    ).toBe(true)
    expect(
      receiveCustomerPaymentSchema.safeParse({
        ...paymentBase,
        customerKind: 'custom',
        customerId: 'cust-12345678',
        customCustomerName: 'Walk in',
      }).success,
    ).toBe(false)
  })

  it('does not cap the number of allocation lines', () => {
    const proposedAllocations = Array.from({ length: 101 }, (_, index) => ({
      obligationId: `money_sale_${String(index).padStart(4, '0')}`,
      amountPaise: 1,
    }))
    expect(receiveCustomerPaymentSchema.safeParse({ ...paymentBase, amountPaise: 101, proposedAllocations }).success).toBe(true)
  })

  it('normalizes a custom customer name and does not keep a consumer number', () => {
    const parsed = receiveCustomerPaymentSchema.parse({
      ...paymentBase,
      customerKind: 'custom',
      customerId: null,
      customCustomerName: '  Walk   in ',
      proposedAllocations: [{ obligationId: 'money_walk-1', amountPaise: 5000 }],
    })
    expect(parsed.customCustomerName).toBe('Walk in')
    expect(parsed).not.toHaveProperty('consumerNumber')
  })

  it('rejects duplicate obligation ids before the schema succeeds', () => {
    const parsed = receiveCustomerPaymentSchema.safeParse({
      ...paymentBase,
      proposedAllocations: [
        { obligationId: 'money_sale-1', amountPaise: 100 },
        { obligationId: 'money_sale-1', amountPaise: 100 },
      ],
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.message === 'duplicate_allocation_target')).toBe(true)
    }
  })
})

describe('planPaymentAllocations', () => {
  const payer = {
    customerKind: 'registered' as const,
    customerId: 'cust-12345678',
    customCustomerName: null,
  }

  it('calculates a registered remainder in integer paise', () => {
    const result = planPaymentAllocations({
      amountPaise: 10_050,
      payer,
      lines: [
        { obligationId: 'money_sale-1', amountPaise: 6_000 },
        { obligationId: 'money_sale-2', amountPaise: 2_025 },
      ],
      obligations: [
        moneyObligation(),
        moneyObligation({ obligationId: 'money_sale-2', originalAmountPaise: 5_000, outstandingAmountPaise: 5_000 }),
      ],
      publication,
    })
    expect(result).toEqual({ ok: true, validatedSum: 8_025, creditCreatedPaise: 2_025 })
  })

  it('rejects duplicate ids before using obligation amounts', () => {
    const result = planPaymentAllocations({
      amountPaise: 100,
      payer,
      lines: [
        { obligationId: 'money_sale-1', amountPaise: 60 },
        { obligationId: 'money_sale-1', amountPaise: 60 },
      ],
      obligations: [],
      publication,
    })
    expect(result).toEqual({ ok: false, code: 'duplicate_allocation_target' })
    expect(duplicateObligationId(['a', 'b', 'a'])).toBe('a')
  })

  it('rejects an allocation total above the payment amount', () => {
    const result = planPaymentAllocations({
      amountPaise: 4_000,
      payer,
      lines: [{ obligationId: 'money_sale-1', amountPaise: 5_000 }],
      obligations: [moneyObligation()],
      publication,
    })
    expect(result).toEqual({ ok: false, code: 'allocation_exceeds_payment' })
  })

  it('rejects walk-in remainder and accepts an exact walk-in allocation', () => {
    const walkIn = moneyObligation({
      obligationId: 'money_walk-1',
      customerId: null,
      customerKind: 'custom',
      customerName: 'Walk in',
    })
    const payerCustom = { customerKind: 'custom' as const, customerId: null, customCustomerName: 'Walk in' }
    expect(
      planPaymentAllocations({
        amountPaise: 6_000,
        payer: payerCustom,
        lines: [{ obligationId: 'money_walk-1', amountPaise: 5_000 }],
        obligations: [walkIn],
        publication,
      }),
    ).toEqual({ ok: false, code: 'walk_in_overpayment' })
    expect(
      planPaymentAllocations({
        amountPaise: 5_000,
        payer: payerCustom,
        lines: [{ obligationId: 'money_walk-1', amountPaise: 5_000 }],
        obligations: [walkIn],
        publication,
      }),
    ).toEqual({ ok: true, validatedSum: 5_000, creditCreatedPaise: 0 })
  })

  it('rejects customer credit, empty cylinder, purchase payable, and salary payable targets', () => {
    for (const kind of ['customer_credit', 'empty_cylinder', 'purchase_payable', 'salary_payable']) {
      const result = planPaymentAllocations({
        amountPaise: 100,
        payer,
        lines: [{ obligationId: 'other-1', amountPaise: 100 }],
        obligations: [moneyObligation({ obligationId: 'other-1', kind })],
        publication,
      })
      expect(result).toEqual({ ok: false, code: 'allocation_not_money' })
    }
  })

  it('rejects a line above current outstanding and a mismatched customer', () => {
    expect(
      planPaymentAllocations({
        amountPaise: 6_000,
        payer,
        lines: [{ obligationId: 'money_sale-1', amountPaise: 6_000 }],
        obligations: [moneyObligation({ outstandingAmountPaise: 5_000, settledAmountPaise: 5_000 })],
        publication,
      }),
    ).toEqual({ ok: false, code: 'obligation_changed' })
    expect(
      planPaymentAllocations({
        amountPaise: 100,
        payer,
        lines: [{ obligationId: 'money_sale-1', amountPaise: 100 }],
        obligations: [moneyObligation({ customerId: 'someone-else' })],
        publication,
      }),
    ).toEqual({ ok: false, code: 'customer_mismatch' })
  })

  it('accepts a published opening receivable and rejects an unpublished one', () => {
    const opening = moneyObligation({
      recordScope: 'opening',
      openingSessionId: 'sess-1',
      openingGenerationId: 'gen-1',
    })
    expect(
      obligationEligibleForAllocation({ obligation: opening, payer, publication }),
    ).toBeNull()
    expect(
      obligationEligibleForAllocation({
        obligation: { ...opening, openingGenerationId: 'other-gen' },
        payer,
        publication,
      }),
    ).toBe('opening_or_date_invalid')
  })
})

describe('credit application plan and balances', () => {
  it('rejects duplicate credit-application targets before the total', () => {
    const result = planCreditApplications({
      lines: [
        { obligationId: 'money_sale-1', amountPaise: 100 },
        { obligationId: 'money_sale-1', amountPaise: 100 },
      ],
      creditOutstandingPaise: 10_000,
      payer: { customerKind: 'registered', customerId: 'cust-12345678', customCustomerName: null },
      obligations: [],
      publication,
    })
    expect(result).toEqual({ ok: false, code: 'duplicate_allocation_target' })
    expect(applyCustomerCreditSchema.safeParse({
      idempotencyKey: 'idem-key-1',
      transactionId: 'tx-12345678',
      customerId: 'cust-12345678',
      businessDate: '2026-11-30',
      proposedApplications: [
        { obligationId: 'money_sale-1', amountPaise: 100 },
        { obligationId: 'money_sale-1', amountPaise: 100 },
      ],
    }).success).toBe(false)
  })

  it('rejects a credit total above the credit balance', () => {
    const result = planCreditApplications({
      lines: [{ obligationId: 'money_sale-1', amountPaise: 500 }],
      creditOutstandingPaise: 400,
      payer: { customerKind: 'registered', customerId: 'cust-12345678', customCustomerName: null },
      obligations: [moneyObligation()],
      publication,
    })
    expect(result).toEqual({ ok: false, code: 'credit_insufficient' })
  })

  it('increases and consumes the running credit balance in integer paise', () => {
    const created = nextCreditAfterCreate(null, 2_050)
    expect(created).toEqual({
      ok: true,
      next: { originalAmountPaise: 2_050, settledAmountPaise: 0, outstandingAmountPaise: 2_050, status: 'open' },
    })
    if (!created.ok) return
    const again = nextCreditAfterCreate(
      { ...created.next, settledAmountPaise: 50, outstandingAmountPaise: 2_000, status: 'open' },
      25,
    )
    expect(again.ok && again.next.outstandingAmountPaise).toBe(2_025)
    expect(again.ok && again.next.originalAmountPaise).toBe(2_075)
    const consumed = nextCreditAfterConsume(created.next, 2_050)
    expect(consumed).toEqual({
      ok: true,
      next: { originalAmountPaise: 2_050, settledAmountPaise: 2_050, outstandingAmountPaise: 0, status: 'settled' },
    })
    expect(nextCreditAfterConsume(created.next, 2_051)).toEqual({ ok: false, code: 'credit_insufficient' })
    expect(nextCreditAfterCreate(null, 0)).toEqual({ ok: false, code: 'invalid_amount' })
  })
})

describe('money settlement and snapshots', () => {
  it('settles or partially settles money and refuses non-money kinds', () => {
    expect(
      nextMoneySettlement({
        kind: 'money',
        status: 'open',
        originalAmountPaise: 1_000,
        settledAmountPaise: 0,
        outstandingAmountPaise: 1_000,
        amountPaise: 400,
      }),
    ).toEqual({
      ok: true,
      next: { settledAmountPaise: 400, outstandingAmountPaise: 600, status: 'partial' },
    })
    expect(
      nextMoneySettlement({
        kind: 'customer_credit',
        status: 'open',
        originalAmountPaise: 1_000,
        settledAmountPaise: 0,
        outstandingAmountPaise: 1_000,
        amountPaise: 100,
      }),
    ).toEqual({ ok: false, code: 'allocation_not_money' })
    expect(
      nextMoneySettlement({
        kind: 'money',
        status: 'settled',
        originalAmountPaise: 1_000,
        settledAmountPaise: 1_000,
        outstandingAmountPaise: 0,
        amountPaise: 1,
      }),
    ).toEqual({ ok: false, code: 'obligation_changed' })
  })

  it('builds snapshots from stored customer fields and a custom name only', () => {
    expect(
      registeredCustomerSnapshot({
        status: 'active',
        displayName: '  Ada   Lovelace ',
        consumerNumber: '00991',
      }),
    ).toEqual({ ok: true, snapshot: { displayName: 'Ada Lovelace', consumerNumber: '00991' } })
    expect(registeredCustomerSnapshot({ status: 'inactive', displayName: 'Ada' })).toEqual({
      ok: false,
      code: 'customer_not_eligible',
    })
    expect(customCustomerSnapshot('  Walk   in ')).toEqual({
      ok: true,
      snapshot: { displayName: 'Walk in', consumerNumber: null },
    })
    expect(customCustomerSnapshot('   ')).toEqual({ ok: false, code: 'customer_not_eligible' })
  })
})

describe('reconciliation flag and business date', () => {
  it('blocks posting only when the flag is exactly true', () => {
    expect(postingBlockedByReconciliation(true)).toBe(true)
    expect(postingBlockedByReconciliation(false)).toBe(false)
    expect(postingBlockedByReconciliation(undefined)).toBe(false)
    expect(postingBlockedByReconciliation(null)).toBe(false)
  })

  it('maps a pre-opening or future date to the architecture date code', () => {
    expect(
      paymentBusinessDateCode({
        selected: '2026-10-01',
        financialOpeningDate: '2026-11-01',
        today: '2026-11-30',
      }),
    ).toBe('opening_or_date_invalid')
    expect(
      paymentBusinessDateCode({
        selected: '2026-12-01',
        financialOpeningDate: '2026-11-01',
        today: '2026-11-30',
      }),
    ).toBe('opening_or_date_invalid')
    expect(
      paymentBusinessDateCode({
        selected: '2026-11-30',
        financialOpeningDate: '2026-11-01',
        today: '2026-11-30',
      }),
    ).toBeNull()
  })
})

describe('refund schema', () => {
  it('requires a reason and a positive integer amount', () => {
    const base = {
      idempotencyKey: 'idem-key-1',
      transactionId: 'tx-12345678',
      customerId: 'cust-12345678',
      destinationAccountId: 'ra_cash_001',
      amountPaise: 100,
      businessDate: '2026-11-30',
      reason: 'Customer asked',
    }
    expect(refundCustomerCreditSchema.safeParse(base).success).toBe(true)
    expect(refundCustomerCreditSchema.safeParse({ ...base, reason: 'no' }).success).toBe(false)
    expect(refundCustomerCreditSchema.safeParse({ ...base, amountPaise: 0 }).success).toBe(false)
  })
})
