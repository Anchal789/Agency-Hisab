/**
 * @vitest-environment node
 *
 * Stage 5A Step 6 — dues / history / payment read APIs and receipt eligibility.
 * Isolated emulator only: auth 9391, firestore 8491, functions 5101.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import { customerCreditObligationId, paymentAllocationId } from '../../shared/models/customer-payments'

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
const SESSION = 'sess_5a_step6'
const GENERATION = 'gen_5a_step6'
const CUSTOMER_A = 'cust_step6_a'
const CUSTOMER_B = 'cust_step6_b'

type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; status: string; code: string | null }

function uuid(): string {
  return crypto.randomUUID()
}

describe('Stage 5A Step 6 customer dues read APIs (isolated emulator)', () => {
  let app: App
  let adminToken = ''
  let staffOkToken = ''
  let staffNoCreateToken = ''
  let staffNoViewToken = ''
  let today = ''
  const created: Array<{ collection: string; id: string }> = []

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5a-step6-${Date.now()}`)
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

    await ensureUser('admin.5a.step6@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.ok.5a.step6@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': true,
    })
    await ensureUser('staff.nocreate.5a.step6@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': false,
      'customers.view': true,
    })
    await ensureUser('staff.noview.5a.step6@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': false,
    })

    adminToken = await signIn('admin.5a.step6@users.hisab.internal', 'Admin@123')
    staffOkToken = await signIn('staff.ok.5a.step6@users.hisab.internal', 'Staff@123')
    staffNoCreateToken = await signIn('staff.nocreate.5a.step6@users.hisab.internal', 'Staff@123')
    staffNoViewToken = await signIn('staff.noview.5a.step6@users.hisab.internal', 'Staff@123')

    await db.collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: today,
      paymentMethods: [],
      receivingAccounts: [],
    })
    await db.doc('financialOpeningGate/default').set({ state: 'published', mutationEpoch: 1 })
    await db.doc('financePublication/current').set({
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
    })
    await db.collection('customers').doc(CUSTOMER_A).set({
      status: 'active',
      displayName: 'Alpha Step6',
      consumerNumber: 'C-6A',
    })
    await db.collection('customers').doc(CUSTOMER_B).set({
      status: 'active',
      displayName: 'Beta Step6',
      consumerNumber: 'C-6B',
    })
    created.push({ collection: 'customers', id: CUSTOMER_A }, { collection: 'customers', id: CUSTOMER_B })

    await seedObligations()
  })

  afterAll(async () => {
    const db = getFirestore(app)
    for (const path of created) {
      await db.collection(path.collection).doc(path.id).delete().catch(() => undefined)
    }
    if (getApps().some((item) => item.name === app?.name)) await deleteApp(app)
  })

  function db() {
    return getFirestore(app)
  }

  function track(collection: string, id: string) {
    created.push({ collection, id })
  }

  async function seedObligations() {
    const moneyA = `money_a_${uuid()}`
    const moneyB = `money_b_${uuid()}`
    const settledA = `money_settled_${uuid()}`
    const emptyA = `empty_a_${uuid()}`
    const openingOk = `money_openpub_${uuid()}`
    const openingBad = `money_openbad_${uuid()}`
    track('obligations', moneyA)
    track('obligations', moneyB)
    track('obligations', settledA)
    track('obligations', emptyA)
    track('obligations', openingOk)
    track('obligations', openingBad)
    track('obligations', customerCreditObligationId(CUSTOMER_A))

    await db().collection('obligations').doc(moneyA).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 5_000,
      settledAmountPaise: 0,
      outstandingAmountPaise: 5_000,
      businessDate: today,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
      originTransactionId: 'sale_a1',
    })
    await db().collection('obligations').doc(moneyB).set({
      kind: 'money',
      status: 'partial',
      customerId: CUSTOMER_B,
      customerKind: 'registered',
      customerName: 'Beta Step6',
      originalAmountPaise: 4_000,
      settledAmountPaise: 1_000,
      outstandingAmountPaise: 3_000,
      businessDate: today,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
      originTransactionId: 'sale_b1',
    })
    await db().collection('obligations').doc(settledA).set({
      kind: 'money',
      status: 'settled',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 2_000,
      settledAmountPaise: 2_000,
      outstandingAmountPaise: 0,
      businessDate: today,
      recordScope: 'operational',
      openingSessionId: null,
      openingGenerationId: null,
    })
    await db().collection('obligations').doc(emptyA).set({
      kind: 'empty_cylinder',
      status: 'open',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 1,
      settledAmountPaise: 0,
      outstandingAmountPaise: 1,
      businessDate: today,
      recordScope: 'operational',
    })
    await db().collection('obligations').doc(openingOk).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 1_500,
      settledAmountPaise: 0,
      outstandingAmountPaise: 1_500,
      businessDate: today,
      recordScope: 'opening',
      openingSessionId: SESSION,
      openingGenerationId: GENERATION,
    })
    await db().collection('obligations').doc(openingBad).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 9_999,
      settledAmountPaise: 0,
      outstandingAmountPaise: 9_999,
      businessDate: today,
      recordScope: 'opening',
      openingSessionId: 'other_sess',
      openingGenerationId: 'other_gen',
    })
    await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER_A)).set({
      kind: 'customer_credit',
      status: 'open',
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerName: 'Alpha Step6',
      originalAmountPaise: 2_000,
      settledAmountPaise: 500,
      outstandingAmountPaise: 1_500,
      businessDate: today,
      recordScope: 'operational',
    })

    const paymentId = `pay_${uuid()}`
    const pendingId = `pend_${uuid()}`
    const refundId = `ref_${uuid()}`
    track('transactions', paymentId)
    track('transactions', pendingId)
    track('transactions', refundId)
    track('paymentAllocations', paymentAllocationId(paymentId, moneyA))

    await db().collection('transactions').doc(paymentId).set({
      type: 'customer_payment',
      status: 'posted',
      approval: 'not_required',
      businessDate: today,
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerSnapshot: { displayName: 'Alpha Step6', consumerNumber: 'C-6A' },
      amountsPaise: { amountPaise: 1_000 },
      financePayload: {
        amountPaise: 1_000,
        paymentMethodName: 'Cash',
        destinationName: 'Cash drawer',
        creditCreatedPaise: 0,
        proposedAllocations: [{ obligationId: moneyA, amountPaise: 1_000 }],
      },
    })
    await db()
      .collection('paymentAllocations')
      .doc(paymentAllocationId(paymentId, moneyA))
      .set({
        paymentTransactionId: paymentId,
        obligationId: moneyA,
        amountPaise: 1_000,
        businessDate: today,
        customerId: CUSTOMER_A,
      })
    await db().collection('transactions').doc(pendingId).set({
      type: 'customer_payment',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: today,
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerSnapshot: { displayName: 'Alpha Step6', consumerNumber: 'C-6A' },
      amountsPaise: { amountPaise: 500 },
      financePayload: {
        amountPaise: 500,
        paymentMethodName: 'Cash',
        destinationName: 'Cash drawer',
        creditCreatedPaise: 0,
        proposedAllocations: [],
      },
    })
    await db().collection('transactions').doc(refundId).set({
      type: 'customer_credit_refund',
      status: 'posted',
      approval: 'not_required',
      businessDate: today,
      customerId: CUSTOMER_A,
      customerKind: 'registered',
      customerSnapshot: { displayName: 'Alpha Step6', consumerNumber: 'C-6A' },
      amountsPaise: { amountPaise: 200 },
      financePayload: {
        amountPaise: 200,
        destinationName: 'Cash drawer',
        reason: 'Cash refund requested',
        creditObligationId: customerCreditObligationId(CUSTOMER_A),
      },
    })
  }

  async function call(name: string, body: Record<string, unknown>, token: string | null) {
    return callFunction(name, body, token)
  }

  it('Admin and permitted staff can list registered-customer dues', async () => {
    const adminList = await call('listCustomerDues', { limit: 25 }, adminToken)
    expect(adminList.ok).toBe(true)
    if (!adminList.ok) return
    const adminItems = (adminList.data as { items: Array<{ customerId: string; totalOutstandingPaise: number }> }).items
    const alpha = adminItems.find((row) => row.customerId === CUSTOMER_A)
    expect(alpha?.totalOutstandingPaise).toBe(6_500)

    const staffList = await call('listCustomerDues', { limit: 25 }, staffOkToken)
    expect(staffList.ok).toBe(true)
  })

  it('denies staff without payments.create or customers.view, including raw customer id', async () => {
    const noCreate = await call('listCustomerDues', {}, staffNoCreateToken)
    expect(noCreate.ok).toBe(false)

    const noView = await call('getCustomerDueDetail', { customerId: CUSTOMER_A }, staffNoViewToken)
    expect(noView.ok).toBe(false)

    const historyDenied = await call(
      'listCustomerPaymentHistory',
      { customerId: CUSTOMER_A },
      staffNoViewToken,
    )
    expect(historyDenied.ok).toBe(false)
  })

  it('detail excludes non-money and settled; credit is separate; opening not double-counted', async () => {
    const detail = await call('getCustomerDueDetail', { customerId: CUSTOMER_A }, adminToken)
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    const data = detail.data as {
      totalOutstandingPaise: number
      obligations: Array<{ obligationId: string; kind?: string; outstandingAmountPaise: number }>
      credit: { outstandingAmountPaise: number } | null
    }
    expect(data.totalOutstandingPaise).toBe(6_500)
    expect(data.obligations.every((row) => row.outstandingAmountPaise > 0)).toBe(true)
    expect(data.credit?.outstandingAmountPaise).toBe(1_500)
    // Credit is returned separately and must not be folded into money dues.
    expect(data.totalOutstandingPaise).toBe(
      data.obligations.reduce((sum, row) => sum + row.outstandingAmountPaise, 0),
    )
  })

  it('history includes posted payment and refund; pending is labeled not receipt-eligible', async () => {
    const history = await call('listCustomerPaymentHistory', { customerId: CUSTOMER_A, limit: 25 }, staffOkToken)
    expect(history.ok).toBe(true)
    if (!history.ok) return
    const items = (history.data as { items: Array<{ type: string; status: string; receiptEligible: boolean }> }).items
    expect(items.some((row) => row.type === 'customer_payment' && row.status === 'posted' && row.receiptEligible)).toBe(
      true,
    )
    expect(items.some((row) => row.type === 'customer_credit_refund' && row.receiptEligible)).toBe(true)
    const pending = items.find((row) => row.status === 'pending_approval')
    expect(pending).toBeTruthy()
    expect(pending?.receiptEligible).toBe(false)
  })

  it('getCustomerPayment returns allocations once and blocks receipt for pending', async () => {
    const history = await call('listCustomerPaymentHistory', { customerId: CUSTOMER_A, limit: 25 }, adminToken)
    expect(history.ok).toBe(true)
    if (!history.ok) return
    const items = (
      history.data as {
        items: Array<{ transactionId: string; status: string; type: string; receiptEligible: boolean }>
      }
    ).items
    const posted = items.find((row) => row.type === 'customer_payment' && row.status === 'posted')
    const pending = items.find((row) => row.status === 'pending_approval')
    expect(posted).toBeTruthy()
    expect(pending).toBeTruthy()
    if (!posted || !pending) return

    const payment = await call('getCustomerPayment', { transactionId: posted.transactionId }, adminToken)
    expect(payment.ok).toBe(true)
    if (!payment.ok) return
    const payload = payment.data as {
      allocations: unknown[]
      receiptEligible: boolean
      status: string
    }
    expect(payload.allocations.length).toBe(1)
    expect(payload.receiptEligible).toBe(true)

    const pendingDetail = await call('getCustomerPayment', { transactionId: pending.transactionId }, adminToken)
    expect(pendingDetail.ok).toBe(true)
    if (!pendingDetail.ok) return
    expect((pendingDetail.data as { receiptEligible: boolean }).receiptEligible).toBe(false)
  })

  it('customer B history does not include customer A transactions', async () => {
    const history = await call('listCustomerPaymentHistory', { customerId: CUSTOMER_B, limit: 25 }, adminToken)
    expect(history.ok).toBe(true)
    if (!history.ok) return
    const items = (history.data as { items: Array<{ transactionId: string }> }).items
    expect(items.length).toBe(0)
  })

  it('unknown customer id is not found rather than empty bypass', async () => {
    const missing = await call('getCustomerDueDetail', { customerId: 'cust_missing_zzzzzz' }, adminToken)
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.code).toBe('customer_not_found')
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
