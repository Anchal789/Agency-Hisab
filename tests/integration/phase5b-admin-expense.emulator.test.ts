/**
 * @vitest-environment node
 *
 * Stage 5B Step 4 — Admin expense posting.
 * Uses the already running isolated Firestore emulator on 8492.
 * Does not call the functions emulator, the default emulator, or production.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DocumentData, Firestore } from 'firebase-admin/firestore'

const requireFromFunctions = createRequire(path.resolve(process.cwd(), 'functions/package.json'))
const { initializeApp, deleteApp } = requireFromFunctions('firebase-admin/app') as {
  initializeApp: (options: { projectId: string }) => unknown
  deleteApp: (app: unknown) => Promise<void>
}
const { getFirestore } = requireFromFunctions('firebase-admin/firestore') as {
  getFirestore: () => Firestore
}
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import {
  authorizeCreateExpense,
  createAdminExpense,
  type CreateExpenseResult,
} from '../../functions/src/finance/create-expense'
import {
  createExpenseReceiptStoreFromBucket,
  type ExpenseReceiptBucket,
} from '../../functions/src/finance/expense-receipt'

const FIRESTORE_PORT = '8492'
const BANNED = new Set(['8081', '9099', '5001', '8382', '9298', '5003', '8491', '9391', '5101', '9199'])
if (BANNED.has(FIRESTORE_PORT)) throw new Error(`Refusing banned port ${FIRESTORE_PORT}`)

const RUN = `e4${Date.now().toString(36)}`
const ACTOR = 'adminStep4User'
const OTHER = 'otherStep4User'
const ACCOUNT = `acct${RUN}`.slice(0, 40)
const METHOD = `method${RUN}`.slice(0, 40)
const CATEGORY = `cat${RUN}`.slice(0, 40)
const SESSION = `sess${RUN}`
const GENERATION = `gen${RUN}`
const TODAY = todayHisabBusinessDate()
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00])
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])

let app: unknown
let db: Firestore
let saved: {
  settings: DocumentData | null
  gate: DocumentData | null
  publication: DocumentData | null
}

let sequence = 0

function ids(label: string) {
  sequence += 1
  const body = `${label}${sequence}${RUN}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 48)
  return {
    idempotencyKey: `idem${body}`,
    transactionId: `txn${body}`,
  }
}

function request(label: string, overrides: Record<string, unknown> = {}) {
  return {
    ...ids(label),
    accountId: ACCOUNT,
    paymentMethodId: METHOD,
    categoryId: CATEGORY,
    amountPaise: 2500,
    businessDate: TODAY,
    note: 'Tea',
    receiptPath: null,
    ...overrides,
  }
}

function codeOf(error: unknown): string | null {
  const details = (error as { details?: { code?: string } }).details
  return typeof details?.code === 'string' ? details.code : null
}

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise
  } catch (error) {
    expect(codeOf(error)).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

function receiptStore(input: {
  generation?: string
  contentType?: string
  header?: Uint8Array | 'fail'
  sizeBytes?: number
}): ExpenseReceiptBucket & { reads: string[]; deletes: string[] } {
  const reads: string[] = []
  const deletes: string[] = []
  const generation = input.generation ?? '11'
  return {
    reads,
    deletes,
    async stat() {
      return {
        contentType: input.contentType ?? 'image/jpeg',
        sizeBytes: input.sizeBytes ?? (input.header === 'fail' ? JPEG.byteLength : (input.header ?? JPEG).byteLength),
        generation,
      }
    },
    async readHeader(_path, requested) {
      reads.push(requested)
      if (requested !== generation) return PDF
      if (input.header === 'fail') throw new Error('pinned generation missing')
      return input.header ?? JPEG
    },
    async deleteGeneration(_path, requested) {
      if (requested !== generation) throw new Error(`unpinned delete ${requested}`)
      deletes.push(requested)
    },
  }
}

async function post(label: string, overrides: Record<string, unknown> = {}, options?: {
  actorUid?: string
  store?: ExpenseReceiptBucket
  abort?: 'before_writes' | 'after_schedule'
}): Promise<CreateExpenseResult> {
  return createAdminExpense({
    actorUid: options?.actorUid ?? ACTOR,
    data: request(label, overrides) as never,
    today: TODAY,
    db,
    store: options?.store ? createExpenseReceiptStoreFromBucket(options.store) : undefined,
    abort: options?.abort,
  })
}

describe('Stage 5B Step 4 admin expense posting', () => {
  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    app = initializeApp({ projectId: 'hisab-9d3e4' })
    db = getFirestore(app)
    const settings = await db.doc('settings/agency').get()
    const gate = await db.doc('financialOpeningGate/default').get()
    const publication = await db.doc('financePublication/current').get()
    saved = {
      settings: settings.exists ? settings.data() ?? null : null,
      gate: gate.exists ? gate.data() ?? null : null,
      publication: publication.exists ? publication.data() ?? null : null,
    }
    await db.collection('users').doc('staff-step4-no').set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': false },
    })
    await db.collection('users').doc('staff-step4-yes').set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': true },
    })
    await db.doc('obligations/exp4_sentinel').set({ marker: RUN, amountPaise: 10 })
    await db.doc('inventoryStock/exp4_sentinel').set({ marker: RUN, quantity: 1 })
  })

  afterAll(async () => {
    const restore = async (path: string, data: DocumentData | null) => {
      if (data) await db.doc(path).set(data)
      else await db.doc(path).delete()
    }
    await restore('settings/agency', saved.settings)
    await restore('financialOpeningGate/default', saved.gate)
    await restore('financePublication/current', saved.publication)
    await db.doc('obligations/exp4_sentinel').delete()
    await db.doc('inventoryStock/exp4_sentinel').delete()
    await deleteApp(app)
  })

  beforeEach(async () => {
    await db.doc('settings/agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: '2020-01-01',
      expenseCategories: [{ id: CATEGORY, name: 'Tea', active: true }, { id: `${CATEGORY}off`, name: 'Old tea', active: false }],
      paymentMethods: [
        { id: METHOD, name: 'Cash', kind: 'cash', active: true },
        { id: `${METHOD}off`, name: 'Old cash', kind: 'cash', active: false },
        { id: `${METHOD}bank`, name: 'Bank', kind: 'bank', active: true },
      ],
      receivingAccounts: [
        { id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'agency' },
        { id: `${ACCOUNT}held`, name: 'Held drawer', kind: 'cash', active: true, ownership: 'third_party_held' },
        { id: `${ACCOUNT}off`, name: 'Closed drawer', kind: 'cash', active: false, ownership: 'agency' },
        { id: `${ACCOUNT}portal`, name: 'Portal', kind: 'cash', active: true, ownership: 'portal' },
        { id: `${ACCOUNT}none`, name: 'No owner', kind: 'cash', active: true },
        { id: `${ACCOUNT}bank`, name: 'Bank', kind: 'bank', active: true, ownership: 'agency' },
      ],
    })
    await db.doc('financialOpeningGate/default').set({ state: 'published', mutationEpoch: 1 })
    await db.doc('financePublication/current').set({
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
    })
    await db.collection('financialBalances').doc(ACCOUNT).set({
      balancePaise: 10_000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
  })

  it('posts an admin expense without a receipt', async () => {
    const body = request('plain')
    const result = await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    expect(result).toMatchObject({ reused: false, status: 'posted', amountPaise: 2500, accountId: ACCOUNT })
    const expense = (await db.collection('transactions').doc(body.transactionId).get()).data()
    expect(expense).toMatchObject({
      type: 'expense',
      status: 'posted',
      approval: null,
      timezone: 'Asia/Kolkata',
      recordScope: 'operational',
      createdBy: ACTOR,
      categorySnapshot: { categoryId: CATEGORY, name: 'Tea' },
    })
    expect(expense?.financePayload.ledgerEntryId).toBe(`expense_${body.transactionId}`)
    expect(expense?.financePayload.receipt).toBeNull()
    expect(expense?.financePayload.destinationOwnership).toBe('agency')
    const ledger = await db.collection('financialLedger').doc(`expense_${body.transactionId}`).get()
    expect(ledger.data()).toMatchObject({
      entryClass: 'expense',
      direction: 'debit',
      amountPaise: 2500,
      accountId: ACCOUNT,
      recordScope: 'operational',
    })
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    const idem = (await db.collection('idempotencyRecords').doc(body.idempotencyKey).get()).data()
    expect(idem).toMatchObject({ actorUid: ACTOR, transactionId: body.transactionId, receiptPath: null, receiptGeneration: null })
    const audits = await db.collection('auditLogs').where('transactionId', '==', body.transactionId).get()
    expect(audits.docs.map((doc) => doc.data().action)).toEqual(['finance.expense_posted'])
    expect((await db.doc('obligations/exp4_sentinel').get()).data()).toMatchObject({ marker: RUN, amountPaise: 10 })
    expect((await db.doc('inventoryStock/exp4_sentinel').get()).data()).toMatchObject({ marker: RUN, quantity: 1 })
  })

  it('posts against a third-party-held destination', async () => {
    await db.collection('financialBalances').doc(`${ACCOUNT}held`).set({
      balancePaise: 4000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    const body = request('held', { accountId: `${ACCOUNT}held`, amountPaise: 1000 })
    const result = await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    expect(result.accountId).toBe(`${ACCOUNT}held`)
    const expense = (await db.collection('transactions').doc(body.transactionId).get()).data()
    expect(expense?.financePayload.destinationOwnership).toBe('third_party_held')
    expect((await db.collection('financialBalances').doc(`${ACCOUNT}held`).get()).data()?.balancePaise).toBe(3000)
  })

  it('posts an admin expense with the verified receipt generation', async () => {
    const body = request('receipt')
    const path = `expense-receipts/${ACTOR}/${body.transactionId}/receipt`
    const store = receiptStore({ generation: '9007199254740993' })
    const posted = await createAdminExpense({
      actorUid: ACTOR,
      data: { ...body, receiptPath: path },
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(store),
    })
    expect(posted.reused).toBe(false)
    expect(store.reads).toEqual(['9007199254740993'])
    expect(store.deletes).toEqual([])
    const expense = (await db.collection('transactions').doc(body.transactionId).get()).data()
    expect(expense?.financePayload.receipt.generation).toBe('9007199254740993')
    expect(expense?.financePayload.receipt.storagePath).toBe(path)
    expect(expense?.financePayload.receipt.contentType).toBe('image/jpeg')
    const idem = (await db.collection('idempotencyRecords').doc(body.idempotencyKey).get()).data()
    expect(idem?.receiptPath).toBe(path)
    expect(idem?.receiptGeneration).toBe('9007199254740993')
  })

  it('replays the same request once and does not post again', async () => {
    const body = request('replay')
    const first = await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    const second = await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    expect(first.reused).toBe(false)
    expect(second).toMatchObject({ reused: true, transactionId: body.transactionId })
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    const ledger = await db.collection('financialLedger').where('transactionId', '==', body.transactionId).get()
    expect(ledger.size).toBe(1)
  })

  it('rejects the same key with a different amount', async () => {
    const body = request('conflict')
    await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    await expectCode(createAdminExpense({ actorUid: ACTOR, data: { ...body, amountPaise: 2600 }, today: TODAY, db }), 'idempotency_conflict')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
  })

  it('rejects another actor using the same key', async () => {
    const body = request('actor')
    await createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db })
    await expectCode(createAdminExpense({ actorUid: OTHER, data: body, today: TODAY, db }), 'idempotency_actor_mismatch')
  })

  it('keeps one expense when two identical requests run together', async () => {
    const body = request('race')
    const [left, right] = await Promise.all([
      createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db }),
      createAdminExpense({ actorUid: ACTOR, data: body, today: TODAY, db }),
    ])
    expect([left.reused, right.reused].sort()).toEqual([false, true])
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    expect((await db.collection('financialLedger').where('transactionId', '==', body.transactionId).get()).size).toBe(1)
  })

  it('lets only one of two expenses spend the same balance', async () => {
    await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 2500 })
    const first = request('low1')
    const second = request('low2')
    const results = await Promise.allSettled([
      createAdminExpense({ actorUid: ACTOR, data: first, today: TODAY, db }),
      createAdminExpense({ actorUid: ACTOR, data: second, today: TODAY, db }),
    ])
    const fulfilled = results.filter((item) => item.status === 'fulfilled')
    const rejected = results.filter((item) => item.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(codeOf((rejected[0] as PromiseRejectedResult).reason)).toBe('insufficient_balance')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(0)
  })

  it('rejects signed-out and staff without permission, and authorizes staff as pending', async () => {
    await expect(authorizeCreateExpense({} as never)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      authorizeCreateExpense({ auth: { uid: 'staff-step4-no', token: { role: 'staff' } } } as never),
    ).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(
      authorizeCreateExpense({ auth: { uid: 'staff-step4-yes', token: { role: 'staff' } } } as never),
    ).resolves.toEqual({ actorUid: 'staff-step4-yes', mode: 'pending' })
  })

  it('rejects an unpublished opening and an invalid business date', async () => {
    await db.doc('financialOpeningGate/default').set({ state: 'not_opened' })
    await expectCode(post('gate'), 'opening_not_published')
    await db.doc('financialOpeningGate/default').set({ state: 'published' })
    await expectCode(post('future', { businessDate: '2099-01-01' }), 'business_date_future')
    await expectCode(post('past', { businessDate: '2019-01-01' }), 'business_date_before_opening')
  })

  it('rejects inactive or missing category, method, and destination', async () => {
    await expectCode(post('nocat', { categoryId: 'missing_category_01' }), 'category_missing')
    await expectCode(post('offcat', { categoryId: `${CATEGORY}off` }), 'category_inactive')
    await expectCode(post('nomethod', { paymentMethodId: 'missing_method_0001' }), 'payment_method_missing')
    await expectCode(post('offmethod', { paymentMethodId: `${METHOD}off` }), 'payment_method_inactive')
    await expectCode(post('noacct', { accountId: 'missing_account_0001' }), 'destination_missing')
    await expectCode(post('offacct', { accountId: `${ACCOUNT}off` }), 'destination_inactive')
  })

  it('rejects portal, missing ownership, an unknown ownership string, and an incompatible method', async () => {
    await expectCode(post('portal', { accountId: `${ACCOUNT}portal` }), 'ownership_not_allowed')
    await expectCode(post('none', { accountId: `${ACCOUNT}none` }), 'ownership_missing')
    await expectCode(post('bank', { accountId: `${ACCOUNT}bank`, paymentMethodId: METHOD }), 'incompatible_destination')
    await db.doc('settings/agency').set({
      financialOpeningDate: '2020-01-01',
      expenseCategories: [{ id: CATEGORY, name: 'Tea', active: true }],
      paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
      receivingAccounts: [{ id: ACCOUNT, name: 'Odd', kind: 'cash', active: true, ownership: 'owner_private' }],
    }, { merge: true })
    await expectCode(post('odd'), 'ownership_missing')
  })

  it('rejects a publication mismatch, reconciliation, and insufficient balance', async () => {
    await db.collection('financialBalances').doc(ACCOUNT).update({ publishedSessionId: 'other_session' })
    await expectCode(post('pointer'), 'publication_mismatch')
    await db.collection('financialBalances').doc(ACCOUNT).update({
      publishedSessionId: SESSION,
      needsReconciliation: true,
    })
    await expectCode(post('recon'), 'needs_reconciliation')
    await db.collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: false, balancePaise: 100 })
    await expectCode(post('short'), 'insufficient_balance')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(100)
  })

  it('rejects a bad receipt without posting and does not delete after a later validation failure', async () => {
    const bad = request('badsig')
    const badPath = `expense-receipts/${ACTOR}/${bad.transactionId}/receipt`
    const badStore = receiptStore({ header: Uint8Array.from([0x00, 0x11, 0x22]) })
    await expectCode(
      createAdminExpense({
        actorUid: ACTOR,
        data: { ...bad, receiptPath: badPath },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(badStore),
      }),
      'invalid_signature',
    )
    expect(badStore.deletes).toEqual(['11'])
    expect((await db.collection('transactions').doc(bad.transactionId).get()).exists).toBe(false)

    const wrong = request('wrongpath')
    await expectCode(
      createAdminExpense({
        actorUid: ACTOR,
        data: { ...wrong, receiptPath: `expense-receipts/${OTHER}/${wrong.transactionId}/receipt` },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(receiptStore({})),
      }),
      'invalid_receipt_path',
    )

    const unread = request('unread')
    const unreadStore = receiptStore({ header: 'fail' })
    await expectCode(
      createAdminExpense({
        actorUid: ACTOR,
        data: { ...unread, receiptPath: `expense-receipts/${ACTOR}/${unread.transactionId}/receipt` },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(unreadStore),
      }),
      'storage_read_failed',
    )
    expect(unreadStore.deletes).toEqual([])
    expect(unreadStore.reads).toEqual(['11'])

    const later = request('later')
    const laterStore = receiptStore({ generation: '11' })
    await db.doc('settings/agency').update({
      expenseCategories: [{ id: CATEGORY, name: 'Tea', active: false }],
    })
    await expectCode(
      createAdminExpense({
        actorUid: ACTOR,
        data: { ...later, receiptPath: `expense-receipts/${ACTOR}/${later.transactionId}/receipt` },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(laterStore),
      }),
      'category_inactive',
    )
    expect(laterStore.deletes).toEqual([])
    expect((await db.collection('transactions').doc(later.transactionId).get()).exists).toBe(false)
  })

  it('rolls back when a write is aborted inside the transaction', async () => {
    const before = request('abort1')
    await expect(createAdminExpense({ actorUid: ACTOR, data: before, today: TODAY, db, abort: 'before_writes' })).rejects.toThrow(/test_abort_before_writes/)
    expect((await db.collection('transactions').doc(before.transactionId).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').doc(`expense_${before.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)

    const after = request('abort2')
    await expect(createAdminExpense({ actorUid: ACTOR, data: after, today: TODAY, db, abort: 'after_schedule' })).rejects.toThrow(/test_abort_after_schedule/)
    expect((await db.collection('transactions').doc(after.transactionId).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').doc(`expense_${after.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('idempotencyRecords').doc(after.idempotencyKey).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
  })

  it('keeps the receipt generation on an idempotent replay', async () => {
    const body = request('repreceipt')
    const path = `expense-receipts/${ACTOR}/${body.transactionId}/receipt`
    const store = receiptStore({ generation: '44' })
    const data = { ...body, receiptPath: path }
    await createAdminExpense({ actorUid: ACTOR, data, today: TODAY, db, store: createExpenseReceiptStoreFromBucket(store) })
    const replayStore = receiptStore({ generation: '44' })
    const replay = await createAdminExpense({
      actorUid: ACTOR,
      data,
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(replayStore),
    })
    expect(replay.reused).toBe(true)
    expect(replayStore.reads).toEqual(['44'])
    expect(replayStore.deletes).toEqual([])
    expect((await db.collection('financialLedger').where('transactionId', '==', body.transactionId).get()).size).toBe(1)
    expect((await db.collection('idempotencyRecords').doc(body.idempotencyKey).get()).data()?.receiptGeneration).toBe('44')
  })
})
