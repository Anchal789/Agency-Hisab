/**
 * @vitest-environment node
 *
 * Stage 5B Step 6 — Admin approval and rejection of staff expenses.
 * Uses the already running isolated Firestore emulator on 8492.
 * Does not call the functions emulator, the default emulator, or production.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DocumentData, Firestore } from 'firebase-admin/firestore'
import { rejectFinancialTransactionSchema } from '../../shared/schemas/finance-customer-payments'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import {
  authorizeApproveFinancialTransaction,
  runApproveFinancialTransaction,
} from '../../functions/src/finance/approve-financial-transaction'
import {
  authorizeRejectFinancialTransaction,
  runRejectFinancialTransaction,
} from '../../functions/src/finance/reject-financial-transaction'
import { createStaffPendingExpense } from '../../functions/src/finance/create-expense'
import {
  createExpenseReceiptStoreFromBucket,
  type ExpenseReceiptBucket,
} from '../../functions/src/finance/expense-receipt'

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

const RUN = `e6${Date.now().toString(36)}`
const STAFF = 'staff-step6-yes'
const ADMIN = 'adminStep6User'
const OTHER = 'adminStep6Other'
const ACCOUNT = `acct${RUN}`.slice(0, 40)
const METHOD = `method${RUN}`.slice(0, 40)
const CATEGORY = `cat${RUN}`.slice(0, 40)
const SESSION = `sess${RUN}`
const GENERATION = `gen${RUN}`
const TODAY = todayHisabBusinessDate()
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00])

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
  const body = `${label}${sequence}${RUN}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)
  return {
    idempotencyKey: `idem${body}`,
    transactionId: `txn${body}`,
    approvalKey: `aprv${body}`,
    rejectKey: `rejc${body}`,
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

function receiptStore(generation: string): ExpenseReceiptBucket & { reads: string[]; deletes: string[] } {
  const reads: string[] = []
  const deletes: string[] = []
  return {
    reads,
    deletes,
    async stat() {
      return { contentType: 'image/jpeg', sizeBytes: JPEG.byteLength, generation }
    },
    async readHeader(_path, requested) {
      reads.push(requested)
      if (requested !== generation) return Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])
      return JPEG
    },
    async deleteGeneration(_path, requested) {
      if (requested !== generation) throw new Error(`unpinned delete ${requested}`)
      deletes.push(requested)
    },
  }
}

async function seedAgency() {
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
}

async function pending(label: string, overrides: Record<string, unknown> = {}) {
  const row = ids(label)
  const data = {
    idempotencyKey: row.idempotencyKey,
    transactionId: row.transactionId,
    accountId: ACCOUNT,
    paymentMethodId: METHOD,
    categoryId: CATEGORY,
    amountPaise: 2500,
    businessDate: TODAY,
    note: 'Counter tea',
    receiptPath: null,
    ...overrides,
  }
  await createStaffPendingExpense({ actorUid: STAFF, data, today: TODAY, db })
  return row
}

function approve(transactionId: string, idempotencyKey: string, actorUid = ADMIN, note: string | null = 'Approved') {
  return runApproveFinancialTransaction({
    actorUid,
    data: { idempotencyKey, transactionId, note },
    db,
    today: TODAY,
  })
}

function reject(transactionId: string, idempotencyKey: string, reason = 'Not an agency expense', actorUid = ADMIN) {
  return runRejectFinancialTransaction({
    actorUid,
    data: { idempotencyKey, transactionId, reason },
    db,
  })
}

describe('Stage 5B Step 6 expense approval and rejection', () => {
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
    await db.collection('users').doc('staff-step6-no').set({
      status: 'active',
      role: 'staff',
      permissions: { 'payments.create': false, 'expenses.create': false },
    })
    await db.collection('users').doc('staff-step6-pay').set({
      status: 'active',
      role: 'staff',
      permissions: { 'payments.create': true },
    })
    await db.collection('users').doc(STAFF).set({
      status: 'active',
      role: 'staff',
      permissions: { 'expenses.create': true },
    })
    await db.doc('obligations/exp6_sentinel').set({ marker: RUN, amountPaise: 10 })
    await db.doc('inventoryStock/exp6_sentinel').set({ marker: RUN, quantity: 1 })
    await db.doc('supplierPayables/exp6_sentinel').set({ marker: RUN, amountPaise: 20 })
    await db.doc('ownerLoans/exp6_sentinel').set({ marker: RUN, amountPaise: 30 })
  })

  afterAll(async () => {
    const restore = async (docPath: string, data: DocumentData | null) => {
      if (data) await db.doc(docPath).set(data)
      else await db.doc(docPath).delete()
    }
    await restore('settings/agency', saved.settings)
    await restore('financialOpeningGate/default', saved.gate)
    await restore('financePublication/current', saved.publication)
    await db.doc('obligations/exp6_sentinel').delete()
    await db.doc('inventoryStock/exp6_sentinel').delete()
    await db.doc('supplierPayables/exp6_sentinel').delete()
    await db.doc('ownerLoans/exp6_sentinel').delete()
    await deleteApp(app)
  })

  beforeEach(seedAgency)

  it('allows only an admin to approve or reject', async () => {
    await expect(authorizeApproveFinancialTransaction({} as never)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(authorizeRejectFinancialTransaction({} as never)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(
      authorizeApproveFinancialTransaction({ auth: { uid: 'staff-step6-no', token: { role: 'staff' } } } as never),
    ).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(
      authorizeRejectFinancialTransaction({ auth: { uid: 'staff-step6-pay', token: { role: 'staff' } } } as never),
    ).rejects.toMatchObject({ code: 'permission-denied', details: { code: 'admin_required' } })
    await expect(
      authorizeApproveFinancialTransaction({ auth: { uid: ADMIN, token: { role: 'admin' } } } as never),
    ).resolves.toBe(ADMIN)
    await expect(
      authorizeRejectFinancialTransaction({ auth: { uid: ADMIN, token: { role: 'admin' } } } as never),
    ).resolves.toBe(ADMIN)
  })

  it('posts one expense, one debit, and one balance deduction, and keeps the receipt generation', async () => {
    const row = ids('post')
    const receiptPath = `expense-receipts/${STAFF}/${row.transactionId}/receipt`
    const store = receiptStore('9007199254740993')
    await createStaffPendingExpense({
      actorUid: STAFF,
      data: {
        idempotencyKey: row.idempotencyKey,
        transactionId: row.transactionId,
        accountId: ACCOUNT,
        paymentMethodId: METHOD,
        categoryId: CATEGORY,
        amountPaise: 2500,
        businessDate: TODAY,
        note: 'Counter tea',
        receiptPath,
      },
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(store),
    })
    const result = await approve(row.transactionId, row.approvalKey, ADMIN, 'Pay the tea')
    expect(result).toMatchObject({
      ok: true,
      reused: false,
      status: 'posted',
      type: 'expense',
      amountPaise: 2500,
      destinationAccountId: ACCOUNT,
    })
    const expense = (await db.collection('transactions').doc(row.transactionId).get()).data()
    expect(expense).toMatchObject({
      status: 'posted',
      approval: 'approved',
      decidedBy: ADMIN,
      decisionReason: 'Pay the tea',
      categorySnapshot: { categoryId: CATEGORY, name: 'Tea' },
    })
    expect(expense?.financePayload.ledgerEntryId).toBe(`expense_${row.transactionId}`)
    expect(expense?.financePayload.destinationName).toBe('Cash drawer')
    expect(expense?.financePayload.paymentMethodName).toBe('Cash')
    expect(expense?.financePayload.receipt.generation).toBe('9007199254740993')
    expect(expense?.financePayload.receipt.storagePath).toBe(receiptPath)
    const approval = (await db.collection('approvalRequests').doc(row.transactionId).get()).data()
    expect(approval).toMatchObject({
      type: 'expense',
      status: 'approved',
      decision: 'approved',
      decidedBy: ADMIN,
      reason: 'Pay the tea',
      lastAttempt: null,
    })
    const ledger = (await db.collection('financialLedger').doc(`expense_${row.transactionId}`).get()).data()
    expect(ledger).toMatchObject({
      entryClass: 'expense',
      direction: 'debit',
      amountPaise: 2500,
      accountId: ACCOUNT,
      businessDate: TODAY,
      recordScope: 'operational',
    })
    expect((await db.collection('financialLedger').where('transactionId', '==', row.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    const audits = await db.collection('auditLogs').where('transactionId', '==', row.transactionId).get()
    expect(audits.docs.map((doc) => doc.data().action).sort()).toEqual([
      'finance.expense_submitted',
      'finance.financial_transaction_approved',
    ])
    expect((await db.collection('idempotencyRecords').doc(row.approvalKey).get()).data()?.state).toBe('posted')
    expect(store.deletes).toEqual([])
    expect((await db.doc('obligations/exp6_sentinel').get()).data()).toMatchObject({ amountPaise: 10 })
    expect((await db.doc('inventoryStock/exp6_sentinel').get()).data()).toMatchObject({ quantity: 1 })
    expect((await db.doc('supplierPayables/exp6_sentinel').get()).data()).toMatchObject({ amountPaise: 20 })
    expect((await db.doc('ownerLoans/exp6_sentinel').get()).data()).toMatchObject({ amountPaise: 30 })
  })

  it('reuses one approval and rejects a different note or another actor', async () => {
    const row = await pending('replay')
    const first = await approve(row.transactionId, row.approvalKey)
    const second = await approve(row.transactionId, row.approvalKey)
    expect(first.reused).toBe(false)
    expect(second.reused).toBe(true)
    expect((await db.collection('financialLedger').where('transactionId', '==', row.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    await expectCode(approve(row.transactionId, row.approvalKey, ADMIN, 'Different note'), 'idempotency_conflict')
    await expectCode(approve(row.transactionId, row.approvalKey, OTHER), 'permission_denied')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
  })

  it('lets only one of two concurrent approvals post', async () => {
    const row = await pending('race')
    const results = await Promise.all([
      approve(row.transactionId, row.approvalKey),
      approve(row.transactionId, row.approvalKey),
    ])
    expect(results.map((item) => item.reused).sort()).toEqual([false, true])
    expect((await db.collection('financialLedger').where('transactionId', '==', row.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
    expect((await db.collection('transactions').doc(row.transactionId).get()).data()?.status).toBe('posted')
  })

  it('keeps a failed approval pending and posts on a corrected retry with the same key', async () => {
    const row = await pending('retry')
    await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 100 })
    await expectCode(approve(row.transactionId, row.approvalKey), 'insufficient_balance')
    expect((await db.collection('transactions').doc(row.transactionId).get()).data()?.status).toBe('pending_approval')
    expect((await db.collection('approvalRequests').doc(row.transactionId).get()).data()?.status).toBe('pending')
    expect((await db.collection('approvalRequests').doc(row.transactionId).get()).data()?.lastAttempt.code).toBe(
      'insufficient_balance',
    )
    expect((await db.collection('financialLedger').doc(`expense_${row.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(100)
    expect((await db.collection('idempotencyRecords').doc(row.approvalKey).get()).data()?.state).toBe('validation_failed')

    await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 10_000 })
    const posted = await approve(row.transactionId, row.approvalKey)
    expect(posted.reused).toBe(false)
    expect((await db.collection('transactions').doc(row.transactionId).get()).data()?.status).toBe('posted')
    expect((await db.collection('approvalRequests').doc(row.transactionId).get()).data()?.lastAttempt).toBeNull()
    expect((await db.collection('financialLedger').where('transactionId', '==', row.transactionId).get()).size).toBe(1)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(7500)
  })

  it('rejects approval when the live expense or request is not approvable', async () => {
    await expectCode(approve(`missing${RUN}`.slice(0, 40), `aprvmissing${RUN}`.slice(0, 40)), 'transaction_not_found')
    expect((await db.collection('idempotencyRecords').doc(`aprvmissing${RUN}`.slice(0, 40)).get()).exists).toBe(false)

    const missingApproval = await pending('noapr')
    await db.collection('approvalRequests').doc(missingApproval.transactionId).delete()
    await expectCode(approve(missingApproval.transactionId, missingApproval.approvalKey), 'approval_request_missing')
    expect((await db.collection('transactions').doc(missingApproval.transactionId).get()).data()?.status).toBe(
      'pending_approval',
    )
    expect((await db.collection('idempotencyRecords').doc(missingApproval.approvalKey).get()).exists).toBe(false)

    const wrongType = await pending('wrongtype')
    await db.collection('approvalRequests').doc(wrongType.transactionId).update({ type: 'customer_payment' })
    await expectCode(approve(wrongType.transactionId, wrongType.approvalKey), 'approval_request_mismatch')
    expect((await db.collection('transactions').doc(wrongType.transactionId).get()).data()?.status).toBe('pending_approval')

    const mismatched = await pending('mismatch')
    await db.collection('approvalRequests').doc(mismatched.transactionId).update({ transactionId: 'other_txn_0001' })
    await expectCode(approve(mismatched.transactionId, mismatched.approvalKey), 'approval_request_mismatch')

    const posted = await pending('already')
    await approve(posted.transactionId, posted.approvalKey)
    const again = await approve(posted.transactionId, `aprvagain${posted.transactionId}`.slice(0, 80))
    expect(again.reused).toBe(true)
    expect((await db.collection('financialLedger').where('transactionId', '==', posted.transactionId).get()).size).toBe(1)

    const rejected = await pending('wasrej')
    await reject(rejected.transactionId, rejected.rejectKey)
    await expectCode(approve(rejected.transactionId, rejected.approvalKey), 'transaction_terminal')
    expect((await db.collection('financialLedger').doc(`expense_${rejected.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('transactions').doc(rejected.transactionId).get()).data()?.status).toBe('rejected')
  })

  it('stores lastAttempt and does not post when live validation fails', async () => {
    async function fails(label: string, prepare: (transactionId: string) => Promise<void>, code: string) {
      await seedAgency()
      const row = await pending(label)
      await prepare(row.transactionId)
      const balanceBefore = (await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise
      await expectCode(approve(row.transactionId, row.approvalKey), code)
      expect((await db.collection('transactions').doc(row.transactionId).get()).data()?.status).toBe('pending_approval')
      expect((await db.collection('approvalRequests').doc(row.transactionId).get()).data()).toMatchObject({
        status: 'pending',
        lastAttempt: { code },
      })
      expect((await db.collection('financialLedger').doc(`expense_${row.transactionId}`).get()).exists).toBe(false)
      expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(balanceBefore)
    }

    const dated = async (transactionId: string, businessDate: string) => {
      await db.collection('transactions').doc(transactionId).update({ businessDate })
      await db.collection('approvalRequests').doc(transactionId).update({ businessDate })
    }

    await fails('gate', async () => {
      await db.doc('financialOpeningGate/default').set({ state: 'not_opened' })
    }, 'opening_not_published')
    await fails('future', async (transactionId) => dated(transactionId, '2099-01-01'), 'business_date_future')
    await fails('past', async (transactionId) => dated(transactionId, '2019-01-01'), 'business_date_before_opening')
    await fails('baddate', async (transactionId) => dated(transactionId, 'not-a-date'), 'business_date_invalid')
    await fails('badcat', async () => {
      await db.doc('settings/agency').update({
        expenseCategories: [{ id: `${CATEGORY}off`, name: 'Old tea', active: false }],
      })
    }, 'category_missing')
    await fails('offcat', async () => {
      await db.doc('settings/agency').update({
        expenseCategories: [{ id: CATEGORY, name: 'Tea', active: false }],
      })
    }, 'category_inactive')
    await fails('nomethod', async () => {
      await db.doc('settings/agency').update({
        paymentMethods: [{ id: `${METHOD}gone`, name: 'Other', kind: 'cash', active: true }],
      })
    }, 'payment_method_missing')
    await fails('offmethod', async () => {
      await db.doc('settings/agency').update({
        paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: false }],
      })
    }, 'payment_method_inactive')
    await fails('nodest', async () => {
      await db.doc('settings/agency').update({
        receivingAccounts: [{ id: `${ACCOUNT}gone`, name: 'Other', kind: 'cash', active: true, ownership: 'agency' }],
      })
    }, 'destination_missing')
    await fails('offdest', async () => {
      await db.doc('settings/agency').update({
        receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: false, ownership: 'agency' }],
      })
    }, 'destination_inactive')
    await fails('portal', async () => {
      await db.doc('settings/agency').update({
        receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'portal' }],
      })
    }, 'ownership_not_allowed')
    await fails('none', async () => {
      await db.doc('settings/agency').update({
        receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true }],
      })
    }, 'ownership_missing')
    await fails('odd', async () => {
      await db.doc('settings/agency').update({
        receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'owner_private' }],
      })
    }, 'ownership_missing')
    await fails('bank', async () => {
      await db.doc('settings/agency').update({
        paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
        receivingAccounts: [{ id: ACCOUNT, name: 'Bank', kind: 'bank', active: true, ownership: 'agency' }],
      })
    }, 'incompatible_destination')
    await fails('pointer', async () => {
      await db.collection('financialBalances').doc(ACCOUNT).update({ publishedSessionId: 'other_session' })
    }, 'publication_mismatch')
    await fails('recon', async () => {
      await db.collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: true })
    }, 'needs_reconciliation')
    await fails('short', async () => {
      await db.collection('financialBalances').doc(ACCOUNT).update({ balancePaise: 100 })
    }, 'insufficient_balance')
  })

  it('rejects a pending expense without a ledger entry, balance change, or receipt delete', async () => {
    expect(rejectFinancialTransactionSchema.safeParse({
      idempotencyKey: 'idem_reason_01',
      transactionId: 'txn_reason_01',
      reason: 'no',
    }).success).toBe(false)

    const row = ids('reject')
    const receiptPath = `expense-receipts/${STAFF}/${row.transactionId}/receipt`
    const store = receiptStore('44')
    await createStaffPendingExpense({
      actorUid: STAFF,
      data: {
        idempotencyKey: row.idempotencyKey,
        transactionId: row.transactionId,
        accountId: ACCOUNT,
        paymentMethodId: METHOD,
        categoryId: CATEGORY,
        amountPaise: 2500,
        businessDate: TODAY,
        note: 'Counter tea',
        receiptPath,
      },
      today: TODAY,
      db,
      store: createExpenseReceiptStoreFromBucket(store),
    })
    const result = await reject(row.transactionId, row.rejectKey, 'Duplicate tea claim')
    expect(result).toMatchObject({ ok: true, reused: false, status: 'rejected', reason: 'Duplicate tea claim' })
    const expense = (await db.collection('transactions').doc(row.transactionId).get()).data()
    expect(expense).toMatchObject({
      status: 'rejected',
      approval: 'rejected',
      decidedBy: ADMIN,
      decisionReason: 'Duplicate tea claim',
    })
    expect(expense?.financePayload.receipt.generation).toBe('44')
    expect(expense?.financePayload.ledgerEntryId).toBeNull()
    expect((await db.collection('approvalRequests').doc(row.transactionId).get()).data()).toMatchObject({
      status: 'rejected',
      decision: 'rejected',
      reason: 'Duplicate tea claim',
      lastAttempt: null,
    })
    expect((await db.collection('financialLedger').doc(`expense_${row.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(10_000)
    expect(store.deletes).toEqual([])
    const again = await reject(row.transactionId, row.rejectKey, 'Duplicate tea claim')
    expect(again.reused).toBe(true)
    expect(again.reason).toBe('Duplicate tea claim')
    await expectCode(reject(row.transactionId, row.rejectKey, 'A second reason'), 'idempotency_conflict')
    const alias = await reject(row.transactionId, `rejcalt${row.transactionId}`.slice(0, 80), 'A second reason')
    expect(alias).toMatchObject({ reused: true, status: 'rejected', reason: 'Duplicate tea claim' })
    expect((await db.collection('auditLogs').where('transactionId', '==', row.transactionId).where('action', '==', 'finance.financial_transaction_rejected').get()).size).toBe(1)
    await expectCode(approve(row.transactionId, row.approvalKey), 'transaction_terminal')

    const posted = await pending('noreject')
    await approve(posted.transactionId, posted.approvalKey)
    const balance = (await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise
    await expectCode(reject(posted.transactionId, posted.rejectKey), 'transaction_terminal')
    expect((await db.collection('transactions').doc(posted.transactionId).get()).data()?.status).toBe('posted')
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(balance)
    expect((await db.collection('financialLedger').where('transactionId', '==', posted.transactionId).get()).size).toBe(1)
  })

  it('allows only one final decision when approval and rejection race', async () => {
    const row = await pending('decide')
    const results = await Promise.allSettled([
      approve(row.transactionId, row.approvalKey),
      reject(row.transactionId, row.rejectKey),
    ])
    const expense = (await db.collection('transactions').doc(row.transactionId).get()).data()
    const ledgerCount = (await db.collection('financialLedger').where('transactionId', '==', row.transactionId).get()).size
    const balance = (await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise
    expect(['posted', 'rejected']).toContain(expense?.status)
    if (expense?.status === 'posted') {
      expect(ledgerCount).toBe(1)
      expect(balance).toBe(7500)
      expect(results.some((item) => item.status === 'fulfilled' && item.value.status === 'posted')).toBe(true)
    } else {
      expect(ledgerCount).toBe(0)
      expect(balance).toBe(10_000)
      expect(expense?.approval).toBe('rejected')
    }
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
  })
})
