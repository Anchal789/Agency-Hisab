/**
 * @vitest-environment node
 *
 * Stage 5A Step 3 — staff pending customer payments and Admin approve/reject.
 * Isolated emulator only: auth 9391, firestore 8491, functions 5101.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import {
  customerCreditObligationId,
  customerPaymentLedgerId,
  paymentAllocationId,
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
const SESSION = 'sess_5a_step3'
const GENERATION = 'gen_5a_step3'
const METHOD = 'method_cash_5a3'
const ACCOUNT = 'acct_cash_5a3'
const ACCOUNT_NO_BAL = 'acct_nobal_5a3'
const CUSTOMER = 'cust_step3_rama'

type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; status: string; code: string | null }

function uuid(): string {
  return crypto.randomUUID()
}

describe('Stage 5A Step 3 staff pending payments and Admin approval (isolated emulator)', () => {
  let app: App
  let adminToken = ''
  let staffPayViewToken = ''
  let staffPayOnlyToken = ''
  let staffDeniedToken = ''
  let today = ''

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5a-step3-${Date.now()}`)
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

    await ensureUser('admin.5a.step3@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.payview.5a.step3@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': true,
    })
    await ensureUser('staff.payonly.5a.step3@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': false,
    })
    await ensureUser('staff.none.5a.step3@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': false,
      'customers.view': false,
    })

    adminToken = await signIn('admin.5a.step3@users.hisab.internal', 'Admin@123')
    staffPayViewToken = await signIn('staff.payview.5a.step3@users.hisab.internal', 'Staff@123')
    staffPayOnlyToken = await signIn('staff.payonly.5a.step3@users.hisab.internal', 'Staff@123')
    staffDeniedToken = await signIn('staff.none.5a.step3@users.hisab.internal', 'Staff@123')

    await db.collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: today,
      paymentMethods: [{ id: METHOD, name: 'Cash', kind: 'cash', active: true }],
      receivingAccounts: [
        { id: ACCOUNT, name: 'Cash drawer', kind: 'cash', active: true, ownership: 'agency' },
        { id: ACCOUNT_NO_BAL, name: 'Unopened cash', kind: 'cash', active: true, ownership: 'agency' },
      ],
    })
    await db.doc('financialOpeningGate/default').set({ state: 'published', mutationEpoch: 1 })
    await db.doc('financePublication/current').set({
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
    })
    await db.collection('financialBalances').doc(ACCOUNT).set({
      balancePaise: 200_000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    await db.collection('customers').doc(CUSTOMER).set({
      status: 'active',
      displayName: 'Rama Step3',
      consumerNumber: 'C-5A3',
    })
  })

  afterAll(async () => {
    if (getApps().some((item) => item.name === app?.name)) await deleteApp(app)
  })

  function db() {
    return getFirestore(app)
  }

  async function balance(): Promise<number> {
    return Number((await db().collection('financialBalances').doc(ACCOUNT).get()).data()?.balancePaise ?? 0)
  }

  async function putMoney(id: string, outstanding: number, extra: Record<string, unknown> = {}) {
    await db().collection('obligations').doc(id).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER,
      customerKind: 'registered',
      customerName: 'Rama Step3',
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

  function paymentBody(input: {
    amountPaise: number
    lines: Array<{ obligationId: string; amountPaise: number }>
    customerKind?: 'registered' | 'custom'
    customerId?: string | null
    customCustomerName?: string | null
    destinationAccountId?: string
    idempotencyKey?: string
    transactionId?: string
  }) {
    const customerKind = input.customerKind ?? 'registered'
    return {
      idempotencyKey: input.idempotencyKey ?? uuid(),
      transactionId: input.transactionId ?? uuid(),
      customerKind,
      customerId: customerKind === 'registered' ? input.customerId ?? CUSTOMER : null,
      customCustomerName: customerKind === 'custom' ? input.customCustomerName ?? null : null,
      amountPaise: input.amountPaise,
      paymentMethodId: METHOD,
      destinationAccountId: input.destinationAccountId ?? ACCOUNT,
      businessDate: today,
      note: null,
      reference: null,
      proposedAllocations: input.lines,
    }
  }

  async function receive(body: Record<string, unknown>, token: string | null) {
    return callFunction<{
      transactionId: string
      reused: boolean
      status: string
      amountPaise: number
      creditCreatedPaise: number
    }>('receiveCustomerPayment', body, token)
  }

  async function approve(body: Record<string, unknown>, token: string | null = adminToken) {
    return callFunction<{
      transactionId: string
      reused: boolean
      status: string
      amountPaise: number
      creditCreatedPaise: number
    }>('approveFinancialTransaction', body, token)
  }

  async function reject(body: Record<string, unknown>, token: string | null = adminToken) {
    return callFunction<{ transactionId: string; reused: boolean; status: string; reason: string }>(
      'rejectFinancialTransaction',
      body,
      token,
    )
  }

  it('T45 staff submission creates pending payment with zero financial effects', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 5_000)
    const before = await balance()
    const creditBefore = (await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER)).get()).exists
    const body = paymentBody({
      amountPaise: 7_000,
      lines: [{ obligationId, amountPaise: 5_000 }],
    })
    const result = await receive(
      {
        ...body,
        creditCreatedPaise: 99_999,
        customerSnapshot: { displayName: 'Spoof', consumerNumber: 'X' },
        destinationName: 'Fake',
      },
      staffPayViewToken,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe('pending_approval')
    expect(result.data.creditCreatedPaise).toBe(2_000)
    expect(await balance()).toBe(before)

    const tx = await db().collection('transactions').doc(result.data.transactionId).get()
    expect(tx.data()?.status).toBe('pending_approval')
    expect(tx.data()?.approval).toBe('pending')
    expect(tx.data()?.customerSnapshot).toEqual({ displayName: 'Rama Step3', consumerNumber: 'C-5A3' })
    expect(tx.data()?.financePayload?.creditCreatedPaise).toBe(2_000)
    expect(tx.data()?.financePayload?.ledgerEntryId).toBeNull()
    expect(tx.data()?.financePayload?.destinationName).toBe('Cash drawer')

    const approval = await db().collection('approvalRequests').doc(result.data.transactionId).get()
    expect(approval.exists).toBe(true)
    expect(approval.data()?.status).toBe('pending')
    expect(approval.data()?.type).toBe('customer_payment')
    expect(approval.data()?.lastAttempt).toBeNull()

    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(result.data.transactionId)).get()).exists).toBe(false)
    expect((await db().collection('paymentAllocations').doc(paymentAllocationId(result.data.transactionId, obligationId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(5_000)
    expect((await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER)).get()).exists).toBe(creditBefore)
  })

  it('denies unauthenticated, payments.create-missing, and registered without customers.view', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 1_000)
    const before = await balance()
    const body = paymentBody({ amountPaise: 1_000, lines: [{ obligationId, amountPaise: 1_000 }] })
    const anon = await receive(body, null)
    expect(anon.ok).toBe(false)
    if (anon.ok) return
    expect(anon.status).toBe('UNAUTHENTICATED')
    const none = await receive(paymentBody({ amountPaise: 1_000, lines: [{ obligationId, amountPaise: 1_000 }] }), staffDeniedToken)
    expect(none.ok).toBe(false)
    if (none.ok) return
    expect(none.status).toBe('PERMISSION_DENIED')
    const noView = await receive(
      paymentBody({ amountPaise: 1_000, lines: [{ obligationId, amountPaise: 1_000 }] }),
      staffPayOnlyToken,
    )
    expect(noView.ok).toBe(false)
    if (noView.ok) return
    expect(noView.status).toBe('PERMISSION_DENIED')
    expect(await balance()).toBe(before)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.status).toBe('open')
  })

  it('allows staff walk-in pending with payments.create only and rejects walk-in remainder', async () => {
    const exactId = `money_${uuid()}`
    const overId = `money_${uuid()}`
    await putMoney(exactId, 2_000, { customerId: null, customerKind: 'custom', customerName: 'Walk Exact' })
    await putMoney(overId, 2_000, { customerId: null, customerKind: 'custom', customerName: 'Walk Over' })
    const before = await balance()
    const exact = await receive(
      paymentBody({
        customerKind: 'custom',
        customCustomerName: '  Walk   Exact ',
        amountPaise: 2_000,
        lines: [{ obligationId: exactId, amountPaise: 2_000 }],
      }),
      staffPayOnlyToken,
    )
    expect(exact.ok).toBe(true)
    if (!exact.ok) return
    expect(exact.data.status).toBe('pending_approval')
    expect(await balance()).toBe(before)
    const over = await receive(
      paymentBody({
        customerKind: 'custom',
        customCustomerName: 'Walk Over',
        amountPaise: 3_000,
        lines: [{ obligationId: overId, amountPaise: 2_000 }],
      }),
      staffPayOnlyToken,
    )
    expect(over.ok).toBe(false)
    if (over.ok) return
    expect(over.code).toBe('walk_in_overpayment')
    expect((await db().collection('obligations').doc(overId).get()).data()?.outstandingAmountPaise).toBe(2_000)
  })

  it('rejects duplicate allocation ids on staff submit without writing pending docs', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000)
    const transactionId = uuid()
    const before = await balance()
    const result = await receive(
      paymentBody({
        transactionId,
        amountPaise: 4_000,
        lines: [
          { obligationId, amountPaise: 2_000 },
          { obligationId, amountPaise: 2_000 },
        ],
      }),
      staffPayViewToken,
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('duplicate_allocation_target')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(transactionId).get()).exists).toBe(false)
    expect((await db().collection('approvalRequests').doc(transactionId).get()).exists).toBe(false)
  })

  it('staff submit is allowed when needsReconciliation is true and Admin approval is blocked', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 1_500)
    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: true })
    const before = await balance()
    const body = paymentBody({ amountPaise: 1_500, lines: [{ obligationId, amountPaise: 1_500 }] })
    const submitted = await receive(body, staffPayViewToken)
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    expect(submitted.data.status).toBe('pending_approval')
    expect(await balance()).toBe(before)

    const approveKey = uuid()
    const blocked = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.code).toBe('destination_needs_reconciliation')
    expect(await balance()).toBe(before)
    const tx = await db().collection('transactions').doc(submitted.data.transactionId).get()
    expect(tx.data()?.status).toBe('pending_approval')
    const approval = await db().collection('approvalRequests').doc(submitted.data.transactionId).get()
    expect(approval.data()?.status).toBe('pending')
    expect(approval.data()?.lastAttempt?.code).toBe('destination_needs_reconciliation')
    const idem = await db().collection('idempotencyRecords').doc(approveKey).get()
    expect(idem.data()?.state).toBe('validation_failed')
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(submitted.data.transactionId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(1_500)

    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: false })
    const retried = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(retried.ok).toBe(true)
    if (!retried.ok) return
    expect(retried.data.reused).toBe(false)
    expect(await balance()).toBe(before + 1_500)
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.status).toBe('posted')
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.lastAttempt).toBeNull()
    expect((await db().collection('idempotencyRecords').doc(approveKey).get()).data()?.state).toBe('posted')
  })

  it('T46 Admin approval posts a pending payment atomically', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 6_000)
    const before = await balance()
    const submitted = await receive(
      paymentBody({ amountPaise: 8_000, lines: [{ obligationId, amountPaise: 6_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    expect(await balance()).toBe(before)

    const approveKey = uuid()
    const posted = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: 'ok',
    })
    expect(posted.ok).toBe(true)
    if (!posted.ok) return
    expect(posted.data.creditCreatedPaise).toBe(2_000)
    expect(await balance()).toBe(before + 8_000)

    const tx = await db().collection('transactions').doc(submitted.data.transactionId).get()
    expect(tx.data()?.status).toBe('posted')
    expect(tx.data()?.approval).toBe('approved')
    expect(tx.data()?.financePayload?.ledgerEntryId).toBe(customerPaymentLedgerId(submitted.data.transactionId))
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(submitted.data.transactionId)).get()).data()?.amountPaise).toBe(8_000)
    expect((await db().collection('paymentAllocations').doc(paymentAllocationId(submitted.data.transactionId, obligationId)).get()).data()?.amountPaise).toBe(6_000)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.status).toBe('settled')
    const credit = await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER)).get()
    expect(credit.data()?.outstandingAmountPaise).toBeGreaterThanOrEqual(2_000)
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.status).toBe('approved')

    const replay = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: 'ok',
    })
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)
    expect(await balance()).toBe(before + 8_000)
  })

  it('T47 Admin rejection leaves financial state unchanged', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 3_000)
    const before = await balance()
    const submitted = await receive(
      paymentBody({ amountPaise: 3_000, lines: [{ obligationId, amountPaise: 3_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    const rejectKey = uuid()
    const rejected = await reject({
      idempotencyKey: rejectKey,
      transactionId: submitted.data.transactionId,
      reason: 'Duplicate entry',
    })
    expect(rejected.ok).toBe(true)
    if (!rejected.ok) return
    expect(rejected.data.status).toBe('rejected')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.status).toBe('rejected')
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.decisionReason).toBe('Duplicate entry')
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.status).toBe('rejected')
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(submitted.data.transactionId)).get()).exists).toBe(false)
    expect((await db().collection('paymentAllocations').doc(paymentAllocationId(submitted.data.transactionId, obligationId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(3_000)

    const replay = await reject({
      idempotencyKey: rejectKey,
      transactionId: submitted.data.transactionId,
      reason: 'Duplicate entry',
    })
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)

    const approveAfter = await approve({
      idempotencyKey: uuid(),
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(approveAfter.ok).toBe(false)
    if (approveAfter.ok) return
    expect(approveAfter.code).toBe('transaction_terminal')
    expect(await balance()).toBe(before)
  })

  it('fails approval when the obligation is settled after submit and keeps pending with lastAttempt', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000)
    const before = await balance()
    const submitted = await receive(
      paymentBody({ amountPaise: 4_000, lines: [{ obligationId, amountPaise: 4_000 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    await db().collection('obligations').doc(obligationId).update({
      status: 'settled',
      settledAmountPaise: 4_000,
      outstandingAmountPaise: 0,
    })

    const approveKey = uuid()
    const failed = await approve({
      idempotencyKey: approveKey,
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(failed.ok).toBe(false)
    if (failed.ok) return
    expect(failed.code).toBe('obligation_changed')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(submitted.data.transactionId).get()).data()?.status).toBe('pending_approval')
    expect((await db().collection('approvalRequests').doc(submitted.data.transactionId).get()).data()?.lastAttempt?.code).toBe(
      'obligation_changed',
    )
    expect((await db().collection('idempotencyRecords').doc(approveKey).get()).data()?.state).toBe('validation_failed')
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(submitted.data.transactionId)).get()).exists).toBe(false)
  })

  it('rejects missing destination balance on approval and conflicts on a different approval hash', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 900)
    const submitted = await receive(
      paymentBody({
        amountPaise: 900,
        destinationAccountId: ACCOUNT_NO_BAL,
        lines: [{ obligationId, amountPaise: 900 }],
      }),
      staffPayViewToken,
    )
    // Staff submit also requires destination balance existence.
    expect(submitted.ok).toBe(false)
    if (submitted.ok) return
    expect(submitted.code).toBe('destination_balance_missing')

    const okObligation = `money_${uuid()}`
    await putMoney(okObligation, 800)
    const pending = await receive(
      paymentBody({ amountPaise: 800, lines: [{ obligationId: okObligation, amountPaise: 800 }] }),
      staffPayViewToken,
    )
    expect(pending.ok).toBe(true)
    if (!pending.ok) return
    const key = uuid()
    const first = await approve({
      idempotencyKey: key,
      transactionId: pending.data.transactionId,
      note: 'first',
    })
    expect(first.ok).toBe(true)
    const conflict = await approve({
      idempotencyKey: key,
      transactionId: pending.data.transactionId,
      note: 'different',
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.code).toBe('idempotency_conflict')
  })

  it('posts exactly once under concurrent approval requests', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 2_200)
    const before = await balance()
    const submitted = await receive(
      paymentBody({ amountPaise: 2_200, lines: [{ obligationId, amountPaise: 2_200 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    const keyA = uuid()
    const keyB = uuid()
    const [left, right] = await Promise.all([
      approve({ idempotencyKey: keyA, transactionId: submitted.data.transactionId, note: null }),
      approve({ idempotencyKey: keyB, transactionId: submitted.data.transactionId, note: null }),
    ])
    const successes = [left, right].filter((item) => item.ok)
    expect(successes.length).toBeGreaterThanOrEqual(1)
    expect(await balance()).toBe(before + 2_200)
    expect((await db().collection('paymentAllocations').where('obligationId', '==', obligationId).get()).size).toBe(1)
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(submitted.data.transactionId)).get()).exists).toBe(true)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(0)
  })

  it('staff submit remains allowed when the reconciliation flag is absent', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 700)
    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: FieldValue.delete() })
    const before = await balance()
    const submitted = await receive(
      paymentBody({ amountPaise: 700, lines: [{ obligationId, amountPaise: 700 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    const posted = await approve({
      idempotencyKey: uuid(),
      transactionId: submitted.data.transactionId,
      note: null,
    })
    expect(posted.ok).toBe(true)
    expect(await balance()).toBe(before + 700)
  })

  it('denies staff approve and reject', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 500)
    const submitted = await receive(
      paymentBody({ amountPaise: 500, lines: [{ obligationId, amountPaise: 500 }] }),
      staffPayViewToken,
    )
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    const before = await balance()
    const approveDenied = await approve(
      { idempotencyKey: uuid(), transactionId: submitted.data.transactionId, note: null },
      staffPayViewToken,
    )
    expect(approveDenied.ok).toBe(false)
    if (approveDenied.ok) return
    expect(approveDenied.code).toBe('admin_required')
    const rejectDenied = await reject(
      { idempotencyKey: uuid(), transactionId: submitted.data.transactionId, reason: 'No' },
      staffPayViewToken,
    )
    expect(rejectDenied.ok).toBe(false)
    if (rejectDenied.ok) return
    expect(rejectDenied.code).toBe('admin_required')
    expect(await balance()).toBe(before)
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
