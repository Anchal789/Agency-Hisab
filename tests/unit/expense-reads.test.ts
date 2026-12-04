import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EXPENSE_RECEIPT_URL_TTL_MS,
  expenseReceiptReadSignRequest,
} from '../../functions/src/finance/expense-receipt'
import { publicExpenseLastAttempt } from '../../functions/src/finance/expense-reads'

const UNSAFE = '9007199254740993'

describe('expense approval attempt view', () => {
  it('returns only the safe attempt fields for an expense request', () => {
    expect(
      publicExpenseLastAttempt({
        type: 'expense',
        lastAttempt: {
          code: 'insufficient_balance',
          message: 'Destination balance cannot cover this expense.',
          by: 'admin_1',
          at: '2026-12-03T05:00:00.000Z',
          requestHash: 'hidden',
        },
        idempotencyKey: 'hidden',
      }),
    ).toEqual({
      code: 'insufficient_balance',
      message: 'Destination balance cannot cover this expense.',
      by: 'admin_1',
      at: '2026-12-03T05:00:00.000Z',
    })
    expect(publicExpenseLastAttempt({ type: 'customer_payment', lastAttempt: { message: 'nope' } })).toBeNull()
    expect(publicExpenseLastAttempt({ type: 'expense' })).toBeNull()
  })
})

describe('expense receipt signed URL request', () => {
  it('keeps an unsafe generation as an exact decimal string', () => {
    const nowMs = 1_700_000_000_000
    const request = expenseReceiptReadSignRequest({ generation: UNSAFE, nowMs })
    expect(request.action).toBe('read')
    expect(request.version).toBe('v4')
    expect(request.expires).toBe(nowMs + 15 * 60 * 1000)
    expect(EXPENSE_RECEIPT_URL_TTL_MS).toBe(15 * 60 * 1000)
    expect(request.queryParams.generation).toBe(UNSAFE)
    expect(request.queryParams.generation).not.toBe(String(Number(UNSAFE)))
  })

  it('rejects a generation that is not an exact decimal string', () => {
    expect(() => expenseReceiptReadSignRequest({ generation: '12.5', nowMs: 1 })).toThrow(
      'receipt_generation_invalid',
    )
    expect(() => expenseReceiptReadSignRequest({ generation: `${UNSAFE} `, nowMs: 1 })).toThrow(
      'receipt_generation_invalid',
    )
  })

  it('does not scope the Storage file handle by generation', () => {
    const source = readFileSync(
      path.resolve(process.cwd(), 'functions/src/finance/expense-receipt.ts'),
      'utf8',
    )
    const start = source.indexOf('export async function signExpenseReceiptReadUrl')
    const end = source.indexOf('export function createAdminExpenseReceiptStore')
    const body = source.slice(start, end)
    expect(body).toContain('bucket.file(input.storagePath)')
    expect(body).not.toContain('file(input.storagePath,')
    expect(body).not.toContain('Number(')
    expect(body).toContain('expenseReceiptReadSignRequest')
  })
})
