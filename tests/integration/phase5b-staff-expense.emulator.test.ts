/**
 * @vitest-environment node
 *
 * Stage 5B Step 5 — staff pending expense creation.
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
  createStaffPendingExpense,
  type CreateExpenseResult,
} from '../../functions/src/finance/create-expense'
import {
  createExpenseReceiptStoreFromBucket,
  type ExpenseReceiptBucket,
} from '../../functions/src/finance/expense-receipt'

const FIRESTORE_PORT = '8492'
const BANNED = new Set(['8081', '9099', '5001', '8382', '9298', '5003', '8491', '9391', '5101', '9199'])
if (BANNED.has(FIRESTORE_PORT)) throw new Error(`Refusing banned port ${FIRESTORE_PORT}`)

const RUN = `e5${Date.now().toString(36)}`
const STAFF = 'staff-step5-yes'
const OTHER = 'staff-step5-other'
const ADMIN = 'adminStep5User'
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
    note: 'Tea for the counter',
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

async function submit(
  label: string,
  overrides: Record<string, unknown> = {},
  options?: {
    actorUid?: string
    store?: ExpenseReceiptBucket
    abort?: 'before_writes' | 'after_schedule'
  },
): Promise<CreateExpenseResult> {
  return createStaffPendingExpense({
    actorUid: options?.actorUid ?? STAFF,
    data: request(label, overrides) as never,
    today: TODAY,
    db,
    store: options?.store ? createExpenseReceiptStoreFromBucket(options.store) : undefined,
    abort: options?.abort,
  })
}

describe('Stage 5B Step 5 staff pending expense', () => {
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
    await db.collection('users').doc('staff-step5-no').set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': false },
    })
    await db.collection('users').doc(STAFF).set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': true },
    })
    await db.collection('users').doc(OTHER).set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': true },
    })
    await db.doc('obligations/exp5_sentinel').set({ marker: RUN, amountPaise: 10 })
    await db.doc('inventoryStock/exp5_sentinel').set({ marker: RUN, quantity: 1 })
    await db.doc('supplierPayables/exp5_sentinel').set({ marker: RUN, amountPaise: 20 })
    await db.doc('ownerLoans/exp5_sentinel').set({ marker: RUN, amountPaise: 30 })
  })

  afterAll(async () => {
    const restore = async (docPath: string, data: DocumentData | null) => {
      if (data) await db.doc(docPath).set(data)
      else await db.doc(docPath).delete()
    }
    await restore('settings/agency', saved.settings)
    await restore('financialOpeningGate/default', saved.gate)
    await restore('financePublication/current', saved.publication)
    await db.doc('obligations/exp5_sentinel').delete()
    await db.doc('inventoryStock/exp5_sentinel').delete()
    await db.doc('supplierPayables/exp5_sentinel').delete()
    await db.doc('ownerLoans/exp5_sentinel').delete()
    await deleteApp(app)
  })

  beforeEach(async () => {
    await db.doc('settings/agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: '2020-01-01',
      expenseCategories: [
        { id: CATEGORY, name: 'Tea', active: true },
        { id: `${CATEGORY}off`, name: 'Old tea', active: false },
      ],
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

  it('authorizes staff with permission as pending and still posts for an admin', async () => {
    await expect(authorizeCreateExpense({} as never)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      authorizeCreateExpense({ auth: { uid: 'staff-step5-no', token: { role: 'staff' } } } as never),
    ).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(
      authorizeCreateExpense({ auth: { uid: STAFF, token: { role: 'staff' } } } as never),
    ).resolves.toEqual({ actorUid: STAFF, mode: 'pending' })
    await expect(
      authorizeCreateExpense({ auth: { uid: ADMIN, token: { role: 'admin' } } } as never),
    ).resolves.toEqual({ actorUid: ADMIN, mode: 'post' })

    const pending = await submit('auth')
    expect(pending).toMatchObject({ reused: false, status: 'pending_approval', amountPaise: 2500, accountId: ACCOUNT })

    const posted = request('adminpost')
    const admin = await createAdminExpense({ actorUid: ADMIN, data: posted, today: TODAY, db })
    expect(admin).toMatchObject({ reused: false, status: 'posted', amountPaise: 2500 })
    expect((await db.collection('approvalRequests').doc(posted.transactionId).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').doc(`expense_${posted.transactionId}`).get()).exists).toBe(true)
  })

  it('writes a pending expense, approval request, audit, and idempotency record without moving money', async () => {
    const body = request('plain')
    const result = await createStaffPendingExpense({ actorUid: STAFF, data: body, today: TODAY, db })
    expect(result.status).toBe('pending_approval')
    const expense = (await db.collection('transactions').doc(body.transactionId).get()).data()
    expect(expense).toMatchObject({
      type: 'expense',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: TODAY,
      timezone: 'Asia/Kolkata',
      recordScope: 'operational',
      createdBy: STAFF,
      categorySnapshot: { categoryId: CATEGORY, name: 'Tea' },
      amountsPaise: { amountPaise: 2500 },
    })
    expect(expense?.financePayload).toMatchObject({
      accountId: ACCOUNT,
      destinationName: 'Cash drawer',
      destinationOwnership: 'agency',
      paymentMethodId: METHOD,
      paymentMethodName: 'Cash',
      categoryId: CATEGORY,
      categoryName: 'Tea',
      note: 'Tea for the counter',
      receipt: null,
      ledgerEntryId: null,
    })
    const approval = (await db.collection('approvalRequests').doc(body.transactionId).get()).data()
    expect(approval).toMatchObject({
      type: 'expense',
      status: 'pending',
      submittedBy: STAFF,
      businessDate: TODAY,
      amountPaise: 2500,
      summary: 'Tea · Cash drawer · 2500 paise',
      customerId: null,
      lastAttempt: null,
    })
    expect((await db.collection('financialLedger').doc(`expense_${body.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').where('transactionId', '==', body.transactionId).get()).size).toBe(0)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
    const idem = (await db.collection('idempotencyRecords').doc(body.idempotencyKey).get()).data()
    expect(idem).toMatchObject({
      actorUid: STAFF,
      transactionId: body.transactionId,
      receiptPath: null,
      receiptGeneration: null,
    })
    const audits = await db.collection('auditLogs').where('transactionId', '==', body.transactionId).get()
    expect(audits.docs.map((doc) => doc.data().action)).toEqual(['finance.expense_submitted'])
    expect((await db.doc('obligations/exp5_sentinel').get()).data()).toMatchObject({ marker: RUN, amountPaise: 10 })
    expect((await db.doc('inventoryStock/exp5_sentinel').get()).data()).toMatchObject({ marker: RUN, quantity: 1 })
    expect((await db.doc('supplierPayables/exp5_sentinel').get()).data()).toMatchObject({ marker: RUN, amountPaise: 20 })
    expect((await db.doc('ownerLoans/exp5_sentinel').get()).data()).toMatchObject({ marker: RUN, amountPaise: 30 })

    await db.collection('financialBalances').doc(`${ACCOUNT}held`).set({
      balancePaise: 4000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    const held = await submit('held', { accountId: `${ACCOUNT}held`, amountPaise: 1000 })
    expect(held.status).toBe('pending_approval')
    const heldExpense = (await db.collection('transactions').doc(held.transactionId).get()).data()
    expect(heldExpense?.financePayload.destinationOwnership).toBe('third_party_held')
    expect(heldExpense?.financePayload.destinationName).toBe('Held drawer')
    expect((await db.collection('financialBalances').doc(`${ACCOUNT}held`).get()).data()?.balancePaise).toBe(4000)
    expect((await db.collection('financialLedger').doc(`expense_${held.transactionId}`).get()).exists).toBe(false)
  })

  it('submits when the balance is too low or the destination needs reconciliation', async () => {
    await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 100 })
    const low = await submit('lowbal', { amountPaise: 2500 })
    expect(low.status).toBe('pending_approval')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(100)
    expect((await db.collection('financialLedger').doc(`expense_${low.transactionId}`).get()).exists).toBe(false)

    await db.collection('financialBalances').doc(ACCOUNT).update({
      balancePaise: 10_000,
      needsReconciliation: true,
      reconciliationReason: 'count',
    })
    const recon = await submit('recon')
    expect(recon.status).toBe('pending_approval')
    const balance = (await db.collection('financialBalances').doc(ACCOUNT).get()).data()
    expect(balance?.balancePaise).toBe(10_000)
    expect(balance?.needsReconciliation).toBe(true)

    await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 100, needsReconciliation: false })
    await expectCode(
      createAdminExpense({ actorUid: ADMIN, data: request('adminshort'), today: TODAY, db }),
      'insufficient_balance',
    )
    await db.collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: true, balancePaise: 10_000 })
    await expectCode(
      createAdminExpense({ actorUid: ADMIN, data: request('adminrecon'), today: TODAY, db }),
      'needs_reconciliation',
    )
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
  })

  it('keeps the exact receipt generation on the pending expense and idempotency record', async () => {
    const body = request('receipt')
    const receiptPath = `expense-receipts/${STAFF}/${body.transactionId}/receipt`
    const store = receiptStore({ generation: '9007199254740993' })
    const result = await createStaffPendingExpense({
      actorUid: STAFF,
      data: { ...body, receiptPath },
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(store),
    })
    expect(result.reused).toBe(false)
    expect(store.reads).toEqual(['9007199254740993'])
    expect(store.deletes).toEqual([])
    const expense = (await db.collection('transactions').doc(body.transactionId).get()).data()
    expect(expense?.financePayload.receipt.generation).toBe('9007199254740993')
    expect(expense?.financePayload.receipt.storagePath).toBe(receiptPath)
    expect(expense?.financePayload.ledgerEntryId).toBeNull()
    const idem = (await db.collection('idempotencyRecords').doc(body.idempotencyKey).get()).data()
    expect(idem?.receiptPath).toBe(receiptPath)
    expect(idem?.receiptGeneration).toBe('9007199254740993')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)

    const replayStore = receiptStore({ generation: '9007199254740993' })
    const replay = await createStaffPendingExpense({
      actorUid: STAFF,
      data: { ...body, receiptPath },
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(replayStore),
    })
    expect(replay.reused).toBe(true)
    expect(replay.status).toBe('pending_approval')
    expect(replayStore.deletes).toEqual([])
    const audits = await db.collection('auditLogs').where('transactionId', '==', body.transactionId).get()
    expect(audits.size).toBe(1)
    expect((await db.collection('approvalRequests').doc(body.transactionId).get()).data()?.status).toBe('pending')
  })

  it('rejects a bad receipt before the transaction and does not delete after a later validation failure', async () => {
    const bad = request('badsig')
    const badPath = `expense-receipts/${STAFF}/${bad.transactionId}/receipt`
    const badStore = receiptStore({ header: Uint8Array.from([0x00, 0x11, 0x22]) })
    await expectCode(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...bad, receiptPath: badPath },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(badStore),
      }),
      'invalid_signature',
    )
    expect(badStore.deletes).toEqual(['11'])
    expect((await db.collection('transactions').doc(bad.transactionId).get()).exists).toBe(false)
    expect((await db.collection('approvalRequests').doc(bad.transactionId).get()).exists).toBe(false)

    const wrong = request('wrongpath')
    const wrongStore = receiptStore({})
    await expectCode(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...wrong, receiptPath: `expense-receipts/${OTHER}/${wrong.transactionId}/receipt` },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(wrongStore),
      }),
      'invalid_receipt_path',
    )
    expect(wrongStore.deletes).toEqual([])
    expect(wrongStore.reads).toEqual([])

    const unread = request('unread')
    const unreadStore = receiptStore({ header: 'fail' })
    await expectCode(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...unread, receiptPath: `expense-receipts/${STAFF}/${unread.transactionId}/receipt` },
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
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...later, receiptPath: `expense-receipts/${STAFF}/${later.transactionId}/receipt` },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(laterStore),
      }),
      'category_inactive',
    )
    expect(laterStore.deletes).toEqual([])
    expect((await db.collection('transactions').doc(later.transactionId).get()).exists).toBe(false)
  })

  it('replays the same request and rejects a changed payload or another actor', async () => {
    const body = request('replay')
    const first = await createStaffPendingExpense({ actorUid: STAFF, data: body, today: TODAY, db })
    const second = await createStaffPendingExpense({ actorUid: STAFF, data: body, today: TODAY, db })
    expect(first.reused).toBe(false)
    expect(second).toMatchObject({ reused: true, status: 'pending_approval', transactionId: body.transactionId })
    expect((await db.collection('auditLogs').where('transactionId', '==', body.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)

    await expectCode(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...body, amountPaise: 2600 },
        today: TODAY,
        db,
      }),
      'idempotency_conflict',
    )
    await expectCode(
      createStaffPendingExpense({ actorUid: OTHER, data: body, today: TODAY, db }),
      'idempotency_actor_mismatch',
    )
    expect((await db.collection('approvalRequests').where('transactionId', '==', body.transactionId).get()).size).toBe(1)
  })

  it('creates one pending expense when two identical submissions race', async () => {
    const body = request('race')
    const results = await Promise.all([
      createStaffPendingExpense({ actorUid: STAFF, data: body, today: TODAY, db }),
      createStaffPendingExpense({ actorUid: STAFF, data: body, today: TODAY, db }),
    ])
    expect(results.map((item) => item.reused).sort()).toEqual([false, true])
    expect((await db.collection('transactions').where('idempotencyKey', '==', body.idempotencyKey).get()).size).toBe(1)
    expect((await db.collection('approvalRequests').doc(body.transactionId).get()).data()?.status).toBe('pending')
    expect((await db.collection('auditLogs').where('transactionId', '==', body.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialLedger').where('transactionId', '==', body.transactionId).get()).size).toBe(0)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
  })

  it('rejects unpublished opening, bad dates, inactive records, ownership, and a pointer mismatch', async () => {
    await db.doc('financialOpeningGate/default').set({ state: 'not_opened' })
    await expectCode(submit('gate'), 'opening_not_published')
    await db.doc('financialOpeningGate/default').set({ state: 'published' })
    await expectCode(submit('future', { businessDate: '2099-01-01' }), 'business_date_future')
    await expectCode(submit('past', { businessDate: '2019-01-01' }), 'business_date_before_opening')
    await expectCode(submit('nocat', { categoryId: 'missing_category_01' }), 'category_missing')
    await expectCode(submit('offcat', { categoryId: `${CATEGORY}off` }), 'category_inactive')
    await expectCode(submit('nomethod', { paymentMethodId: 'missing_method_0001' }), 'payment_method_missing')
    await expectCode(submit('offmethod', { paymentMethodId: `${METHOD}off` }), 'payment_method_inactive')
    await expectCode(submit('noacct', { accountId: 'missing_account_0001' }), 'destination_missing')
    await expectCode(submit('offacct', { accountId: `${ACCOUNT}off` }), 'destination_inactive')
    await expectCode(submit('portal', { accountId: `${ACCOUNT}portal` }), 'ownership_not_allowed')
    await expectCode(submit('none', { accountId: `${ACCOUNT}none` }), 'ownership_missing')
    await expectCode(submit('bank', { accountId: `${ACCOUNT}bank`, paymentMethodId: METHOD }), 'incompatible_destination')
    await db.collection('financialBalances').doc(ACCOUNT).delete()
    await expectCode(submit('nobalance'), 'balance_missing')
    await db.collection('financialBalances').doc(ACCOUNT).set({
      balancePaise: 10_000,
      publishedSessionId: 'other_session',
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    await expectCode(submit('pointer'), 'publication_mismatch')
    await db.doc('settings/agency').set(
      {
        financialOpeningDate: '2020-01-01',
        expenseCategories: [{ id: CATEGORY, name: 'Tea', active: true }],
        paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
        receivingAccounts: [{ id: ACCOUNT, name: 'Odd', kind: 'cash', active: true, ownership: 'owner_private' }],
      },
      { merge: true },
    )
    await db.collection('financialBalances').doc(ACCOUNT).update({ publishedSessionId: SESSION })
    await expectCode(submit('odd'), 'ownership_missing')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
  })

  it('rolls back a staff transaction without deleting a verified receipt', async () => {
    const before = request('abort1')
    const beforePath = `expense-receipts/${STAFF}/${before.transactionId}/receipt`
    const beforeStore = receiptStore({ generation: '44' })
    await expect(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...before, receiptPath: beforePath },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(beforeStore),
        abort: 'before_writes',
      }),
    ).rejects.toThrow(/test_abort_before_writes/)
    expect(beforeStore.deletes).toEqual([])
    expect((await db.collection('transactions').doc(before.transactionId).get()).exists).toBe(false)
    expect((await db.collection('approvalRequests').doc(before.transactionId).get()).exists).toBe(false)

    const after = request('abort2')
    const afterPath = `expense-receipts/${STAFF}/${after.transactionId}/receipt`
    const afterStore = receiptStore({ generation: '44' })
    await expect(
      createStaffPendingExpense({
        actorUid: STAFF,
        data: { ...after, receiptPath: afterPath },
        today: TODAY,
        db,
        store: createExpenseReceiptStoreFromBucket(afterStore),
        abort: 'after_schedule',
      }),
    ).rejects.toThrow(/test_abort_after_schedule/)
    expect(afterStore.deletes).toEqual([])
    expect(afterStore.reads).toEqual(['44'])
    expect((await db.collection('transactions').doc(after.transactionId).get()).exists).toBe(false)
    expect((await db.collection('approvalRequests').doc(after.transactionId).get()).exists).toBe(false)
    expect((await db.collection('idempotencyRecords').doc(after.idempotencyKey).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
  })
})
