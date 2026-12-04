/**
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('expense approval storage boundary', () => {
  it('does not read or delete Storage while approving an expense', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'functions/src/finance/approve-expense.ts'), 'utf8')
    expect(source.includes('getStorage')).toBe(false)
    expect(source.includes('deleteGeneration')).toBe(false)
    expect(source.includes('requestStream')).toBe(false)
    expect(source.includes('verifyExpenseReceipt')).toBe(false)
    const rejectSource = readFileSync(
      path.resolve(process.cwd(), 'functions/src/finance/reject-financial-transaction.ts'),
      'utf8',
    )
    expect(rejectSource.includes('getStorage')).toBe(false)
    expect(rejectSource.includes('deleteGeneration')).toBe(false)
  })
})
