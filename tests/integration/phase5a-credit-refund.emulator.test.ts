/**
 * @vitest-environment node
 *
 * Stage 5A Step 5 — Admin customer-credit refunds (T43 + edge cases).
 * Isolated emulator only: auth 9391, firestore 8491, functions 5101.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
import {
  customerCreditObligationId,
  customerCreditRefundLedgerId,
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
const SESSION = 'sess_5a_step5'
const GENERATION = 'gen_5a_step5'
const ACCOUNT = 'acct_cash_5a5'
const ACCOUNT_NO_BAL = 'acct_nobal_5a5'
const CUSTOMER = 'cust_step5_meera'

type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; status: string; code: string | null }

function uuid(): string {
  return crypto.randomUUID()
}

describe('Stage 5A Step 5 customer credit refunds (isolated emulator)', () => {
  let app: App
  let adminToken = ''
  let staffToken = ''
  let today = ''
  const createdDocPaths: Array<{ collection: string; id: string }> = []

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5a-step5-${Date.now()}`)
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

    await ensureUser('admin.5a.step5@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.5a.step5@users.hisab.internal', 'Staff@123', 'staff', {
      'payments.create': true,
      'customers.view': true,
    })

    adminToken = await signIn('admin.5a.step5@users.hisab.internal', 'Admin@123')
    staffToken = await signIn('staff.5a.step5@users.hisab.internal', 'Staff@123')

    await db.collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: today,
      paymentMethods: [{ id: 'method_cash_5a5', name: 'Cash', kind: 'cash', active: true }],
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
      balancePaise: 800_000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    await db.collection('customers').doc(CUSTOMER).set({
      status: 'active',
      displayName: 'Meera Step5',
      consumerNumber: 'C-5A5',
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
        customerName: 'Meera Step5',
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

  async function putMoney(id: string, outstanding: number) {
    track('obligations', id)
    await db().collection('obligations').doc(id).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER,
      customerKind: 'registered',
      customerName: 'Meera Step5',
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
    })
  }

  function refundBody(input: {
    amountPaise: number
    customerId?: string
    destinationAccountId?: string
    reason?: string
    businessDate?: string
    idempotencyKey?: string
    transactionId?: string
  }) {
    return {
      idempotencyKey: input.idempotencyKey ?? uuid(),
      transactionId: input.transactionId ?? uuid(),
      customerId: input.customerId ?? CUSTOMER,
      destinationAccountId: input.destinationAccountId ?? ACCOUNT,
      amountPaise: input.amountPaise,
      businessDate: input.businessDate ?? today,
      reason: input.reason ?? 'Customer requested cash refund',
    }
  }

  async function refund(body: Record<string, unknown>, token: string | null) {
    return callFunction<{
      transactionId: string
      reused: boolean
      status: string
      amountPaise: number
      customerId: string
      destinationAccountId: string
      creditObligationId: string
    }>('refundCustomerCredit', body, token)
  }

  async function creditState(customerId = CUSTOMER) {
    const snap = await db().collection('obligations').doc(customerCreditObligationId(customerId)).get()
    return snap.exists ? (snap.data() ?? null) : null
  }

  it('T43 full Admin refund debits destination, reduces credit, ledger is not expense', async () => {
    await putCredit(CUSTOMER, 5_000)
    const moneyId = `money_${uuid()}`
    await putMoney(moneyId, 2_000)
    const beforeBal = await balance()
    const body = refundBody({ amountPaise: 5_000 })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(body.transactionId))

    const result = await refund(
      {
        ...body,
        destinationName: 'Spoof',
        customerSnapshot: { displayName: 'Fake' },
        creditOutstandingPaise: 1,
      },
      adminToken,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.status).toBe('posted')
    expect(result.data.amountPaise).toBe(5_000)
    expect(await balance()).toBe(beforeBal - 5_000)

    const tx = await db().collection('transactions').doc(result.data.transactionId).get()
    expect(tx.data()?.type).toBe('customer_credit_refund')
    expect(tx.data()?.approval).toBe('not_required')
    expect(tx.data()?.customerSnapshot).toEqual({ displayName: 'Meera Step5', consumerNumber: 'C-5A5' })
    expect(tx.data()?.financePayload?.destinationName).toBe('Cash drawer')
    expect(tx.data()?.financePayload?.reason).toBe('Customer requested cash refund')
    expect(tx.data()?.financePayload?.ledgerEntryId).toBe(
      customerCreditRefundLedgerId(result.data.transactionId),
    )
    expect((await db().collection('payments').doc(result.data.transactionId).get()).exists).toBe(false)
    expect((await db().collection('approvalRequests').doc(result.data.transactionId).get()).exists).toBe(false)

    const ledger = await db()
      .collection('financialLedger')
      .doc(customerCreditRefundLedgerId(result.data.transactionId))
      .get()
    expect(ledger.exists).toBe(true)
    expect(ledger.data()?.entryClass).toBe('customer_credit_refund')
    expect(ledger.data()?.direction).toBe('debit')
    expect(ledger.data()?.amountPaise).toBe(5_000)
    expect(ledger.data()?.entryClass).not.toBe('expense')
    expect(ledger.data()?.entryClass).not.toBe('operating_expense')

    const credit = await creditState()
    expect(credit?.outstandingAmountPaise).toBe(0)
    expect(credit?.settledAmountPaise).toBe(5_000)
    expect(credit?.status).toBe('settled')

    // Unrelated money obligation and inventory untouched.
    expect((await db().collection('obligations').doc(moneyId).get()).data()?.outstandingAmountPaise).toBe(2_000)
    expect((await db().collection('stockBalances').doc('any').get()).exists).toBe(false)
  })

  it('partial refund leaves credit open and debits destination once', async () => {
    await putCredit(CUSTOMER, 8_000)
    const beforeBal = await balance()
    const body = refundBody({ amountPaise: 3_000, reason: 'Partial cash return' })
    track('transactions', body.transactionId)
    track('idempotencyRecords', body.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(body.transactionId))

    const result = await refund(body, adminToken)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(await balance()).toBe(beforeBal - 3_000)
    const credit = await creditState()
    expect(credit?.outstandingAmountPaise).toBe(5_000)
    expect(credit?.settledAmountPaise).toBe(3_000)
    expect(credit?.status).toBe('open')
  })

  it('rejects refund without a meaningful reason; no financial writes', async () => {
    await putCredit(CUSTOMER, 2_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = refundBody({ amountPaise: 1_000, reason: 'ab' })
    track('transactions', body.transactionId)
    const result = await refund(body, adminToken)
    expect(result.ok).toBe(false)
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    expect(
      (await db().collection('financialLedger').doc(customerCreditRefundLedgerId(body.transactionId)).get())
        .exists,
    ).toBe(false)
    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
  })

  it('denies staff and unauthenticated refund attempts', async () => {
    await putCredit(CUSTOMER, 1_500)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = refundBody({ amountPaise: 1_000 })
    track('transactions', body.transactionId)

    const staffDenied = await refund(body, staffToken)
    expect(staffDenied.ok).toBe(false)
    if (!staffDenied.ok) {
      expect(staffDenied.status === 'PERMISSION_DENIED' || /admin/i.test(staffDenied.message)).toBe(true)
    }

    const unauth = await refund(body, null)
    expect(unauth.ok).toBe(false)

    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
  })

  it('rejects invalid customer and missing credit obligation without writes', async () => {
    const beforeBal = await balance()
    const missingCustomer = refundBody({
      amountPaise: 500,
      customerId: `cust_missing_${uuid().slice(0, 8)}`,
    })
    track('transactions', missingCustomer.transactionId)
    const badCustomer = await refund(missingCustomer, adminToken)
    expect(badCustomer.ok).toBe(false)
    if (!badCustomer.ok) expect(badCustomer.code).toBe('customer_not_eligible')
    expect((await db().collection('transactions').doc(missingCustomer.transactionId).get()).exists).toBe(false)

    const cust = `cust_nocredit_${uuid().slice(0, 8)}`
    track('customers', cust)
    await db().collection('customers').doc(cust).set({
      status: 'active',
      displayName: 'No Credit',
      consumerNumber: 'C-NC',
    })
    const noCreditBody = refundBody({ amountPaise: 500, customerId: cust })
    track('transactions', noCreditBody.transactionId)
    const noCredit = await refund(noCreditBody, adminToken)
    expect(noCredit.ok).toBe(false)
    if (!noCredit.ok) expect(noCredit.code).toBe('credit_insufficient')
    expect(await balance()).toBe(beforeBal)
    expect(
      (await db().collection('financialLedger').doc(customerCreditRefundLedgerId(noCreditBody.transactionId)).get())
        .exists,
    ).toBe(false)
  })

  it('rejects refund exceeding available credit', async () => {
    await putCredit(CUSTOMER, 1_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = refundBody({ amountPaise: 1_001 })
    track('transactions', body.transactionId)
    const result = await refund(body, adminToken)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('credit_insufficient')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
  })

  it('blocks destination with needsReconciliation === true; allows false and absent', async () => {
    await putCredit(CUSTOMER, 4_000)
    const beforeBal = await balance()

    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: true })
    const blockedBody = refundBody({ amountPaise: 500, reason: 'Blocked by reconciliation' })
    track('transactions', blockedBody.transactionId)
    const blocked = await refund(blockedBody, adminToken)
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.code).toBe('destination_needs_reconciliation')
    expect(await balance()).toBe(beforeBal)
    expect((await db().collection('transactions').doc(blockedBody.transactionId).get()).exists).toBe(false)

    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: false })
    const okFalse = refundBody({ amountPaise: 500, reason: 'Flag false allowed' })
    track('transactions', okFalse.transactionId)
    track('idempotencyRecords', okFalse.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(okFalse.transactionId))
    const allowedFalse = await refund(okFalse, adminToken)
    expect(allowedFalse.ok).toBe(true)

    await db().collection('financialBalances').doc(ACCOUNT).update({
      needsReconciliation: FieldValue.delete(),
    })
    const okAbsent = refundBody({ amountPaise: 500, reason: 'Absent flag allowed' })
    track('transactions', okAbsent.transactionId)
    track('idempotencyRecords', okAbsent.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(okAbsent.transactionId))
    const allowedAbsent = await refund(okAbsent, adminToken)
    expect(allowedAbsent.ok).toBe(true)

    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: false })
  })

  it('rejects missing destination balance document', async () => {
    await putCredit(CUSTOMER, 2_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()
    const body = refundBody({
      amountPaise: 500,
      destinationAccountId: ACCOUNT_NO_BAL,
      reason: 'Missing balance doc',
    })
    track('transactions', body.transactionId)
    const result = await refund(body, adminToken)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('destination_balance_missing')
    expect((await db().collection('transactions').doc(body.transactionId).get()).exists).toBe(false)
    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
  })

  it('rejects invalid amount and business date with no financial writes', async () => {
    await putCredit(CUSTOMER, 2_000)
    const beforeBal = await balance()
    const creditBefore = await creditState()

    const zeroAmount = refundBody({ amountPaise: 0 as unknown as number, reason: 'Zero amount' })
    track('transactions', zeroAmount.transactionId)
    const badAmount = await refund(zeroAmount, adminToken)
    expect(badAmount.ok).toBe(false)

    const badDate = refundBody({ amountPaise: 500, businessDate: '2099-01-01', reason: 'Future date' })
    track('transactions', badDate.transactionId)
    const future = await refund(badDate, adminToken)
    expect(future.ok).toBe(false)
    if (!future.ok) expect(future.code).toBe('opening_or_date_invalid')

    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
    expect((await db().collection('transactions').doc(badDate.transactionId).get()).exists).toBe(false)
  })

  it('same-key replay causes no duplicate effects; different hash conflicts', async () => {
    await putCredit(CUSTOMER, 6_000)
    const key = uuid()
    const txId = uuid()
    track('transactions', txId)
    track('idempotencyRecords', key)
    track('financialLedger', customerCreditRefundLedgerId(txId))
    const body = refundBody({
      amountPaise: 2_000,
      reason: 'Replay safe refund',
      idempotencyKey: key,
      transactionId: txId,
    })
    const first = await refund(body, adminToken)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const balAfter = await balance()
    const creditAfter = await creditState()

    const replay = await refund(body, adminToken)
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)
    expect(await balance()).toBe(balAfter)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditAfter?.outstandingAmountPaise)

    const conflict = await refund({ ...body, reason: 'Different reason same key' }, adminToken)
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) expect(conflict.code).toBe('idempotency_conflict')
    expect(await balance()).toBe(balAfter)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditAfter?.outstandingAmountPaise)
  })

  it('concurrent refund attempts post exactly once', async () => {
    await putCredit(CUSTOMER, 2_500)
    const beforeBal = await balance()
    const bodyA = refundBody({ amountPaise: 2_500, reason: 'Concurrent A' })
    const bodyB = refundBody({ amountPaise: 2_500, reason: 'Concurrent B' })
    track('transactions', bodyA.transactionId)
    track('transactions', bodyB.transactionId)
    track('idempotencyRecords', bodyA.idempotencyKey)
    track('idempotencyRecords', bodyB.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(bodyA.transactionId))
    track('financialLedger', customerCreditRefundLedgerId(bodyB.transactionId))

    const [a, b] = await Promise.all([refund(bodyA, adminToken), refund(bodyB, adminToken)])
    const successes = [a, b].filter((row) => row.ok)
    const failures = [a, b].filter((row) => !row.ok)
    expect(successes.length).toBe(1)
    expect(failures.length).toBe(1)
    if (!failures[0].ok) expect(failures[0].code).toBe('credit_insufficient')
    expect(await balance()).toBe(beforeBal - 2_500)
    expect((await creditState())?.outstandingAmountPaise).toBe(0)
    expect((await creditState())?.status).toBe('settled')
  })

  it('reused transaction id with a different idempotency key is rejected', async () => {
    await putCredit(CUSTOMER, 3_000)
    const txId = uuid()
    const first = refundBody({
      amountPaise: 1_000,
      reason: 'First refund',
      transactionId: txId,
    })
    track('transactions', txId)
    track('idempotencyRecords', first.idempotencyKey)
    track('financialLedger', customerCreditRefundLedgerId(txId))
    const posted = await refund(first, adminToken)
    expect(posted.ok).toBe(true)
    if (!posted.ok) return
    const balAfter = await balance()
    const creditAfter = await creditState()

    const reused = refundBody({
      amountPaise: 1_000,
      reason: 'Reuse tx id',
      transactionId: txId,
      idempotencyKey: uuid(),
    })
    track('idempotencyRecords', reused.idempotencyKey)
    const result = await refund(reused, adminToken)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('transaction_id_used')
    expect(await balance()).toBe(balAfter)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditAfter?.outstandingAmountPaise)
  })

  it('orphan ledger entry is rejected before financial writes', async () => {
    await putCredit(CUSTOMER, 4_000)
    const txId = uuid()
    const key = uuid()
    const ledgerId = customerCreditRefundLedgerId(txId)
    track('transactions', txId)
    track('idempotencyRecords', key)
    track('financialLedger', ledgerId)
    await db().collection('financialLedger').doc(ledgerId).set({
      entryId: ledgerId,
      accountId: ACCOUNT,
      amountPaise: 4_000,
      direction: 'debit',
      entryClass: 'customer_credit_refund',
      businessDate: today,
      transactionId: txId,
      recordScope: 'operational',
      createdBy: 'orphan',
    })
    const beforeBal = await balance()
    const creditBefore = await creditState()

    const result = await refund(
      refundBody({
        amountPaise: 4_000,
        reason: 'Orphan ledger conflict',
        transactionId: txId,
        idempotencyKey: key,
      }),
      adminToken,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('ledger_conflict')
    expect((await db().collection('transactions').doc(txId).get()).exists).toBe(false)
    expect((await db().collection('idempotencyRecords').doc(key).get()).exists).toBe(false)
    expect(await balance()).toBe(beforeBal)
    expect((await creditState())?.outstandingAmountPaise).toBe(creditBefore?.outstandingAmountPaise)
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
