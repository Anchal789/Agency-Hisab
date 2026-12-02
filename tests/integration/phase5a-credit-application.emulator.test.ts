/**
 * @vitest-environment node
 *
 * Stage 5A Step 4 — customer credit application (Admin post, staff pending, approve/reject).
 * Isolated emulator only: auth 9391, firestore 8491, functions 5101.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import {
  creditApplicationId,
  customerCreditObligationId,
  customerPaymentLedgerId,
} from '../../shared/models/customer-payments'

const FIRESTORE_PORT = '8491'
const AUTH_PORT = '9391'
const FUNCTIONS_PORT = '5101'
const BANNED_PORTS = new Set(['8081', '9099', '5001', '8382', '9298', '5003'])
for (const port of [FIRESTORE_PORT, AUTH_PORT, FUNCTIONS_PORT]) {
  if (BANNED_PORTS.has(port)) throw new Error(`Refusing banned emulator port ${port}`)
}

const PROJECT_ID = 'hisab-9d3e4'
const AUTH_HOST = `127.0.0.1:${AUTH_PORT}`
const FUNCTIONS_HOST = `127.0.0.1:${FUNCTIONS_PORT}`
const SESSION = 'sess_5a_step4'
const GENERATION = 'gen_5a_step4'
const METHOD = 'method_cash_5a4'
const ACCOUNT = 'acct_cash_5a4'
const CUSTOMER = 'cust_step4_sita'
const CUSTOMER_B = 'cust_step4_gita'

type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; status: string; code: string | null }

function uuid(): string {
  return crypto.randomUUID()
}

describe('Stage 5A Step 4 customer credit application (isolated emulator)', () => {
  let app: App
  let adminToken = ''
  let staffPayViewToken = ''
  let staffPayOnlyToken = ''
  let staffDeniedToken = ''
  let today = ''
  const createdDocPaths: Array<{ collection: string; id: string }> = []

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5a-step4-${Date.now()}`)
    const db = getFirestore(app)
    const auth = getAuth(app)
    today = todayHisabBusinessDate()

    async function ensureUser(
      email: string,
      password: string,
      role: 'admin' | 'staff',
      permissions: Record<string, boolean> = {},
    ) {
      let user
      try {
        user = await auth.getUserByEmail(email)
      } catch {
        user = await auth.createUser({ email, password })
      }
      await auth.setCustomUserClaims(user.uid, { role })
      if (role === 'staff') {
        await db.collection('users').doc(user.uid).set({
          status: 'active',
          role,
          permissions,
        })
      }
      return user.uid
    }

    await ensureUser('admin.5a.step4@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.payview.5a.step4@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': true,
    })
    await ensureUser('staff.payonly.5a.step4@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': false,
    })
    await ensureUser('staff.none.5a.step4@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': false,
      'customers.view': false,
    })

    adminToken = await signIn('admin.5a.step4@users.hisab.internal', 'Admin@123')
    staffPayViewToken = await signIn('staff.payview.5a.step4@users.hisab.internal', 'Staff@123')
    staffPayOnlyToken = await signIn('staff.payonly.5a.step4@users.hisab.internal', 'Staff@123')
    staffDeniedToken = await signIn('staff.none.5a.step4@users.hisab.internal', 'Staff@123')

    await db.collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: today,
      paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
      receivingAccounts: [{ id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'agency' }],
    })
    await db.doc('financialOpeningGate/default').set({ state: 'published', mutationEpoch: 1 })
    await db.doc('financePublication/current').set({
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
    })
    await db.collection('financialBalances').doc(ACCOUNT).set({
      balancePaise: 500_000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    await db.collection('customers').doc(CUSTOMER).set({
      status: 'active',
      displayName: 'Sita Step4',
      consumerNumber: 'C-5A4',
    })
    await db.collection('customers').doc(CUSTOMER_B).set({
      status: 'active',
      displayName: 'Gita Step4',
      consumerNumber: 'C-5A4B',
    })
  })

  afterAll(async () => {
    const db = getFirestore(app)
    for (const path of createdDocPaths) {
      await db.collection(path.collection).doc(path.id).delete().catch(() => undefined)
    }
    if (getApps().some((item) => item.name === app?.name)) await deleteApp(app)
  })

  function db() {
    return getFirestore(app)
  }

  function track(collection: string, id: string) {
    createdDocPaths.push({ collection, id })
  }

  async function balance(): Promise<number> {
    return Number((await db().collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise ?? 0)
  }

  async function putMoney(id: string, outstanding: number, customerId = CUSTOMER, extra: Record<string, unknown> = {}) {
    track('obligations', id)
    await db()
      .collection('obligations')
      .doc(id)
      .set({
        kind: 'money',
        status: 'open',
        customerId,
        customerKind: 'registered',
        customerName: customerId === CUSTOMER ? 'Sita Step4' : 'Gita Step4',
        source: 'godown_sale',
        businessDate: today,
        originalAmountPaise: outstanding,
        settledAmountPaise: 0,
        outstandingAmountPaise: outstanding,
        recordScope: 'operational',
        openingSessionId: null,
        openingGenerationId: null,
        createdBy: 'seed',
        updatedBy: 'seed',
        ...extra,
      })
  }

  async function putCredit(customerId: string, outstanding: number, settled = 0) {
    const id = customerCreditObligationId(customerId)
    track('obligations', id)
    await db()
      .collection('obligations')
      .doc(id)
      .set({
        kind: 'customer_credit',
        customerId,
        customerKind: 'registered',
        customerName: customerId === CUSTOMER ? 'Sita Step4' : 'Gita Step4',
        status: outstanding === 0 ? 'settled' : 'open',
        source: 'customer_overpayment',
        businessDate: today,
        originalAmountPaise: outstanding + settled,
        settledAmountPaise: settled,
        outstandingAmountPaise: outstanding,
        recordScope: 'operational',
        openingSessionId: null,
        openingGenerationId: null,
        createdBy: 'seed',
        updatedBy: 'seed',
      })
    return id
  }

  function applyBody(input: {
    customerId?: string
    lines: Array<{ obligationId: string; amountPaise: number }>
    idempotencyKey?: string
    transactionId?: string
    businessDate?: string
  }) {
    return {
      idempotencyKey: input.idempotencyKey ?? uuid(),
      transactionId: input.transactionId ?? uuid(),
      customerId: input.customerId ?? CUSTOMER,
      businessDate: input.businessDate ?? today,
      proposedApplications: input.lines,
    }
  }

  async function apply(body: Record<string, unknown>, token: string | null) {
    return callFunction<{
      transactionId: string
      reused: boolean
      status: string
      totalPaise: number
      customerId: string
    }>('applyCustomerCredit', body, token)
  }

  async function approve(body: Record<string, unknown>, token: string | null = adminToken) {
    return callFunction<{
      transactionId: string
      reused: boolean
      status: string
      type?: string
      amountPaise: number
    }>('approveFinancialTransaction', body, token)
  }

  async function reject(body: Record<string, unknown>, token: string | null = adminToken) {
    return callFunction<{ transactionId: string; reused: boolean; status: string; reason: string }>(
      'rejectFinancialTransaction',
      body,
      token,
    )
  }

  async function creditState(customerId = CUSTOMER) {
    const snap = await db().collection('obligations').doc(customerCreditObligationId(customerId)).get()
    return snap.exists ? (snap.data() ?? null) : null
  }

  async function moneyState(id: string) {
    return (await db().collection('obligations').doc(id).get()).data() ?? null
  }

  async function assertNoCreditApplication(txId: string, obligationId: string) {
    const snap = await db().collection('creditApplications').doc(creditApplicationId(txId, obligationId)).get()
    expect(snap.exists).toBe(false)
  }

  async function assertNoPaymentLedger(txId: string) {
    const snap = await db().collection('financialLedger').doc(customerPaymentLedgerId(txId)).get()
    expect(snap.exists).toBe(false)
  }

  it('T42 Admin applies customer credit immediately; destination unchanged; no cash ledger', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000)
    await putCredit(CUSTOMER, 10_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = applyBody({
      lines: [{ obligationId, amountPaise: 4_000 }],
    })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('creditApplications', creditApplicationId(body.transactionId, obligationId))

    const result = await apply(
      {
        ...body,
        totalPaise: 99_999,
        customerSnapshot: { displayName: 'Spoof', consumerNumber: 'X' },
      },
      adminToken,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe('posted')
    expect(result.data.totalPaise).toBe(4_000)
    expect(await balance()).toBe(beforeBal)
    await assertNoPaymentLedger(result.data.transactionId)

    const tx = await db().collection('transactions').doc(result.data.transactionId).get()
    expect(tx.data()?.type).toBe('customer_credit_application')
    expect(tx.data()?.status).toBe('posted')
    expect(tx.data()?.approval).toBe('not_required')
    expect(tx.data()?.customerSnapshot).toEqual({ displayName: 'Sita Step4', consumerNumber: 'C-5A4' })
    expect(tx.data()?.financePayload?.totalPaise).toBe(4_000)
    expect((await db().collection('approvalRequests').doc(result.data.transactionId).get()).exists).toBe(false)
    expect((await db().collection('payments').doc(result.data.transactionId).get()).exists).toBe(false)

    const appRow = await db()
      .collection('creditApplications')
      .doc(creditApplicationId(result.data.transactionId, obligationId))
      .get()
    expect(appRow.exists).toBe(true)
    expect(appRow.data()?.amountPaise).toBe(4_000)
    expect(appRow.data()?.creditObligationId).toBe(customerCreditObligationId(CUSTOMER))

    const money = await moneyState(obligationId)
    expect(money?.status).toBe('settled')
    expect(money?.outstandingAmountPaise).toBe(0)
    const credit = await creditState()
    expect(credit?.outstandingAmountPaise).toBe(Number(creditBefore?.outstandingAmountPaise) - 4_000)
    expect(credit?.settledAmountPaise).toBe(Number(creditBefore?.settledAmountPaise ?? 0) + 4_000)
  })

  it('staff creates pending credit application with zero financial effects', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 3_000)
    await putCredit(CUSTOMER, 8_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const moneyBefore = await moneyState(obligationId)
    const body = applyBody({ lines: [{ obligationId, amountPaise: 2_000 }] })
    track('transactions', body.transactionId)
    track('approvalRequests', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)

    const result = await apply(body, staffPayViewToken)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe('pending_approval')
    expect(result.data.totalPaise).toBe(2_000)
    expect(await balance()).toBe(beforeBal)
    await assertNoCreditApplication(result.data.transactionId, obligationId)
    await assertNoPaymentLedger(result.data.transactionId)

    const tx = await db().collection('transactions').doc(result.data.transactionId).get()
    expect(tx.data()?.status).toBe('pending_approval')
    expect(tx.data()?.approval).toBe('pending')
    expect(tx.data()?.financePayload?.totalPaise).toBe(2_000)
    expect((await db().collection('approvalRequests').doc(result.data.transactionId).get()).data()?.status).toBe(
      'pending',
    )
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(moneyBefore?.outstandingAmountPaise)
  })

  it('Admin approves pending credit application; replay does not double-apply', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 5_000)
    await putCredit(CUSTOMER, 6_000)
    const beforeBal = await balance()
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 5_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)
    track('creditApplications', creditApplicationId(submitted.data.transactionId, obligationId))

    const approveKey = uuid()
    track('idempotencyRecords', approveKey)
    const posted = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(posted.ok).toBe(true)
    if (!posted.ok) return
    expect(posted.data.status).toBe('posted')
    expect(posted.data.type).toBe('customer_credit_application')
    expect(posted.data.amountPaise).toBe(5_000)
    expect(await balance()).toBe(beforeBal)
    await assertNoPaymentLedger(submitted.data.transactionId)

    expect((await moneyState(obligationId))?.status).toBe('settled')
    expect((await creditState())?.outstandingAmountPaise).toBe(1_000)

    const replay = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)
    expect((await creditState())?.outstandingAmountPaise).toBe(1_000)
    expect(
      (
        await db()
          .collection('creditApplications')
          .doc(creditApplicationId(submitted.data.transactionId, obligationId))
          .get()
      ).exists,
    ).toBe(true)
  })

  it('Admin rejects pending credit application with no financial effects; cannot approve after', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 2_500)
    await putCredit(CUSTOMER, 4_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 2_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)

    const rejectKey = uuid()
    track('idempotencyRecords', rejectKey)
    const rejected = await reject({
      idempotencyKey: rejectKey,
      transactionId: submitted.data.transactionId,
      reason: 'Wrong application',
    })
    expect(rejected.ok).toBe(true)
    if (!rejected.ok) return
    expect(rejected.data.status).toBe('rejected')

    expect(await balance()).toBe(beforeBal)
    await assertNoCreditApplication(submitted.data.transactionId, obligationId)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(2_500)

    const rejectReplay = await reject({
      idempotencyKey: rejectKey,
      transactionId: submitted.data.transactionId,
      reason: 'Wrong application',
    })
    expect(rejectReplay.ok).toBe(true)
    if (!rejectReplay.ok) return
    expect(rejectReplay.data.reused).toBe(true)

    const approveAfter = await approve({
      idempotencyKey: uuid(),
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(approveAfter.ok).toBe(false)
    if (approveAfter.ok) return
    expect(approveAfter.code).toBe('transaction_terminal')
    expect(await balance()).toBe(beforeBal)
    await assertNoCreditApplication(submitted.data.transactionId, obligationId)
  })

  it('partial credit application leaves obligation partial and credit open', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 9_000)
    await putCredit(CUSTOMER, 5_000)
    const body = applyBody({ lines: [{ obligationId, amountPaise: 3_000 }] })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('creditApplications', creditApplicationId(body.transactionId, obligationId))
    const beforeBal = await balance()

    const result = await apply(body, adminToken)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((await moneyState(obligationId))?.status).toBe('partial')
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(6_000)
    expect((await creditState())?.status).toBe('open')
    expect((await creditState())?.outstandingAmountPaise).toBe(2_000)
    expect(await balance()).toBe(beforeBal)
  })

  it('full credit application settles credit when outstanding reaches zero', async () => {
    const cust = `cust_step4_full_${uuid().slice(0, 8)}`
    track('customers', cust)
    await db().collection('customers').doc(cust).set({
      status: 'active',
      displayName: 'Full Credit',
      consumerNumber: 'C-FULL',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 7_000, cust)
    await putCredit(cust, 7_000)
    const body = applyBody({
      customerId: cust,
      lines: [{ obligationId, amountPaise: 7_000 }],
    })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('creditApplications', creditApplicationId(body.transactionId, obligationId))

    const result = await apply(body, adminToken)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((await moneyState(obligationId))?.status).toBe('settled')
    expect((await creditState(cust))?.status).toBe('settled')
    expect((await creditState(cust))?.outstandingAmountPaise).toBe(0)
  })

  it('application against multiple money obligations posts atomically', async () => {
    const a = `money_${uuid()}`
    const b = `money_${uuid()}`
    await putMoney(a, 2_000)
    await putMoney(b, 3_000)
    await putCredit(CUSTOMER, 10_000)
    const body = applyBody({
      lines: [
        { obligationId: a, amountPaise: 2_000 },
        { obligationId: b, amountPaise: 3_000 },
      ],
    })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('creditApplications', creditApplicationId(body.transactionId, a))
    track('creditApplications', creditApplicationId(body.transactionId, b))
    const beforeBal = await balance()

    const result = await apply(body, adminToken)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.totalPaise).toBe(5_000)
    expect((await moneyState(a))?.status).toBe('settled')
    expect((await moneyState(b))?.status).toBe('settled')
    expect((await creditState())?.outstandingAmountPaise).toBe(5_000)
    expect(await balance()).toBe(beforeBal)
  })

  it('T49 duplicate target obligation ids rejected before totals; no writes', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000)
    await putCredit(CUSTOMER, 8_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = applyBody({
      lines: [
        { obligationId, amountPaise: 1_000 },
        { obligationId, amountPaise: 1_000 },
      ],
    })
    track('transactions', body.transactionId)

    const result = await apply(body, adminToken)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('duplicate_allocation_target')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    await assertNoCreditApplication(body.transactionId, obligationId)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(8_000)
    expect(await balance()).toBe(beforeBal)
  })

  it('non-money obligation targets rejected with Firestore unchanged', async () => {
    const emptyId = `empty_${uuid()}`
    track('obligations', emptyId)
    await db().collection('obligations').doc(emptyId).set({
      kind: 'empty_cylinder',
      status: 'open',
      customerId: CUSTOMER,
      customerKind: 'registered',
      customerName: 'Sita Step4',
      originalAmountPaise: 1,
      settledAmountPaise: 0,
      outstandingAmountPaise: 1,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
    })
    await putCredit(CUSTOMER, 5_000)
    const creditBefore = await creditState()
    const body = applyBody({ lines: [{ obligationId: emptyId, amountPaise: 1 }] })
    track('transactions', body.transactionId)
    const result = await apply(body, adminToken)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('allocation_not_money')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)

    const creditTarget = applyBody({
      lines: [{ obligationId: customerCreditObligationId(CUSTOMER), amountPaise: 100 }],
    })
    track('transactions', creditTarget.transactionId)
    const againstCredit = await apply(creditTarget, adminToken)
    expect(againstCredit.ok).toBe(false)
    if (againstCredit.ok) return
    expect(againstCredit.code).toBe('allocation_not_money')
  })

  it('insufficient customer credit rejected; no financial writes', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 9_000)
    await putCredit(CUSTOMER, 1_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = applyBody({ lines: [{ obligationId, amountPaise: 2_000 }] })
    track('transactions', body.transactionId)
    const result = await apply(body, adminToken)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('credit_insufficient')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    await assertNoCreditApplication(body.transactionId, obligationId)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(9_000)
    expect(await balance()).toBe(beforeBal)
  })

  it('insufficient target outstanding rejected; no financial writes', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 500)
    await putCredit(CUSTOMER, 5_000)
    const creditBefore = await creditState()
    const body = applyBody({ lines: [{ obligationId, amountPaise: 501 }] })
    track('transactions', body.transactionId)
    const result = await apply(body, adminToken)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('obligation_changed')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    await assertNoCreditApplication(body.transactionId, obligationId)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(500)
  })

  it('credit or obligation changes between submission and approval write lastAttempt only', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000)
    await putCredit(CUSTOMER, 4_000)
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 4_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)

    await db().collection('obligations').doc(obligationId).update({
      settledAmountPaise: 4_000,
      outstandingAmountPaise: 0,
      status: 'settled',
      updatedAt: FieldValue.serverTimestamp(),
    })

    const approveKey = uuid()
    track('idempotencyRecords', approveKey)
    const failed = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(failed.ok).toBe(false)
    if (failed.ok) return
    expect(failed.code).toBe('obligation_changed')

    const approval = await db().collection('approvalRequests').doc(submitted.data.transactionId).get()
    expect(approval.data()?.status).toBe('pending')
    expect(approval.data()?.lastAttempt?.code).toBe('obligation_changed')
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.status).toBe(
      'pending_approval',
    )
    await assertNoCreditApplication(submitted.data.transactionId, obligationId)
    expect((await db().collection('idempotencyRecords').doc(approveKey).get()).data()?.state).toBe(
      'validation_failed',
    )

    // Restore obligation and reduce credit so retry with same key still fails on credit, then restore credit.
    await db().collection('obligations').doc(obligationId).update({
      settledAmountPaise: 0,
      outstandingAmountPaise: 4_000,
      status: 'open',
    })
    await db()
      .collection('obligations')
      .doc(customerCreditObligationId(CUSTOMER))
      .update({
        outstandingAmountPaise: 100,
        settledAmountPaise: 3_900,
        status: 'open',
      })
    const creditFail = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(creditFail.ok).toBe(false)
    if (creditFail.ok) return
    expect(creditFail.code).toBe('credit_insufficient')
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.lastAttempt?.code).toBe(
      'credit_insufficient',
    )

    await db()
      .collection('obligations')
      .doc(customerCreditObligationId(CUSTOMER))
      .update({
        outstandingAmountPaise: 4_000,
        settledAmountPaise: 0,
        status: 'open',
      })
    const retry = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    track('creditApplications', creditApplicationId(submitted.data.transactionId, obligationId))
    expect(retry.data.status).toBe('posted')
    expect((await moneyState(obligationId))?.status).toBe('settled')
    expect((await creditState())?.outstandingAmountPaise).toBe(0)
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.lastAttempt).toBeNull()
  })

  it('concurrent approval attempts post credit application exactly once', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 3_500)
    await putCredit(CUSTOMER, 3_500)
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 3_500 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)
    track('creditApplications', creditApplicationId(submitted.data.transactionId, obligationId))
    const keyA = uuid()
    const keyB = uuid()
    track('idempotencyRecords', keyA)
    track('idempotencyRecords', keyB)
    const beforeBal = await balance()

    const [a, b] = await Promise.all([
      approve({ idempotencyKey: keyA, transactionId: submitted.data.transactionId, note: null }),
      approve({ idempotencyKey: keyB, transactionId: submitted.data.transactionId, note: null }),
    ])
    expect(a.ok || b.ok).toBe(true)
    const successes = [a, b].filter((row) => row.ok)
    expect(successes.length).toBeGreaterThanOrEqual(1)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(0)
    expect((await creditState())?.outstandingAmountPaise).toBe(0)
    expect(await balance()).toBe(beforeBal)
    const apps = await db()
      .collection('creditApplications')
      .where('applicationTransactionId', '==', submitted.data.transactionId)
      .get()
    expect(apps.size).toBe(1)
  })

  it('different approval hash with same key conflicts; rejected stays terminal', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 1_200)
    await putCredit(CUSTOMER, 2_000)
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 1_200 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)

    const key = uuid()
    track('idempotencyRecords', key)
    // Force validation failure first so the key exists as validation_failed.
    await db().collection('obligations').doc(obligationId).update({
      outstandingAmountPaise: 0,
      settledAmountPaise: 1_200,
      status: 'settled',
    })
    const failed = await approve({
      idempotencyKey: key,
      transactionId: submitted.data.transactionId,
      note: 'first',
    })
    expect(failed.ok).toBe(false)

    const conflict = await approve({
      idempotencyKey: key,
      transactionId: submitted.data.transactionId,
      note: 'different-note',
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.code).toBe('idempotency_conflict')
    await assertNoCreditApplication(submitted.data.transactionId, obligationId)
  })

  it('denies staff without payments.create and registered access without customers.view', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 800)
    await putCredit(CUSTOMER, 800)
    const creditBefore = await creditState()
    const body = applyBody({ lines: [{ obligationId, amountPaise: 800 }] })
    track('transactions', body.transactionId)

    const deniedCreate = await apply(body, staffDeniedToken)
    expect(deniedCreate.ok).toBe(false)
    if (!deniedCreate.ok) {
      expect(deniedCreate.status === 'PERMISSION_DENIED' || deniedCreate.code != null).toBe(true)
    }

    const deniedView = await apply(body, staffPayOnlyToken)
    expect(deniedView.ok).toBe(false)
    if (!deniedView.ok) {
      expect(deniedView.status === 'PERMISSION_DENIED' || deniedView.code != null).toBe(true)
    }

    const unauth = await apply(body, null)
    expect(unauth.ok).toBe(false)

    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    await assertNoCreditApplication(body.transactionId, obligationId)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await moneyState(obligationId))?.outstandingAmountPaise).toBe(800)
  })

  it('idempotent Admin apply replay and hash conflict leave Firestore correct', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 1_500)
    await putCredit(CUSTOMER, 1_500)
    const key = uuid()
    const txId = uuid()
    track('transactions', txId)
    track('idempotencyRecords', key)
    track('creditApplications', creditApplicationId(txId, obligationId))
    const body = applyBody({
      lines: [{ obligationId, amountPaise: 1_500 }],
      idempotencyKey: key,
      transactionId: txId,
    })
    const first = await apply(body, adminToken)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const creditAfter = await creditState()

    const replay = await apply(body, adminToken)
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditAfter?.outstandingAmountPaise)

    const conflict = await apply(
      {
        ...body,
        proposedApplications: [{ obligationId, amountPaise: 1_400 }],
      },
      adminToken,
    )
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.code).toBe('idempotency_conflict')
    expect((await creditState())?.outstandingAmountPaise).toBe(creditAfter?.outstandingAmountPaise)
  })

  it('staff cannot approve credit applications', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 600)
    await putCredit(CUSTOMER, 600)
    const submitted = await apply(
      applyBody({ lines: [{ obligationId, amountPaise: 600 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    track('transactions', submitted.data.transactionId)
    track('approvalRequests', submitted.data.transactionId)
    const denied = await approve(
      { idempotencyKey: uuid(), transactionId: submitted.data.transactionId, note: null },
      staffPayViewToken,
    )
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.code).toBe('admin_required')
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.status).toBe(
      'pending_approval',
    )
  })
})

async function signIn(email: string, password: string): Promise<string> {
  const res = await fetch(
    `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  )
  const json = (await res.json()) as { idToken?: string; error?: { message?: string } }
  if (!json.idToken) throw new Error(`Sign-in failed for ${email}: ${json.error?.message ?? res.status}`)
  return json.idToken
}

async function callFunction<T>(
  name: string,
  data: Record<string, unknown>,
  idToken?: string | null,
): Promise<CallResult<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (idToken) headers.Authorization = `Bearer ${idToken}`
  const res = await fetch(`http://${FUNCTIONS_HOST}/${PROJECT_ID}/asia-south1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  })
  const json = (await res.json()) as {
    result?: T
    error?: { message?: string; status?: string; details?: { code?: string } | string }
  }
  if (!res.ok || json.error) {
    const details = json.error?.details
    const code = details && typeof details === 'object' && typeof details.code === 'string' ? details.code : null
    return {
      ok: false,
      message: String(json.error?.message ?? 'callable failed'),
      status: String(json.error?.status ?? ''),
      code,
    }
  }
  return { ok: true, data: json.result as T }
}
