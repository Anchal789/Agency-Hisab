import { describe, expect, it } from 'vitest'
import type { NamedConfigItem, PaymentMethod } from '../../shared/models/agency-config'
import { hisabLedgerDetailPath } from '../../shared/rules/hisab-customer-entry'
import { emptyPermissions, type PermissionMap } from '../../shared/rules/permissions'
import {
  canViewExpense,
  expenseCashbookDetailPath,
  validateActiveExpenseCategory,
  validateExpenseAmountPaise,
  validateExpenseCategoryIdSet,
  validateExpenseDestination,
  validateExpenseDestinationBalance,
  validateExpenseReceiptPath,
} from '../../shared/rules/expenses'
import {
  createExpenseSchema,
  expenseCategorySnapshotSchema,
  expenseReceiptMetadataSchema,
  expenseStatusSchema,
  EXPENSE_TRANSACTION_TYPE,
} from '../../shared/schemas/finance-expenses'

const actorUid = 'user_12345678'
const transactionId = 'tx_12345678'
const receiptPath = `expense-receipts/${actorUid}/${transactionId}/receipt`

const cash: PaymentMethod = { id: 'method_cash', name: 'Cash', kind: 'cash', active: true }
const upi: PaymentMethod = { id: 'method_upi1', name: 'UPI', kind: 'upi', active: true }

function destination(overrides: {
  ownership?: string | null
  methodIds?: string[]
  kind?: PaymentMethod['kind']
  active?: boolean
}) {
  return {
    id: 'dest_cash_01',
    name: 'Counter',
    active: overrides.active ?? true,
    kind: overrides.kind ?? 'cash',
    ownership: overrides.ownership,
    compatiblePaymentMethodIds: overrides.methodIds ?? ['method_cash'],
  }
}

function category(id: string, name: string, active = true): NamedConfigItem {
  return { id, name, active }
}

function staffPermissions(create: boolean): PermissionMap {
  return { ...emptyPermissions(), 'expenses.create': create }
}

const createInput = {
  idempotencyKey: 'idem_key_01',
  transactionId,
  accountId: 'dest_cash_01',
  paymentMethodId: 'method_cash',
  categoryId: 'tea',
  amountPaise: 20_000,
  businessDate: '2026-12-02',
  note: '  office   tea  ',
  receiptPath,
}

describe('expense create schema', () => {
  it('parses a create input and ignores client status, names, and balance', () => {
    const parsed = createExpenseSchema.parse({
      ...createInput,
      status: 'posted',
      categoryName: 'Tea',
      destinationName: 'Counter',
      destinationOwnership: 'portal',
      balancePaise: 1,
      ledgerEntryId: 'expense_tx',
    })
    expect(parsed.note).toBe('office tea')
    expect(parsed.receiptPath).toBe(receiptPath)
    expect(parsed).not.toHaveProperty('status')
    expect(parsed).not.toHaveProperty('categoryName')
    expect(parsed).not.toHaveProperty('destinationOwnership')
    expect(parsed).not.toHaveProperty('balancePaise')
    expect(EXPENSE_TRANSACTION_TYPE).toBe('expense')
    expect(expenseStatusSchema.parse('pending_approval')).toBe('pending_approval')
    expect(expenseStatusSchema.safeParse('draft').success).toBe(false)
  })

  it('accepts a null receipt path and rejects a missing note as null', () => {
    const parsed = createExpenseSchema.parse({ ...createInput, note: '   ', receiptPath: null })
    expect(parsed.note).toBeNull()
    expect(parsed.receiptPath).toBeNull()
  })

  it('rejects a note longer than 500 characters', () => {
    expect(createExpenseSchema.safeParse({ ...createInput, note: 'a'.repeat(501) }).success).toBe(false)
  })

  it('parses a category snapshot and verified receipt metadata', () => {
    expect(expenseCategorySnapshotSchema.parse({ categoryId: 'tea', name: 'Tea' })).toEqual({
      categoryId: 'tea',
      name: 'Tea',
    })
    expect(
      expenseReceiptMetadataSchema.parse({
        storagePath: receiptPath,
        generation: '1700000000000001',
        contentType: 'image/jpeg',
        sizeBytes: 1200,
        uploadedAt: '2026-12-02T10:00:00.000Z',
      }).contentType,
    ).toBe('image/jpeg')
    expect(
      expenseReceiptMetadataSchema.safeParse({
        storagePath: receiptPath,
        generation: '1700000000000001',
        contentType: 'image/gif',
        sizeBytes: 1200,
        uploadedAt: '2026-12-02T10:00:00.000Z',
      }).success,
    ).toBe(false)
  })
})

describe('expense amount', () => {
  it('accepts a positive integer within the maximum', () => {
    expect(validateExpenseAmountPaise(20_000)).toEqual({ ok: true, amountPaise: 20_000 })
    expect(validateExpenseAmountPaise(1_000_000_000)).toEqual({ ok: true, amountPaise: 1_000_000_000 })
  })

  it('rejects zero, negative, fractional, non-finite, and over-limit amounts', () => {
    for (const value of [0, -1, 10.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000_001, '20000']) {
      expect(validateExpenseAmountPaise(value)).toEqual({ ok: false, code: 'invalid_amount' })
    }
  })
})

describe('expense category activity', () => {
  const categories = [category('tea', 'Tea', true), category('fuel', 'Fuel', false)]

  it('accepts an active category', () => {
    expect(validateActiveExpenseCategory(categories, 'tea').ok).toBe(true)
  })

  it('rejects an inactive or missing category', () => {
    expect(validateActiveExpenseCategory(categories, 'fuel')).toEqual({ ok: false, code: 'category_inactive' })
    expect(validateActiveExpenseCategory(categories, 'rent')).toEqual({ ok: false, code: 'category_missing' })
  })
})

describe('expense destination', () => {
  it('accepts a compatible agency destination', () => {
    expect(validateExpenseDestination({ method: cash, account: destination({ ownership: 'agency' }) })).toEqual({
      ok: true,
      ownership: 'agency',
    })
  })

  it('accepts third_party_held when the method is compatible', () => {
    expect(
      validateExpenseDestination({ method: cash, account: destination({ ownership: 'third_party_held' }) }),
    ).toEqual({ ok: true, ownership: 'third_party_held' })
  })

  it('rejects an incompatible method and destination', () => {
    expect(validateExpenseDestination({ method: upi, account: destination({ ownership: 'agency' }) })).toEqual({
      ok: false,
      code: 'incompatible_destination',
    })
  })

  it('rejects portal, missing, and unknown ownership', () => {
    expect(validateExpenseDestination({ method: cash, account: destination({ ownership: 'portal' }) })).toEqual({
      ok: false,
      code: 'ownership_not_allowed',
    })
    expect(validateExpenseDestination({ method: cash, account: destination({ ownership: null }) })).toEqual({
      ok: false,
      code: 'ownership_missing',
    })
    expect(validateExpenseDestination({ method: cash, account: destination({ ownership: undefined }) })).toEqual({
      ok: false,
      code: 'ownership_missing',
    })
    expect(validateExpenseDestination({ method: cash, account: destination({ ownership: 'shared' }) })).toEqual({
      ok: false,
      code: 'ownership_not_allowed',
    })
  })
})

describe('expense destination balance', () => {
  it('accepts a sufficient balance', () => {
    expect(validateExpenseDestinationBalance(50_000, 20_000)).toEqual({ ok: true, balanceAfterPaise: 30_000 })
  })

  it('accepts an exact balance and a result of zero', () => {
    expect(validateExpenseDestinationBalance(20_000, 20_000)).toEqual({ ok: true, balanceAfterPaise: 0 })
  })

  it('rejects an insufficient balance', () => {
    expect(validateExpenseDestinationBalance(10_000, 20_000)).toEqual({ ok: false, code: 'insufficient_balance' })
  })
})

describe('expense category id set', () => {
  const existing = [category('tea', 'Tea'), category('fuel', 'Fuel', false)]

  it('retains existing ids when a category is added', () => {
    expect(validateExpenseCategoryIdSet(existing, [...existing, category('rent', 'Rent')])).toEqual({ ok: true })
  })

  it('allows a rename and a deactivation', () => {
    expect(
      validateExpenseCategoryIdSet(existing, [category('tea', 'Chai'), category('fuel', 'Fuel', false)]),
    ).toEqual({ ok: true })
    expect(
      validateExpenseCategoryIdSet(existing, [category('tea', 'Tea', false), category('fuel', 'Fuel', false)]),
    ).toEqual({ ok: true })
  })

  it('rejects removal of an unused id and duplicate ids', () => {
    expect(validateExpenseCategoryIdSet(existing, [category('tea', 'Tea')])).toEqual({
      ok: false,
      code: 'removed_category_id',
    })
    expect(
      validateExpenseCategoryIdSet(existing, [
        category('tea', 'Tea'),
        category('tea', 'Other'),
        category('fuel', 'Fuel'),
      ]),
    ).toEqual({ ok: false, code: 'duplicate_category_id' })
  })

  it('rejects duplicate normalized names', () => {
    expect(
      validateExpenseCategoryIdSet(existing, [category('tea', 'Tea'), category('fuel', ' tea ')]),
    ).toEqual({ ok: false, code: 'duplicate_category_name' })
  })
})

describe('expense receipt path', () => {
  it('accepts the exact caller path and a null path', () => {
    expect(validateExpenseReceiptPath({ receiptPath, actorUid, transactionId })).toEqual({
      ok: true,
      receiptPath,
    })
    expect(validateExpenseReceiptPath({ receiptPath: null, actorUid, transactionId })).toEqual({
      ok: true,
      receiptPath: null,
    })
  })

  it('rejects a wrong uid, transaction id, prefix, or extra segment', () => {
    expect(
      validateExpenseReceiptPath({
        receiptPath: `expense-receipts/other_user_01/${transactionId}/receipt`,
        actorUid,
        transactionId,
      }),
    ).toEqual({ ok: false, code: 'invalid_receipt_path' })
    expect(
      validateExpenseReceiptPath({
        receiptPath: `expense-receipts/${actorUid}/other_tx_0001/receipt`,
        actorUid,
        transactionId,
      }),
    ).toEqual({ ok: false, code: 'invalid_receipt_path' })
    expect(
      validateExpenseReceiptPath({
        receiptPath: `receipts/${actorUid}/${transactionId}/receipt`,
        actorUid,
        transactionId,
      }),
    ).toEqual({ ok: false, code: 'invalid_receipt_path' })
    expect(
      validateExpenseReceiptPath({
        receiptPath: `${receiptPath}/extra`,
        actorUid,
        transactionId,
      }),
    ).toEqual({ ok: false, code: 'invalid_receipt_path' })
  })
})

describe('expense visibility', () => {
  it('lets an admin view every creator', () => {
    expect(
      canViewExpense({
        role: 'admin',
        permissions: emptyPermissions(),
        callerUid: 'admin_user_1',
        createdBy: 'staff_user_1',
        transactionId,
      }),
    ).toBe(true)
  })

  it('lets staff with expenses.create view only their own expense', () => {
    expect(
      canViewExpense({
        role: 'staff',
        permissions: staffPermissions(true),
        callerUid: 'staff_user_1',
        createdBy: 'staff_user_1',
        transactionId,
      }),
    ).toBe(true)
    expect(
      canViewExpense({
        role: 'staff',
        permissions: staffPermissions(true),
        callerUid: 'staff_user_1',
        createdBy: 'staff_user_2',
        transactionId,
      }),
    ).toBe(false)
  })

  it('does not let a transaction id bypass ownership', () => {
    expect(
      canViewExpense({
        role: 'staff',
        permissions: staffPermissions(true),
        callerUid: 'staff_user_1',
        createdBy: 'staff_user_2',
        transactionId: 'staff_user_1',
      }),
    ).toBe(false)
    expect(
      canViewExpense({
        role: 'staff',
        permissions: staffPermissions(false),
        callerUid: 'staff_user_1',
        createdBy: 'staff_user_1',
        transactionId,
      }),
    ).toBe(false)
  })
})

describe('expense cashbook link', () => {
  it('links an expense ledger line to the expense detail route', () => {
    expect(expenseCashbookDetailPath({ entryClass: 'expense', transactionId })).toBe(`/expenses/${transactionId}`)
    expect(hisabLedgerDetailPath({ entryClass: 'expense', transactionId })).toBe(`/expenses/${transactionId}`)
  })

  it('does not give an expense link to other transaction types', () => {
    expect(expenseCashbookDetailPath({ entryClass: 'customer_payment', transactionId: 'pay_1' })).toBeNull()
    expect(expenseCashbookDetailPath({ entryClass: 'fund_transfer_out', transactionId: 'xfer_1' })).toBeNull()
    expect(expenseCashbookDetailPath({ entryClass: 'customer_credit_application', transactionId: 'app_1' })).toBeNull()
    expect(expenseCashbookDetailPath({ entryClass: 'fund_transfer_reversal_debit', transactionId: 'xfer_1_reversal' })).toBeNull()
    expect(hisabLedgerDetailPath({ entryClass: 'customer_payment', transactionId: 'pay_1' })).toBe('/hisab/payments/pay_1')
    expect(hisabLedgerDetailPath({ entryClass: 'fund_transfer_out', transactionId: 'xfer_1' })).toBe(
      '/hisab/transfers/xfer_1',
    )
    expect(hisabLedgerDetailPath({ entryClass: 'customer_credit_application', transactionId: 'app_1' })).toBeNull()
  })
})
