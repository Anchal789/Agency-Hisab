/**
 * @vitest-environment node
 *
 * Step 7 expense history, detail, and receipt URL.
 * Uses the already running isolated Firestore emulator on 8492.
 * Does not reset it and does not call Storage.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { EXPENSE_RECEIPT_URL_TTL_MS } from '../../functions/src/finance/expense-receipt'
import {
  runGetExpense,
  runGetExpenseReceiptUrl,
  runListExpenses,
  type ExpenseReceiptUrlSigner,
} from '../../functions/src/finance/expense-reads'

const requireFromFunctions = createRequire(path.resolve(process.cwd(), 'functions/package.json'))
const { initializeApp, deleteApp } = requireFromFunctions('firebase-admin/app') as {
  initializeApp: (options: { projectId: string }) => unknown
  deleteApp: (app: unknown) => Promise<void>
}
const { getFirestore } = requireFromFunctions('firebase-admin/firestore') as {
  getFirestore: () => Firestore
}

const FIRESTORE_PORT = '8492'
const BANNED = new Set(['8081', '9099', '5001', '8382', '9298', '5003', '8491', '9391', '5101', '9199'])
if (BANNED.has(FIRESTORE_PORT)) throw new Error(`Refusing banned port ${FIRESTORE_PORT}`)

const RUN = `r7${Date.now().toString(36)}`
const ADMIN = `adminStep7${RUN}`
const STAFF = `staffStep7${RUN}`
const OTHER = `otherStep7${RUN}`
const DENIED = `deniedStep7${RUN}`
const UNSAFE = '9007199254740993'
const NOW = 1_700_000_000_000

let app: unknown
let db: Firestore
const createdIds: string[] = []

function staffContext(uid: string) {
  return { auth: { uid, token: { role: 'staff' } } } as never
}

function adminContext() {
  return { auth: { uid: ADMIN, token: { role: 'admin' } } } as never
}

const signedOut = {} as never

function codeOf(error: unknown): string | null {
  const details = (error as { details?: { code?: string } }).details
  return typeof details?.code === 'string' ? details.code : null
}

function statusOf(error: unknown): string | null {
  return (error as { code?: string }).code ?? null
}

function receipt(createdBy: string, transactionId: string, generation: string | null) {
  if (generation == null) return null
  return {
    storagePath: `expense-receipts/${createdBy}/${transactionId}/receipt`,
    generation,
    contentType: 'image/jpeg',
    sizeBytes: 120,
    uploadedAt: '2026-12-04T00:00:00.000Z',
  }
}

async function writeExpense(input: {
  id: string
  createdBy: string
  businessDate: string
  status: 'posted' | 'pending_approval' | 'rejected'
  categoryId: string
  categoryName: string
  accountId: string
  destinationName: string
  amountPaise: number
  note: string | null
  generation: string | null
  ledgerEntryId?: string | null
  decisionReason?: string | null
}) {
  createdIds.push(input.id)
  const posted = input.status === 'posted'
  await db.collection('transactions').doc(input.id).set({
    type: 'expense',
    status: input.status,
    approval: posted ? 'approved' : input.status === 'rejected' ? 'rejected' : 'pending',
    businessDate: input.businessDate,
    timezone: 'Asia/Kolkata',
    recordScope: 'operational',
    createdBy: input.createdBy,
    createdAt: new Date('2026-12-04T04:00:00.000Z'),
    updatedAt: new Date('2026-12-04T04:00:00.000Z'),
    decidedBy: posted || input.status === 'rejected' ? ADMIN : null,
    decidedAt: posted || input.status === 'rejected' ? new Date('2026-12-04T05:00:00.000Z') : null,
    decisionReason: input.decisionReason ?? null,
    idempotencyKey: `idem${input.id}`,
    amountsPaise: { amountPaise: input.amountPaise },
    categorySnapshot: { categoryId: input.categoryId, name: input.categoryName },
    financePayload: {
      accountId: input.accountId,
      destinationName: input.destinationName,
      destinationOwnership: 'agency',
      paymentMethodId: 'methodcash1',
      paymentMethodName: 'Cash drawer historical',
      categoryId: input.categoryId,
      categoryName: input.categoryName,
      note: input.note,
      receipt: receipt(input.createdBy, input.id, input.generation),
      ledgerEntryId: input.ledgerEntryId === undefined ? (posted ? `expense_${input.id}` : 'hidden_ledger') : input.ledgerEntryId,
    },
    testMarker: `step7-${RUN}`,
  })
}

function signerFor(calls: Array<{ storagePath: string; generation: string; nowMs: number }>): ExpenseReceiptUrlSigner {
  return async (request) => {
    calls.push(request)
    return `https://storage.example/read?generation=${request.generation}`
  }
}

beforeAll(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
  process.env.GCLOUD_PROJECT = 'hisab-9d3e4'
  app = initializeApp({ projectId: 'hisab-9d3e4' })
  db = getFirestore()
  await db.collection('users').doc(STAFF).set({
    status: 'active',
    permissions: { 'expenses.create': true },
  })
  await db.collection('users').doc(OTHER).set({
    status: 'active',
    permissions: { 'expenses.create': true },
  })
  await db.collection('users').doc(DENIED).set({
    status: 'active',
    permissions: { 'expenses.create': false },
  })
  await db.collection('financialBalances').doc(`sentinel${RUN}`).set({ paise: 4242, testMarker: RUN })

  await writeExpense({
    id: `ownPend${RUN}`,
    createdBy: STAFF,
    businessDate: '2026-12-02',
    status: 'pending_approval',
    categoryId: 'tea',
    categoryName: 'Tea historical',
    accountId: 'acctcash01',
    destinationName: 'Cash historical',
    amountPaise: 1500,
    note: 'own pending',
    generation: '101',
  })
  await writeExpense({
    id: `ownPost${RUN}`,
    createdBy: STAFF,
    businessDate: '2026-12-04',
    status: 'posted',
    categoryId: `fuel${RUN}`,
    categoryName: 'Fuel historical',
    accountId: `bank${RUN}`,
    destinationName: 'Bank historical',
    amountPaise: 2500,
    note: 'own posted',
    generation: UNSAFE,
  })
  await writeExpense({
    id: `ownRej${RUN}`,
    createdBy: STAFF,
    businessDate: '2026-12-01',
    status: 'rejected',
    categoryId: 'tea',
    categoryName: 'Tea historical',
    accountId: 'acctcash01',
    destinationName: 'Cash historical',
    amountPaise: 500,
    note: 'own rejected',
    generation: null,
    decisionReason: 'duplicate',
  })
  await writeExpense({
    id: `otherExp${RUN}`,
    createdBy: OTHER,
    businessDate: '2026-12-04',
    status: 'pending_approval',
    categoryId: 'tea',
    categoryName: 'Tea historical',
    accountId: 'acctcash01',
    destinationName: 'Cash historical',
    amountPaise: 9000,
    note: 'other staff',
    generation: '202',
  })
  for (const suffix of ['C', 'B', 'A']) {
    await writeExpense({
      id: `page${suffix}${RUN}`,
      createdBy: STAFF,
      businessDate: '2026-12-03',
      status: 'posted',
      categoryId: 'tea',
      categoryName: 'Tea historical',
      accountId: 'acctcash01',
      destinationName: 'Cash historical',
      amountPaise: 100,
      note: `page ${suffix}`,
      generation: null,
    })
  }
  for (let index = 0; index < 3; index += 1) {
    await writeExpense({
      id: `zzz${index}${RUN}`,
      createdBy: OTHER,
      businessDate: '2026-12-03',
      status: 'posted',
      categoryId: 'tea',
      categoryName: 'Tea historical',
      accountId: 'acctcash01',
      destinationName: 'Cash historical',
      amountPaise: 100,
      note: 'filler',
      generation: null,
    })
  }
  await writeExpense({
    id: `visOwn${RUN}`,
    createdBy: STAFF,
    businessDate: '2026-11-01',
    status: 'posted',
    categoryId: `vis${RUN}`,
    categoryName: 'Visibility historical',
    accountId: `visacct${RUN}`,
    destinationName: 'Visibility cash',
    amountPaise: 11,
    note: 'visible own',
    generation: null,
  })
  await writeExpense({
    id: `visOther${RUN}`,
    createdBy: OTHER,
    businessDate: '2026-11-01',
    status: 'posted',
    categoryId: `vis${RUN}`,
    categoryName: 'Visibility historical',
    accountId: `visacct${RUN}`,
    destinationName: 'Visibility cash',
    amountPaise: 22,
    note: 'visible other',
    generation: null,
  })
  await db.collection('transactions').doc(`payNotExp${RUN}`).set({
    type: 'customer_payment',
    businessDate: '2026-12-04',
    createdBy: STAFF,
    status: 'posted',
    amountsPaise: { amountPaise: 999 },
  })
  createdIds.push(`payNotExp${RUN}`)
})

afterAll(async () => {
  for (const id of createdIds) {
    await db.collection('transactions').doc(id).delete().catch(() => undefined)
  }
  await db.collection('financialBalances').doc(`sentinel${RUN}`).delete().catch(() => undefined)
  for (const uid of [STAFF, OTHER, DENIED]) {
    await db.collection('users').doc(uid).delete().catch(() => undefined)
  }
  if (app) await deleteApp(app)
})

describe('expense read authorization', () => {
  it('denies signed-out list, detail, and receipt URL', async () => {
    await expect(runListExpenses({ context: signedOut, data: {}, db })).rejects.toMatchObject({
      code: 'unauthenticated',
    })
    await expect(
      runGetExpense({ context: signedOut, data: { transactionId: `ownPend${RUN}` }, db }),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      runGetExpenseReceiptUrl({ context: signedOut, data: { transactionId: `ownPend${RUN}` }, db }),
    ).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('denies staff without expenses.create', async () => {
    await expect(runListExpenses({ context: staffContext(DENIED), data: {}, db })).rejects.toMatchObject({
      code: 'permission-denied',
    })
  })

  it('shows a staff member only their own expenses', async () => {
    const page = await runListExpenses({ context: staffContext(STAFF), data: { limit: 50 }, db })
    const ids = page.items.map((item) => item.transactionId)
    expect(ids).toContain(`ownPend${RUN}`)
    expect(ids).not.toContain(`otherExp${RUN}`)
    expect(ids.every((id) => !id.startsWith('zzz'))).toBe(true)
  })

  it('returns not-found for another staff expense and for a missing expense', async () => {
    const otherError = await runGetExpense({
      context: staffContext(STAFF),
      data: { transactionId: `otherExp${RUN}` },
      db,
    }).catch((error) => error)
    const missingError = await runGetExpense({
      context: staffContext(STAFF),
      data: { transactionId: `missing${RUN}` },
      db,
    }).catch((error) => error)
    expect(otherError).toMatchObject({ code: 'not-found', message: 'Transaction not found.' })
    expect(missingError).toMatchObject({ code: 'not-found', message: 'Transaction not found.' })
    expect(codeOf(otherError)).toBe('transaction_not_found')
    expect(codeOf(missingError)).toBe('transaction_not_found')
    const receipt = runGetExpenseReceiptUrl({
      context: staffContext(STAFF),
      data: { transactionId: `otherExp${RUN}` },
      db,
      nowMs: NOW,
      signer: async () => 'https://storage.example/read?generation=202',
    })
    await expect(receipt).rejects.toMatchObject({ code: 'not-found', message: 'Transaction not found.' })
  })

  it('lets an admin see every matching expense', async () => {
    const page = await runListExpenses({
      context: adminContext(),
      data: { categoryId: `vis${RUN}`, limit: 50 },
      db,
    })
    const ids = page.items.map((item) => item.transactionId)
    expect(ids).toEqual([`visOwn${RUN}`, `visOther${RUN}`].sort((left, right) => (left < right ? 1 : -1)))
    const staffPage = await runListExpenses({
      context: staffContext(STAFF),
      data: { categoryId: `vis${RUN}`, limit: 50 },
      db,
    })
    expect(staffPage.items.map((item) => item.transactionId)).toEqual([`visOwn${RUN}`])
  })
})

describe('expense history filters and pagination', () => {
  it('applies inclusive dates and combined filters', async () => {
    const ranged = await runListExpenses({
      context: staffContext(STAFF),
      data: { businessDateFrom: '2026-12-01', businessDateTo: '2026-12-02', limit: 50 },
      db,
    })
    expect(ranged.items.map((item) => item.transactionId).sort()).toEqual([`ownPend${RUN}`, `ownRej${RUN}`].sort())

    const combined = await runListExpenses({
      context: staffContext(STAFF),
      data: {
        businessDateFrom: '2026-12-01',
        businessDateTo: '2026-12-04',
        categoryId: `fuel${RUN}`,
        accountId: `bank${RUN}`,
        status: 'posted',
        limit: 50,
      },
      db,
    })
    expect(combined.items.map((item) => item.transactionId)).toEqual([`ownPost${RUN}`])
    expect(combined.items[0]).toMatchObject({
      amountPaise: 2500,
      status: 'posted',
      categorySnapshot: { categoryId: `fuel${RUN}`, name: 'Fuel historical' },
      destination: { accountId: `bank${RUN}`, name: 'Bank historical', ownership: 'agency' },
      paymentMethod: { id: 'methodcash1', name: 'Cash drawer historical' },
      note: 'own posted',
      createdBy: STAFF,
      receiptPresent: true,
    })
    expect(JSON.stringify(combined.items[0])).not.toContain('storagePath')
    expect(JSON.stringify(combined.items[0])).not.toContain(UNSAFE)
    expect(JSON.stringify(combined.items[0])).not.toContain('https://')
  })

  it('returns an empty page and rejects invalid filters, page size, and cursor', async () => {
    const empty = await runListExpenses({
      context: staffContext(STAFF),
      data: { categoryId: 'missingcat', limit: 50 },
      db,
    })
    expect(empty.items).toEqual([])
    expect(empty.hasMore).toBe(false)

    await expect(
      runListExpenses({
        context: staffContext(STAFF),
        data: { businessDateFrom: '2026-12-04', businessDateTo: '2026-12-01' },
        db,
      }),
    ).rejects.toMatchObject({ code: 'invalid-argument', message: 'invalid_date_range' })
    await expect(
      runListExpenses({ context: staffContext(STAFF), data: { businessDateFrom: '04-12-2026' }, db }),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(runListExpenses({ context: staffContext(STAFF), data: { limit: 51 }, db })).rejects.toMatchObject({
      code: 'invalid-argument',
    })
    await expect(runListExpenses({ context: staffContext(STAFF), data: { limit: 0 }, db })).rejects.toMatchObject({
      code: 'invalid-argument',
    })
    await expect(
      runListExpenses({ context: staffContext(STAFF), data: { cursor: 'bad' }, db }),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(
      runListExpenses({ context: staffContext(STAFF), data: { cursor: `otherExp${RUN}` }, db }),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(statusOf(await runListExpenses({ context: staffContext(STAFF), data: { cursor: `otherExp${RUN}` }, db }).catch((error) => error))).toBe(
      'invalid-argument',
    )
    expect(codeOf(await runListExpenses({ context: staffContext(STAFF), data: { cursor: `missing${RUN}aaaa` }, db }).catch((error) => error))).toBe(
      'invalid_cursor',
    )
  })

  it('pages the same business date without skips, duplicates, or other-staff slots', async () => {
    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 5; page += 1) {
      const result = await runListExpenses({
        context: staffContext(STAFF),
        data: { businessDateFrom: '2026-12-03', businessDateTo: '2026-12-03', limit: 1, cursor },
        db,
      })
      if (result.items.length === 0) break
      seen.push(result.items[0].transactionId)
      expect(result.items).toHaveLength(1)
      cursor = result.nextCursor
      if (!result.hasMore) break
    }
    expect(seen).toEqual([`pageC${RUN}`, `pageB${RUN}`, `pageA${RUN}`])
    expect(new Set(seen).size).toBe(3)

    const ownOnly = await runListExpenses({
      context: staffContext(STAFF),
      data: { businessDateFrom: '2026-12-03', businessDateTo: '2026-12-03', limit: 1 },
      db,
    })
    expect(ownOnly.items[0].transactionId).toBe(`pageC${RUN}`)
    expect(ownOnly.items[0].transactionId.startsWith('zzz')).toBe(false)
  })
})

describe('expense detail', () => {
  it('returns pending, posted, and rejected fields without internal receipt data', async () => {
    const pending = await runGetExpense({ context: staffContext(STAFF), data: { transactionId: `ownPend${RUN}` }, db })
    expect(pending).toMatchObject({
      transactionId: `ownPend${RUN}`,
      status: 'pending_approval',
      approval: 'pending',
      businessDate: '2026-12-02',
      timezone: 'Asia/Kolkata',
      amountPaise: 1500,
      categorySnapshot: { name: 'Tea historical' },
      ledgerEntryId: null,
      receiptPresent: true,
      note: 'own pending',
    })
    expect(JSON.stringify(pending)).not.toContain('expense-receipts')
    expect(JSON.stringify(pending)).not.toContain('idem')

    const posted = await runGetExpense({ context: adminContext(), data: { transactionId: `ownPost${RUN}` }, db })
    expect(posted.ledgerEntryId).toBe(`expense_ownPost${RUN}`)
    expect(posted.status).toBe('posted')

    const rejected = await runGetExpense({ context: staffContext(STAFF), data: { transactionId: `ownRej${RUN}` }, db })
    expect(rejected).toMatchObject({
      status: 'rejected',
      approval: 'rejected',
      decisionReason: 'duplicate',
      ledgerEntryId: null,
      receiptPresent: false,
    })
  })

  it('returns a safe last-attempt message and hides the approval request internals', async () => {
    await db.collection('approvalRequests').doc(`ownPend${RUN}`).set({
      transactionId: `ownPend${RUN}`,
      type: 'expense',
      status: 'pending',
      lastAttempt: {
        code: 'insufficient_balance',
        message: 'Destination balance cannot cover this expense.',
        by: ADMIN,
        at: new Date('2026-12-04T06:00:00.000Z'),
        requestHash: 'hidden-hash',
      },
      idempotencyKey: 'hidden-key',
    })
    const pending = await runGetExpense({ context: staffContext(STAFF), data: { transactionId: `ownPend${RUN}` }, db })
    expect(pending.lastAttempt).toEqual({
      code: 'insufficient_balance',
      message: 'Destination balance cannot cover this expense.',
      by: ADMIN,
      at: expect.anything(),
    })
    expect(JSON.stringify(pending.lastAttempt)).not.toContain('hidden-hash')
    expect(JSON.stringify(pending)).not.toContain('hidden-key')
    await db.collection('approvalRequests').doc(`ownPend${RUN}`).delete()
  })

  it('does not change balances or the stored snapshot', async () => {
    const before = await db.collection('transactions').doc(`ownPost${RUN}`).get()
    await runGetExpense({ context: adminContext(), data: { transactionId: `ownPost${RUN}` }, db })
    const after = await db.collection('transactions').doc(`ownPost${RUN}`).get()
    expect(after.data()).toEqual(before.data())
    const sentinel = await db.collection('financialBalances').doc(`sentinel${RUN}`).get()
    expect(sentinel.data()).toMatchObject({ paise: 4242 })
  })
})

describe('expense receipt URL', () => {
  it('signs the stored generation for admin and the owning staff member', async () => {
    const calls: Array<{ storagePath: string; generation: string; nowMs: number }> = []
    const signer = signerFor(calls)
    const staffUrl = await runGetExpenseReceiptUrl({
      context: staffContext(STAFF),
      data: { transactionId: `ownPost${RUN}` },
      db,
      signer,
      nowMs: NOW,
    })
    const adminUrl = await runGetExpenseReceiptUrl({
      context: adminContext(),
      data: { transactionId: `ownPost${RUN}` },
      db,
      signer,
      nowMs: NOW,
    })
    expect(staffUrl.method).toBe('GET')
    expect(staffUrl.expiresAt).toBe(new Date(NOW + EXPENSE_RECEIPT_URL_TTL_MS).toISOString())
    expect(staffUrl.url).toContain(`generation=${UNSAFE}`)
    expect(adminUrl.url).toContain(`generation=${UNSAFE}`)
    expect(calls.map((call) => call.generation)).toEqual([UNSAFE, UNSAFE])
    expect(calls[0].storagePath).toBe(`expense-receipts/${STAFF}/ownPost${RUN}/receipt`)
    const stored = await db.collection('transactions').doc(`ownPost${RUN}`).get()
    expect(JSON.stringify(stored.data())).not.toContain('https://storage.example')
    expect(stored.data()?.financePayload.receipt.generation).toBe(UNSAFE)
  })

  it('fails closed for a missing receipt, a bad path, a bad generation, and a latest-generation URL', async () => {
    await expect(
      runGetExpenseReceiptUrl({
        context: staffContext(STAFF),
        data: { transactionId: `ownRej${RUN}` },
        db,
        nowMs: NOW,
        signer: async () => 'https://storage.example/read?generation=1',
      }),
    ).rejects.toMatchObject({ code: 'not-found' })
    expect(
      codeOf(
        await runGetExpenseReceiptUrl({
          context: staffContext(STAFF),
          data: { transactionId: `ownRej${RUN}` },
          db,
          nowMs: NOW,
        }).catch((error) => error),
      ),
    ).toBe('receipt_missing')

    await db.collection('transactions').doc(`ownPend${RUN}`).update({
      'financePayload.receipt.storagePath': 'other/bucket/object',
    })
    expect(
      codeOf(
        await runGetExpenseReceiptUrl({
          context: staffContext(STAFF),
          data: { transactionId: `ownPend${RUN}` },
          db,
          nowMs: NOW,
          signer: async () => 'https://storage.example/read?generation=101',
        }).catch((error) => error),
      ),
    ).toBe('invalid_receipt_path')

    await db.collection('transactions').doc(`ownPend${RUN}`).update({
      'financePayload.receipt.storagePath': `expense-receipts/${STAFF}/ownPend${RUN}/receipt`,
      'financePayload.receipt.generation': null,
    })
    expect(
      codeOf(
        await runGetExpenseReceiptUrl({
          context: staffContext(STAFF),
          data: { transactionId: `ownPend${RUN}` },
          db,
          nowMs: NOW,
          signer: async () => 'https://storage.example/read?generation=101',
        }).catch((error) => error),
      ),
    ).toBe('receipt_generation_invalid')

    const calls: string[] = []
    await expect(
      runGetExpenseReceiptUrl({
        context: adminContext(),
        data: { transactionId: `ownPost${RUN}` },
        db,
        nowMs: NOW,
        signer: async (request) => {
          calls.push(request.generation)
          return 'https://storage.example/read?generation=1'
        },
      }),
    ).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toEqual([UNSAFE])
    expect(
      codeOf(
        await runGetExpenseReceiptUrl({
          context: adminContext(),
          data: { transactionId: `otherExp${RUN}` },
          db,
          nowMs: NOW,
          signer: async () => {
            throw new Error('storage write')
          },
        }).catch((error) => error),
      ),
    ).toBe('receipt_sign_failed')
    const other = await db.collection('transactions').doc(`otherExp${RUN}`).get()
    expect(other.data()?.financePayload.receipt.generation).toBe('202')
    const sentinel = await db.collection('financialBalances').doc(`sentinel${RUN}`).get()
    expect(sentinel.data()).toMatchObject({ paise: 4242 })
  })
})
