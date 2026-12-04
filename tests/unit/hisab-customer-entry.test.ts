import { describe, expect, it } from 'vitest'
import { destinationsForPaymentMethod } from '../../shared/rules/payment-destinations'
import {
  cashbookMoneyDirection,
  hisabLedgerDetailPath,
  isCustomerCreditApplicationCash,
  previewCreditApplicationEntry,
  previewCustomerPaymentEntry,
} from '../../shared/rules/hisab-customer-entry'
import type { PaymentMethod, ReceivingAccount } from '../../shared/models/agency-config'
import { en } from '../../src/i18n/en'
import { hi } from '../../src/i18n/hi'

const cash: PaymentMethod = { id: 'method_cash', name: 'Cash', kind: 'cash', active: true }
const upi: PaymentMethod = { id: 'method_upi', name: 'UPI', kind: 'upi', active: true }
const accounts: ReceivingAccount[] = [
  { id: 'dest_cash', name: 'Counter', kind: 'cash', active: true, compatiblePaymentMethodIds: ['method_cash'] },
  { id: 'dest_upi', name: 'UPI desk', kind: 'upi', active: true, compatiblePaymentMethodIds: ['method_upi'] },
]

describe('Stage 5A Main Hisab and cashbook entry rules', () => {
  it('shows registered overpayment as customer credit and blocks walk-in credit', () => {
    expect(
      previewCustomerPaymentEntry({
        customerKind: 'registered',
        amountPaise: 150000,
        allocationPaise: [100000, 20000],
      }),
    ).toEqual({ ok: true, allocatedPaise: 120000, creditCreatedPaise: 30000 })
    expect(
      previewCustomerPaymentEntry({
        customerKind: 'custom',
        amountPaise: 150000,
        allocationPaise: [100000],
      }),
    ).toEqual({ ok: false, code: 'walk_in_overpayment' })
    expect(
      previewCustomerPaymentEntry({
        customerKind: 'custom',
        amountPaise: 100000,
        allocationPaise: [100000],
      }).ok,
    ).toBe(true)
  })

  it('rejects allocations above the payment and invalid paise', () => {
    expect(
      previewCustomerPaymentEntry({
        customerKind: 'registered',
        amountPaise: 5000,
        allocationPaise: [3000, 3000],
      }).ok,
    ).toBe(false)
    expect(
      previewCustomerPaymentEntry({
        customerKind: 'registered',
        amountPaise: 10.5,
        allocationPaise: [],
      }),
    ).toEqual({ ok: false, code: 'invalid_amount' })
  })

  it('filters destinations by the selected payment method', () => {
    expect(destinationsForPaymentMethod(cash, accounts).map((row) => row.id)).toEqual(['dest_cash'])
    expect(destinationsForPaymentMethod(upi, accounts).map((row) => row.id)).toEqual(['dest_upi'])
  })

  it('keeps credit application off the cashbook and classifies payment and refund once', () => {
    expect(cashbookMoneyDirection('customer_payment')).toBe('received')
    expect(cashbookMoneyDirection('customer_credit_refund')).toBe('paid')
    expect(cashbookMoneyDirection('customer_credit_application')).toBeNull()
    expect(cashbookMoneyDirection('expense')).toBeNull()
    expect(isCustomerCreditApplicationCash('customer_credit_application')).toBe(true)
    expect(hisabLedgerDetailPath({ entryClass: 'customer_payment', transactionId: 'pay_1' })).toBe(
      '/hisab/payments/pay_1',
    )
    expect(hisabLedgerDetailPath({ entryClass: 'customer_credit_refund', transactionId: 'ref_1' })).toBe(
      '/hisab/payments/ref_1',
    )
    expect(hisabLedgerDetailPath({ entryClass: 'fund_transfer_out', transactionId: 'xfer_1' })).toBe(
      '/hisab/transfers/xfer_1',
    )
    expect(
      hisabLedgerDetailPath({ entryClass: 'fund_transfer_reversal_debit', transactionId: 'xfer_1_reversal' }),
    ).toBe('/hisab/transfers/xfer_1')
    expect(hisabLedgerDetailPath({ entryClass: 'customer_credit_application', transactionId: 'app_1' })).toBeNull()
    expect(hisabLedgerDetailPath({ entryClass: 'expense', transactionId: 'exp_1' })).toBe('/expenses/exp_1')
    expect(hisabLedgerDetailPath({ entryClass: 'expense', transactionId: null })).toBeNull()
    expect(hisabLedgerDetailPath({ entryClass: 'sale_collection', transactionId: 'sale_1' })).toBeNull()
  })

  it('caps credit application at available credit and rejects an empty application', () => {
    expect(
      previewCreditApplicationEntry({ creditAvailablePaise: 80000, applicationPaise: [30000, 20000] }),
    ).toEqual({ ok: true, totalPaise: 50000 })
    expect(previewCreditApplicationEntry({ creditAvailablePaise: 1000, applicationPaise: [2000] })).toEqual({
      ok: false,
      code: 'exceeds_credit',
    })
    expect(previewCreditApplicationEntry({ creditAvailablePaise: 1000, applicationPaise: [] })).toEqual({
      ok: false,
      code: 'empty',
    })
  })

  it('has English and Hindi labels for payment, refund, and credit application entry', () => {
    expect(en.mainHisab.entryClass.customer_payment).toBeTruthy()
    expect(en.mainHisab.entryClass.customer_credit_refund).toBeTruthy()
    expect(en.mainHisab.receivePayment).toBeTruthy()
    expect(en.applyCredit.noCash).toBeTruthy()
    expect(hi.mainHisab.entryClass.customer_payment).toBeTruthy()
    expect(hi.mainHisab.entryClass.customer_credit_refund).toBeTruthy()
    expect(hi.receivePayment.title).toBeTruthy()
    expect(hi.applyCredit.noCash).toBeTruthy()
  })
})
