/**
 * @vitest-environment node
 *
 * Step 6 correction: expense stays approvable, and Stage 5A list/detail omit it.
 * Uses the already running isolated Firestore emulator on 8492.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { DocumentData, Firestore, Timestamp } from 'firebase-admin/firestore'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import { runApproveFinancialTransaction } from '../../functions/src/finance/approve-financial-transaction'
import { runRejectFinancialTransaction } from '../../functions/src/finance/reject-financial-transaction'
import { createStaffPendingExpense } from '../../functions/src/finance/create-expense'
import {
  runGetPendingFinancialApproval,
  runListPendingFinancialApprovals,
} from '../../functions/src/finance/list-pending-financial-approvals'

const requireFromFunctions = createRequire(path.resolve(process.cwd(), 'functions/package.json'))
const { initializeApp, deleteApp } = requireFromFunctions('firebase-admin/app') as {
  initializeApp: (options: { projectId: string }) => unknown
  deleteApp: (app: unknown) => Promise<void>
}
const { getFirestore, Timestamp: TimestampClass } = requireFromFunctions('firebase-admin/firestore') as {
  getFirestore: () => Firestore
  Timestamp: { fromDate: (date: Date) => Timestamp }
}

const FIRESTORE_PORT = '8492'
const BANNED = new Set(['8081', '9099', '5001', '8382', '9298', '5003', '8491', '9391', '5101', '9199'])
if (BANNED.has(FIRESTORE_PORT)) throw new Error(`Refusing banned port ${FIRESTORE_PORT}`)

const RUN = `r6${Date.now().toString(36)}`
const STAFF = 'staff-step6-read'
const ADMIN = 'adminStep6Read'
const ACCOUNT = `acct${RUN}`.slice(0, 40)
const METHOD = `method${RUN}`.slice(0, 40)
const CATEGORY = `cat${RUN}`.slice(0, 40)
const SESSION = `sess${RUN}`
const GENERATION = `gen${RUN}`
const TODAY = todayHisabBusinessDate()
const NEWEST = TimestampClass.fromDate(new Date('2099-06-01T00:00:00.000Z'))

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
  return { idempotencyKey: `idem${body}`, transactionId: `txn${body}`, approvalKey: `aprv${body}`, rejectKey: `rejc${body}` }
}

function codeOf(error: unknown): string | null {
  const details = (error as { details?: { code?: string } }).details
  return typeof details?.code === 'string' ? details.code : null
}

async function seedAgency() {
  await db.doc('settings/agency').set({
    name: 'Miragpur Indane Gas Agency',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    financialOpeningDate: '2020-01-01',
    expenseCategories: [{ id: CATEGORY, name: 'Tea', active: true }],
    paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
    receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'agency' }],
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

describe('Stage 5B approval read boundary', () => {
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
  })

  afterAll(async () => {
    const restore = async (docPath: string, data: DocumentData | null) => {
      if (data) await db.doc(docPath).set(data)
      else await db.doc(docPath).delete()
    }
    await restore('settings/agency', saved.settings)
    await restore('financialOpeningGate/default', saved.gate)
    await restore('financePublication/current', saved.publication)
    await deleteApp(app)
  })

  beforeEach(seedAgency)

  it('still lets an admin approve or reject a pending expense', async () => {
    const approved = ids('ok')
    await createStaffPendingExpense({
      actorUid: STAFF,
      data: {
        idempotencyKey: approved.idempotencyKey,
        transactionId: approved.transactionId,
        accountId: ACCOUNT,
        paymentMethodId: METHOD,
        categoryId: CATEGORY,
        amountPaise: 1000,
        businessDate: TODAY,
        note: null,
        receiptPath: null,
      },
      today: TODAY,
      db,
    })
    const posted = await runApproveFinancialTransaction({
      actorUid: ADMIN,
      data: { idempotencyKey: approved.approvalKey, transactionId: approved.transactionId, note: null },
      db,
      today: TODAY,
    })
    expect(posted).toMatchObject({ status: 'posted', type: 'expense', reused: false, amountPaise: 1000 })
    expect((await db.collection('financialLedger').doc(`expense_${approved.transactionId}`).get()).exists).toBe(true)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(9000)

    const rejected = ids('no')
    await createStaffPendingExpense({
      actorUid: STAFF,
      data: {
        idempotencyKey: rejected.idempotencyKey,
        transactionId: rejected.transactionId,
        accountId: ACCOUNT,
        paymentMethodId: METHOD,
        categoryId: CATEGORY,
        amountPaise: 1000,
        businessDate: TODAY,
        note: null,
        receiptPath: null,
      },
      today: TODAY,
      db,
    })
    const result = await runRejectFinancialTransaction({
      actorUid: ADMIN,
      data: { idempotencyKey: rejected.rejectKey, transactionId: rejected.transactionId, reason: 'Not this one' },
      db,
    })
    expect(result).toMatchObject({ status: 'rejected', reused: false })
    expect((await db.collection('financialLedger').doc(`expense_${rejected.transactionId}`).get()).exists).toBe(false)
    expect((await db.collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise).toBe(9000)
  })

  it('omits expenses from the Stage 5A list and refuses the customer-shaped detail', async () => {
    const paymentId = `txnpay${RUN}`.slice(0, 40)
    const creditId = `txncrd${RUN}`.slice(0, 40)
    const expenseId = `txnexp${RUN}`.slice(0, 40)
    await db.collection('transactions').doc(paymentId).set({
      type: 'customer_payment',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: TODAY,
      customerKind: 'registered',
      customerId: 'cust_read_rama',
      customerSnapshot: { displayName: 'Rama', consumerNumber: 'C-1' },
      amountsPaise: { amountPaise: 500 },
      financePayload: { note: 'Rent', reference: 'R1', paymentMethodName: 'Cash', destinationName: 'Drawer' },
    })
    await db.collection('approvalRequests').doc(paymentId).set({
      transactionId: paymentId,
      type: 'customer_payment',
      status: 'pending',
      submittedBy: STAFF,
      submittedAt: NEWEST,
      businessDate: TODAY,
      customerId: 'cust_read_rama',
      customerName: 'Rama',
      amountPaise: 500,
      summary: 'Rama',
      lastAttempt: null,
    })
    await db.collection('transactions').doc(creditId).set({
      type: 'customer_credit_application',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: TODAY,
      customerKind: 'registered',
      customerId: 'cust_read_sita',
      customerSnapshot: { displayName: 'Sita', consumerNumber: 'C-2' },
      amountsPaise: { amountPaise: 300 },
      financePayload: { totalPaise: 300 },
    })
    await db.collection('approvalRequests').doc(creditId).set({
      transactionId: creditId,
      type: 'customer_credit_application',
      status: 'pending',
      submittedBy: STAFF,
      submittedAt: NEWEST,
      businessDate: TODAY,
      customerId: 'cust_read_sita',
      customerName: 'Sita',
      amountPaise: 300,
      summary: 'Sita',
      lastAttempt: null,
    })
    await db.collection('transactions').doc(expenseId).set({
      type: 'expense',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: TODAY,
      amountsPaise: { amountPaise: 2500 },
      categorySnapshot: { categoryId: CATEGORY, name: 'Tea' },
      financePayload: { accountId: ACCOUNT, note: 'Tea', ledgerEntryId: null },
    })
    await db.collection('approvalRequests').doc(expenseId).set({
      transactionId: expenseId,
      type: 'expense',
      status: 'pending',
      submittedBy: STAFF,
      submittedAt: NEWEST,
      businessDate: TODAY,
      customerId: null,
      amountPaise: 2500,
      summary: 'Tea',
      lastAttempt: null,
    })

    const list = await runListPendingFinancialApprovals({ limit: 50, cursor: null, db })
    const types = list.items.map((item) => item.type)
    expect(list.items.map((item) => item.transactionId)).toEqual(expect.arrayContaining([paymentId, creditId]))
    expect(list.items.map((item) => item.transactionId)).not.toContain(expenseId)
    expect(types).not.toContain('expense')

    const payment = await runGetPendingFinancialApproval({ transactionId: paymentId, db })
    expect(payment.transaction.type).toBe('customer_payment')
    expect(payment.transaction.customerKind).toBe('registered')
    expect(payment.transaction.customerSnapshot.displayName).toBe('Rama')
    expect(payment.approval.type).toBe('customer_payment')

    const credit = await runGetPendingFinancialApproval({ transactionId: creditId, db })
    expect(credit.transaction.type).toBe('customer_credit_application')
    expect(credit.transaction.customerSnapshot.displayName).toBe('Sita')

    await expect(runGetPendingFinancialApproval({ transactionId: expenseId, db })).rejects.toMatchObject({
      code: 'failed-precondition',
      details: { code: 'unsupported_type' },
    })
    expect(codeOf(await runGetPendingFinancialApproval({ transactionId: expenseId, db }).catch((error) => error))).toBe(
      'unsupported_type',
    )
  })

  it('does not let newer expenses take payment or credit page slots', async () => {
    // Each run starts after the latest stored submittedAt. Date.now() modulo
    // wrapped, so an older payment could sort ahead of the current run.
    const newest = await db.collection('approvalRequests').orderBy('submittedAt', 'desc').limit(1).get()
    const newestAt = newest.docs[0]?.get('submittedAt')
    const floor = newestAt && typeof newestAt.toMillis === 'function' ? newestAt.toMillis() : Date.UTC(2300, 0, 1)
    const paymentCAt = floor + 1_000
    const creditBAt = floor + 2_000
    const paymentAAt = floor + 3_000
    const expenseIds: string[] = []
    for (let index = 0; index < 25; index += 1) {
      const transactionId = `txnxslot${index}${RUN}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)
      expenseIds.push(transactionId)
      await db.collection('approvalRequests').doc(transactionId).set({
        transactionId,
        type: 'expense',
        status: 'pending',
        submittedBy: STAFF,
        submittedAt: TimestampClass.fromDate(new Date(paymentAAt + (index + 1) * 1_000)),
        businessDate: TODAY,
        customerId: null,
        amountPaise: 100,
        summary: 'Expense',
        lastAttempt: null,
      })
    }
    const paymentA = `txnpaga${RUN}`.slice(0, 40)
    const creditB = `txncrdb${RUN}`.slice(0, 40)
    const paymentC = `txnpagc${RUN}`.slice(0, 40)
    const rows = [
      { id: paymentA, type: 'customer_payment', at: paymentAAt, name: 'A' },
      { id: creditB, type: 'customer_credit_application', at: creditBAt, name: 'B' },
      { id: paymentC, type: 'customer_payment', at: paymentCAt, name: 'C' },
    ]
    for (const row of rows) {
      await db.collection('approvalRequests').doc(row.id).set({
        transactionId: row.id,
        type: row.type,
        status: 'pending',
        submittedBy: STAFF,
        submittedAt: TimestampClass.fromDate(new Date(row.at)),
        businessDate: TODAY,
        customerId: 'cust_slot',
        customerName: row.name,
        amountPaise: 100,
        summary: row.name,
        lastAttempt: null,
      })
    }

    const first = await runListPendingFinancialApprovals({ limit: 2, cursor: null, db })
    expect(first.items.map((item) => item.transactionId)).toEqual([paymentA, creditB])
    expect(first.items.map((item) => item.type)).toEqual(['customer_payment', 'customer_credit_application'])
    expect(first.hasMore).toBe(true)
    expect(first.nextCursor).toBe(creditB)
    expect(first.items.every((item) => !expenseIds.includes(item.transactionId))).toBe(true)

    const second = await runListPendingFinancialApprovals({ limit: 2, cursor: first.nextCursor, db })
    expect(second.items[0]?.transactionId).toBe(paymentC)
    expect(second.items.map((item) => item.type)).not.toContain('expense')

    const onlyFirst = await runListPendingFinancialApprovals({ limit: 1, cursor: null, db })
    expect(onlyFirst.items.map((item) => item.transactionId)).toEqual([paymentA])
    const onlySecond = await runListPendingFinancialApprovals({ limit: 1, cursor: onlyFirst.nextCursor, db })
    expect(onlySecond.items.map((item) => item.transactionId)).toEqual([creditB])
  })
})
