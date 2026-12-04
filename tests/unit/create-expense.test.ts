/**
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expenseRequestHash, rejectNonAdminExpensePost } from '../../functions/src/finance/create-expense'

describe('createExpense authorization and receipt hash', () => {
  it('rejects a staff role before any posting path', () => {
    expect(() => rejectNonAdminExpensePost('staff')).toThrow(/administrator/i)
  })

  it('allows an admin role', () => {
    expect(() => rejectNonAdminExpensePost('admin')).not.toThrow()
  })

  it('includes the exact receipt generation string in the request hash', () => {
    const generation = '9007199254740993'
    const rounded = String(Number(generation))
    expect(rounded).not.toBe(generation)
    const base = {
      actorUid: 'adminStep4User',
      accountId: 'acct_cash_0001',
      paymentMethodId: 'method_cash_01',
      categoryId: 'cat_tea',
      amountPaise: 100,
      businessDate: '2026-12-04',
      note: null,
      receiptPath: 'expense-receipts/adminStep4User/txn_12345678/receipt',
    }
    expect(expenseRequestHash({ ...base, receiptGeneration: generation })).not.toBe(
      expenseRequestHash({ ...base, receiptGeneration: rounded }),
    )
    expect(expenseRequestHash({ ...base, receiptGeneration: null })).not.toBe(
      expenseRequestHash({ ...base, receiptGeneration: generation }),
    )
  })

  it('verifies the receipt before the Firestore transaction and does not delete inside it', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'functions/src/finance/create-expense.ts'), 'utf8')
    const verifyAt = source.indexOf('verifyReceiptIfPresent')
    const transactionAt = source.indexOf('return db.runTransaction')
    expect(verifyAt).toBeGreaterThan(0)
    expect(transactionAt).toBeGreaterThan(verifyAt)
    const callback = source.slice(transactionAt)
    expect(callback.includes('deleteGeneration')).toBe(false)
    expect(callback.includes('requestStream')).toBe(false)
    expect(callback.includes('getStorage')).toBe(false)
    expect(callback.includes('runTransaction')).toBe(true)
  })

  it('keeps ledger and balance helpers out of the staff pending transaction', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'functions/src/finance/create-expense.ts'), 'utf8')
    const staffFn = source.slice(
      source.indexOf('export async function createStaffPendingExpense'),
      source.indexOf('export const createExpense'),
    )
    const verifyAt = staffFn.indexOf('verifyReceiptIfPresent')
    const transactionAt = staffFn.indexOf('return db.runTransaction')
    expect(verifyAt).toBeGreaterThan(0)
    expect(transactionAt).toBeGreaterThan(verifyAt)
    const callback = staffFn.slice(transactionAt)
    expect(callback.includes('commitLedgerLinesInTx')).toBe(false)
    expect(callback.includes('commitBalanceDeltasInTx')).toBe(false)
    expect(callback.includes('prepareLedgerLinesInTx')).toBe(false)
    expect(callback.includes('prepareBalanceDocsInTx')).toBe(false)
    expect(callback.includes('validateExpenseDestinationBalance')).toBe(false)
    expect(callback.includes('needsReconciliation')).toBe(false)
    expect(callback.includes('deleteGeneration')).toBe(false)
  })
})
