/**
 * @vitest-environment node
 *
 * Stage 5A Step 2 — Admin customer-payment posting.
 * Isolated emulator only: auth 9391, firestore 8491, functions 5101.
 * Refuses the shared ports 8081 / 9099 / 5001 and the Stage 5F.3 ports.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { buildLedgerContentHash } from '../../functions/src/finance/ledger-write'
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
const SESSION = 'sess_5a_step2'
const GENERATION = 'gen_5a_step2'
const METHOD = 'method_cash_5a'
const METHOD_UPI = 'method_upi_5a'
const ACCOUNT = 'acct_cash_5a'
const ACCOUNT_NO_BAL = 'acct_nobal_5a'
const CUSTOMER = 'cust_rama_5a'
const OTHER = 'cust_other_5a'
const INACTIVE = 'cust_inactive_5a'

type CallResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; status: string; code: string | null }

type Posted = {
  ok: boolean
  reused: boolean
  transactionId: string
  amountPaise: number
  creditCreatedPaise: number
}

function shiftIso(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number)
  const utc = new Date(Date.UTC(year, month - 1, day + days))
  return utc.toISOString().slice(0, 10)
}

function uuid(): string {
  return crypto.randomUUID()
}

describe('Stage 5A Step 2 admin customer payments (isolated emulator)', () => {
  let app: App
  let adminToken = ''
  let otherAdminToken = ''
  let staffPayToken = ''
  let staffDeniedToken = ''
  let today = ''

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5a-step2-${Date.now()}`)
    const db = getFirestore(app)
    const auth = getAuth(app)
    today = todayHisabBusinessDate()

    async function ensureUser(email: string, password: string, role: 'admin' | 'staff', paymentsCreate = false) {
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
          permissions: { 'payments.create': paymentsCreate, 'customers.view': false },
        })
      }
      return user.uid
    }

    await ensureUser('admin.5a.step2@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('admin2.5a.step2@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.pay.5a.step2@users.hisab.internal', 'Staff@123', 'staff', true)
    await ensureUser('staff.none.5a.step2@users.hisab.internal', 'Staff@123', 'staff', false)

    adminToken = await signIn('admin.5a.step2@users.hisab.internal', 'Admin@123')
    otherAdminToken = await signIn('admin2.5a.step2@users.hisab.internal', 'Admin@123')
    staffPayToken = await signIn('staff.pay.5a.step2@users.hisab.internal', 'Staff@123')
    staffDeniedToken = await signIn('staff.none.5a.step2@users.hisab.internal', 'Staff@123')

    await db.collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      financialOpeningDate: today,
      paymentMethods: [
        { id: METHOD, name: 'Cash', kind: 'cash', active: true },
        { id: METHOD_UPI, name: 'UPI', kind: 'upi', active: true },
      ],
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
      balancePaise: 100_000,
      publishedSessionId: SESSION,
      publishedGenerationId: GENERATION,
      needsReconciliation: false,
      reconciliationReason: null,
    })
    await db.collection('customers').doc(CUSTOMER).set({
      status: 'active',
      displayName: 'Rama Das',
      firstName: 'Spoof',
      lastName: 'Name',
      consumerNumber: 'C-100',
    })
    await db.collection('customers').doc(OTHER).set({
      status: 'active',
      displayName: 'Other Customer',
      consumerNumber: 'C-200',
    })
    await db.collection('customers').doc(INACTIVE).set({
      status: 'inactive',
      displayName: 'Inactive Customer',
      consumerNumber: 'C-300',
    })
  })

  afterAll(async () => {
    if (getApps().some((item) => item.name === app?.name)) await deleteApp(app)
  })

  function db() {
    return getFirestore(app)
  }

  async function balance(): Promise<number> {
    const snap = await db().collection('financialBalances').doc(ACCOUNT).get()
    return Number(snap.data()?.balancePaise ?? 0)
  }

  async function putMoney(id: string, outstanding: number, extra: Record<string, unknown> = {}) {
    await db().collection('obligations').doc(id).set({
      kind: 'money',
      status: 'open',
      customerId: CUSTOMER,
      customerKind: 'registered',
      customerName: 'Rama Das',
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
    businessDate?: string
    destinationAccountId?: string
    paymentMethodId?: string
    idempotencyKey?: string
    transactionId?: string
    extra?: Record<string, unknown>
  }) {
    const customerKind = input.customerKind ?? 'registered'
    return {
      idempotencyKey: input.idempotencyKey ?? uuid(),
      transactionId: input.transactionId ?? uuid(),
      customerKind,
      customerId: customerKind === 'registered' ? input.customerId ?? CUSTOMER : null,
      customCustomerName: customerKind === 'custom' ? input.customCustomerName ?? null : null,
      amountPaise: input.amountPaise,
      paymentMethodId: input.paymentMethodId ?? METHOD,
      destinationAccountId: input.destinationAccountId ?? ACCOUNT,
      businessDate: input.businessDate ?? today,
      note: null,
      reference: null,
      proposedAllocations: input.lines,
      ...(input.extra ?? {}),
    }
  }

  async function pay(body: Record<string, unknown>, token: string | null = adminToken) {
    return callFunction<Posted>('receiveCustomerPayment', body, token)
  }

  it('T37 full payment settles the obligation and credits the destination once', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000)
    const before = await balance()
    const creditBeforeSnap = await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER)).get()
    const creditBefore = Number(creditBeforeSnap.data()?.outstandingAmountPaise ?? 0)
    const body = paymentBody({
      amountPaise: 8_000,
      lines: [{ obligationId, amountPaise: 8_000 }],
      extra: {
        creditCreatedPaise: 99_999,
        customerSnapshot: { displayName: 'Spoofed', consumerNumber: '999' },
        destinationName: 'Fake cash',
      },
    })
    const result = await pay(body)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.reused).toBe(false)
    expect(result.data.creditCreatedPaise).toBe(0)
    expect(await balance()).toBe(before + 8_000)

    const posted = await db().collection('transactions').doc(result.data.transactionId).get()
    expect(posted.data()?.type).toBe('customer_payment')
    expect(posted.data()?.status).toBe('posted')
    expect(posted.data()?.approval).toBe('not_required')
    expect(posted.data()?.customerSnapshot).toEqual({ displayName: 'Rama Das', consumerNumber: 'C-100' })
    expect(posted.data()?.financePayload?.destinationName).toBe('Cash drawer')
    expect(posted.data()?.financePayload?.creditCreatedPaise).toBe(0)
    expect(posted.data()?.financePayload?.ledgerEntryId).toBe(customerPaymentLedgerId(result.data.transactionId))

    const ledger = await db().collection('financialLedger').doc(customerPaymentLedgerId(result.data.transactionId)).get()
    expect(ledger.data()?.entryClass).toBe('customer_payment')
    expect(ledger.data()?.direction).toBe('credit')
    expect(ledger.data()?.amountPaise).toBe(8_000)
    expect(ledger.data()?.obligationId).toBe(obligationId)

    const allocation = await db().collection('paymentAllocations').doc(paymentAllocationId(result.data.transactionId, obligationId)).get()
    expect(allocation.data()?.amountPaise).toBe(8_000)
    const obligation = await db().collection('obligations').doc(obligationId).get()
    expect(obligation.data()?.status).toBe('settled')
    expect(obligation.data()?.outstandingAmountPaise).toBe(0)
    expect(obligation.data()?.settledAmountPaise).toBe(8_000)
    expect((await db().collection('approvalRequests').doc(result.data.transactionId).get()).exists).toBe(false)
    expect((await db().collection('payments').doc(result.data.transactionId).get()).exists).toBe(false)
    const credit = await db().collection('obligations').doc(customerCreditObligationId(CUSTOMER)).get()
    expect(credit.data()?.outstandingAmountPaise ?? 0).toBe(creditBefore)
  })

  it('T38 partial payment leaves the obligation partial and does not create credit', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000)
    const before = await balance()
    const result = await pay(paymentBody({ amountPaise: 3_000, lines: [{ obligationId, amountPaise: 3_000 }] }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.creditCreatedPaise).toBe(0)
    expect(await balance()).toBe(before + 3_000)
    const obligation = await db().collection('obligations').doc(obligationId).get()
    expect(obligation.data()?.status).toBe('partial')
    expect(obligation.data()?.outstandingAmountPaise).toBe(5_000)
    expect(obligation.data()?.settledAmountPaise).toBe(3_000)
  })

  it('T39 several allocations commit together', async () => {
    const first = `money_${uuid()}`
    const second = `money_${uuid()}`
    await putMoney(first, 4_000)
    await putMoney(second, 2_500)
    const before = await balance()
    const result = await pay(
      paymentBody({
        amountPaise: 6_500,
        lines: [
          { obligationId: first, amountPaise: 4_000 },
          { obligationId: second, amountPaise: 2_500 },
        ],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(await balance()).toBe(before + 6_500)
    expect((await db().collection('obligations').doc(first).get()).data()?.status).toBe('settled')
    expect((await db().collection('obligations').doc(second).get()).data()?.status).toBe('settled')
    const ledger = await db().collection('financialLedger').doc(customerPaymentLedgerId(result.data.transactionId)).get()
    expect(ledger.data()?.obligationId).toBeNull()
    expect(ledger.data()?.amountPaise).toBe(6_500)
  })

  it('T40 registered remainder becomes one running credit and the destination receives the full amount', async () => {
    const customerId = `cust_${uuid().replace(/-/g, '').slice(0, 20)}`
    await db().collection('customers').doc(customerId).set({
      status: 'active',
      displayName: 'Credit Customer',
      consumerNumber: 'C-440',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000, { customerId, customerName: 'Credit Customer' })
    const before = await balance()
    const result = await pay(
      paymentBody({
        customerId,
        amountPaise: 10_000,
        lines: [{ obligationId, amountPaise: 6_000 }],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.creditCreatedPaise).toBe(4_000)
    expect(await balance()).toBe(before + 10_000)
    const obligation = await db().collection('obligations').doc(obligationId).get()
    expect(obligation.data()?.status).toBe('partial')
    expect(obligation.data()?.outstandingAmountPaise).toBe(2_000)
    const creditId = customerCreditObligationId(customerId)
    const credit = await db().collection('obligations').doc(creditId).get()
    expect(credit.data()?.kind).toBe('customer_credit')
    expect(credit.data()?.originalAmountPaise).toBe(4_000)
    expect(credit.data()?.settledAmountPaise).toBe(0)
    expect(credit.data()?.outstandingAmountPaise).toBe(4_000)
    expect(credit.data()?.status).toBe('open')
    expect(credit.data()?.businessDate).toBe(today)

    const secondObligation = `money_${uuid()}`
    await putMoney(secondObligation, 2_000, { customerId, customerName: 'Credit Customer' })
    const mid = await balance()
    const again = await pay(
      paymentBody({
        customerId,
        amountPaise: 3_500,
        lines: [{ obligationId: secondObligation, amountPaise: 2_000 }],
      }),
    )
    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.data.creditCreatedPaise).toBe(1_500)
    expect(await balance()).toBe(mid + 3_500)
    const creditAgain = await db().collection('obligations').doc(creditId).get()
    expect(creditAgain.data()?.originalAmountPaise).toBe(5_500)
    expect(creditAgain.data()?.outstandingAmountPaise).toBe(5_500)
    expect(creditAgain.data()?.businessDate).toBe(today)
    expect(creditAgain.data()?.status).toBe('open')
  })

  it('posts an exact walk-in payment and rejects a walk-in remainder', async () => {
    const exactId = `money_${uuid()}`
    const overId = `money_${uuid()}`
    await putMoney(exactId, 4_000, {
      customerId: null,
      customerKind: 'custom',
      customerName: 'Exact Walk',
    })
    await putMoney(overId, 4_000, {
      customerId: null,
      customerKind: 'custom',
      customerName: 'Over Walk',
    })
    const before = await balance()
    const creditIdsBefore = new Set(
      (await db().collection('obligations').where('kind', '==', 'customer_credit').get()).docs.map((doc) => doc.id),
    )
    const exact = await pay(
      paymentBody({
        customerKind: 'custom',
        customCustomerName: '  Exact   Walk ',
        amountPaise: 4_000,
        lines: [{ obligationId: exactId, amountPaise: 4_000 }],
      }),
    )
    expect(exact.ok).toBe(true)
    if (!exact.ok) return
    expect(exact.data.creditCreatedPaise).toBe(0)
    const posted = await db().collection('transactions').doc(exact.data.transactionId).get()
    expect(posted.data()?.customerId).toBeNull()
    expect(posted.data()?.customerKind).toBe('custom')
    expect(posted.data()?.customerSnapshot).toEqual({ displayName: 'Exact Walk', consumerNumber: null })
    expect((await db().collection('obligations').doc(exactId).get()).data()?.status).toBe('settled')

    const over = await pay(
      paymentBody({
        customerKind: 'custom',
        customCustomerName: 'Over Walk',
        amountPaise: 5_000,
        lines: [{ obligationId: overId, amountPaise: 4_000 }],
      }),
    )
    expect(over.ok).toBe(false)
    if (over.ok) return
    expect(over.code).toBe('walk_in_overpayment')
    expect(await balance()).toBe(before + 4_000)
    expect((await db().collection('obligations').doc(overId).get()).data()?.outstandingAmountPaise).toBe(4_000)
    const creditIdsAfter = new Set(
      (await db().collection('obligations').where('kind', '==', 'customer_credit').get()).docs.map((doc) => doc.id),
    )
    expect(creditIdsAfter).toEqual(creditIdsBefore)
  })

  it('T48 rejects a duplicate obligation id before any financial write', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000)
    const before = await balance()
    const transactionId = uuid()
    const result = await pay(
      paymentBody({
        transactionId,
        amountPaise: 8_000,
        lines: [
          { obligationId, amountPaise: 4_000 },
          { obligationId, amountPaise: 4_000 },
        ],
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('duplicate_allocation_target')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(transactionId).get()).exists).toBe(false)
    expect((await db().collection('paymentAllocations').doc(paymentAllocationId(transactionId, obligationId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(8_000)
  })

  it('rejects an allocation above outstanding and a mismatched payer', async () => {
    const high = `money_${uuid()}`
    const foreign = `money_${uuid()}`
    await putMoney(high, 8_000)
    await putMoney(foreign, 8_000, { customerId: OTHER, customerName: 'Other Customer' })
    const before = await balance()
    const tooHigh = await pay(paymentBody({ amountPaise: 9_000, lines: [{ obligationId: high, amountPaise: 9_000 }] }))
    expect(tooHigh.ok).toBe(false)
    if (tooHigh.ok) return
    expect(tooHigh.code).toBe('obligation_changed')
    const mismatch = await pay(paymentBody({ amountPaise: 8_000, lines: [{ obligationId: foreign, amountPaise: 8_000 }] }))
    expect(mismatch.ok).toBe(false)
    if (mismatch.ok) return
    expect(mismatch.code).toBe('customer_mismatch')
    expect(await balance()).toBe(before)
    expect((await db().collection('obligations').doc(high).get()).data()?.outstandingAmountPaise).toBe(8_000)
    expect((await db().collection('obligations').doc(foreign).get()).data()?.outstandingAmountPaise).toBe(8_000)
  })

  it('D10 accepts a published opening receivable and rejects an unpublished one', async () => {
    const published = `money_${uuid()}`
    const unpublished = `money_${uuid()}`
    await putMoney(published, 2_000, {
      recordScope: 'opening',
      openingSessionId: SESSION,
      openingGenerationId: GENERATION,
    })
    await putMoney(unpublished, 2_000, {
      recordScope: 'opening',
      openingSessionId: SESSION,
      openingGenerationId: 'gen_unpublished',
    })
    const before = await balance()
    const ok = await pay(paymentBody({ amountPaise: 2_000, lines: [{ obligationId: published, amountPaise: 2_000 }] }))
    expect(ok.ok).toBe(true)
    const rejected = await pay(paymentBody({ amountPaise: 2_000, lines: [{ obligationId: unpublished, amountPaise: 2_000 }] }))
    expect(rejected.ok).toBe(false)
    if (rejected.ok) return
    expect(rejected.code).toBe('opening_or_date_invalid')
    expect(await balance()).toBe(before + 2_000)
    expect((await db().collection('obligations').doc(unpublished).get()).data()?.outstandingAmountPaise).toBe(2_000)
  })

  it('rejects an empty-cylinder allocation target', async () => {
    const obligationId = `empty_${uuid()}`
    await putMoney(obligationId, 1, { kind: 'empty_cylinder', originalAmountPaise: 1, outstandingAmountPaise: 1 })
    const before = await balance()
    const result = await pay(paymentBody({ amountPaise: 1, lines: [{ obligationId, amountPaise: 1 }] }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('allocation_not_money')
    expect(await balance()).toBe(before)
  })

  it('blocks posting only when needsReconciliation is exactly true', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 1_000)
    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: true })
    const before = await balance()
    const blocked = await pay(paymentBody({ amountPaise: 1_000, lines: [{ obligationId, amountPaise: 1_000 }] }))
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.code).toBe('destination_needs_reconciliation')
    expect(await balance()).toBe(before)
    expect((await db().collection('financialBalances').doc(ACCOUNT).get()).data()?.needsReconciliation).toBe(true)

    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: false })
    const allowed = await pay(paymentBody({ amountPaise: 1_000, lines: [{ obligationId, amountPaise: 1_000 }] }))
    expect(allowed.ok).toBe(true)
    expect(await balance()).toBe(before + 1_000)

    const absentId = `money_${uuid()}`
    await putMoney(absentId, 500)
    await db().collection('financialBalances').doc(ACCOUNT).update({ needsReconciliation: FieldValue.delete() })
    const absentBefore = await balance()
    const absent = await pay(paymentBody({ amountPaise: 500, lines: [{ obligationId: absentId, amountPaise: 500 }] }))
    expect(absent.ok).toBe(true)
    expect(await balance()).toBe(absentBefore + 500)
  })

  it('rejects a missing destination balance document', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 700)
    const before = await balance()
    const transactionId = uuid()
    const result = await pay(
      paymentBody({
        transactionId,
        amountPaise: 700,
        destinationAccountId: ACCOUNT_NO_BAL,
        lines: [{ obligationId, amountPaise: 700 }],
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('destination_balance_missing')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(transactionId).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.outstandingAmountPaise).toBe(700)
  })

  it('rolls back every effect when one allocation in the set does not fit', async () => {
    const first = `money_${uuid()}`
    const second = `money_${uuid()}`
    await putMoney(first, 5_000)
    await putMoney(second, 1_000)
    const before = await balance()
    const transactionId = uuid()
    const result = await pay(
      paymentBody({
        transactionId,
        amountPaise: 8_000,
        lines: [
          { obligationId: first, amountPaise: 5_000 },
          { obligationId: second, amountPaise: 3_000 },
        ],
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('obligation_changed')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(transactionId).get()).exists).toBe(false)
    expect((await db().collection('financialLedger').doc(customerPaymentLedgerId(transactionId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(first).get()).data()?.outstandingAmountPaise).toBe(5_000)
    expect((await db().collection('obligations').doc(second).get()).data()?.outstandingAmountPaise).toBe(1_000)
  })

  it('T44 concurrent payments cannot over-settle one obligation', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000)
    const before = await balance()
    const [left, right] = await Promise.all([
      pay(paymentBody({ amountPaise: 8_000, lines: [{ obligationId, amountPaise: 8_000 }] })),
      pay(paymentBody({ amountPaise: 8_000, lines: [{ obligationId, amountPaise: 8_000 }] })),
    ])
    const successes = [left, right].filter((item) => item.ok)
    const failures = [left, right].filter((item) => !item.ok)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    if (failures[0].ok) return
    expect(failures[0].code).toBe('obligation_changed')
    expect(await balance()).toBe(before + 8_000)
    const obligation = await db().collection('obligations').doc(obligationId).get()
    expect(obligation.data()?.outstandingAmountPaise).toBe(0)
    expect(obligation.data()?.settledAmountPaise).toBe(8_000)
    const allocations = await db().collection('paymentAllocations').where('obligationId', '==', obligationId).get()
    expect(allocations.size).toBe(1)
  })

  it('replays the same idempotency key and conflicts when the hash changes', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000)
    const before = await balance()
    const body = paymentBody({ amountPaise: 4_000, lines: [{ obligationId, amountPaise: 4_000 }] })
    const first = await pay(body)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = await pay(body)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.data.reused).toBe(true)
    expect(second.data.transactionId).toBe(first.data.transactionId)
    expect(await balance()).toBe(before + 4_000)

    const conflict = await pay({ ...body, amountPaise: 3_000, proposedAllocations: [{ obligationId, amountPaise: 3_000 }] })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.code).toBe('idempotency_conflict')
    expect(await balance()).toBe(before + 4_000)

    const otherActor = await pay(body, otherAdminToken)
    expect(otherActor.ok).toBe(false)
    if (otherActor.ok) return
    expect(otherActor.status).toBe('PERMISSION_DENIED')
  })

  it('denies staff without payments.create and unauthenticated callers before any payment write', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 900)
    const before = await balance()
    const deniedBody = paymentBody({ amountPaise: 900, lines: [{ obligationId, amountPaise: 900 }] })
    const denied = await pay(deniedBody, staffDeniedToken)
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.status).toBe('PERMISSION_DENIED')
    const anonymous = await pay(paymentBody({ amountPaise: 900, lines: [{ obligationId, amountPaise: 900 }] }), null)
    expect(anonymous.ok).toBe(false)
    if (anonymous.ok) return
    expect(anonymous.status).toBe('UNAUTHENTICATED')
    expect(await balance()).toBe(before)
    expect((await db().collection('transactions').doc(String(deniedBody.transactionId)).get()).exists).toBe(false)
    expect((await db().collection('obligations').doc(obligationId).get()).data()?.status).toBe('open')
    // staffPayToken is covered by Stage 5A Step 3 pending-submission tests
    void staffPayToken
  })

  it('rejects a business date before opening or after today', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 600)
    const before = await balance()
    const past = await pay(
      paymentBody({
        amountPaise: 600,
        businessDate: shiftIso(today, -1),
        lines: [{ obligationId, amountPaise: 600 }],
      }),
    )
    const future = await pay(
      paymentBody({
        amountPaise: 600,
        businessDate: shiftIso(today, 1),
        lines: [{ obligationId, amountPaise: 600 }],
      }),
    )
    expect(past.ok).toBe(false)
    expect(future.ok).toBe(false)
    if (past.ok || future.ok) return
    expect(past.code).toBe('opening_or_date_invalid')
    expect(future.code).toBe('opening_or_date_invalid')
    expect(await balance()).toBe(before)
  })

  it('rejects an incompatible destination and an allocation total above the payment', async () => {
    const first = `money_${uuid()}`
    const second = `money_${uuid()}`
    await putMoney(first, 4_000)
    await putMoney(second, 4_000)
    const before = await balance()
    const incompatible = await pay(
      paymentBody({
        paymentMethodId: METHOD_UPI,
        amountPaise: 4_000,
        lines: [{ obligationId: first, amountPaise: 4_000 }],
      }),
    )
    expect(incompatible.ok).toBe(false)
    if (incompatible.ok) return
    expect(incompatible.code).toBe('destination_not_eligible')
    const over = await pay(
      paymentBody({
        amountPaise: 5_000,
        lines: [
          { obligationId: first, amountPaise: 4_000 },
          { obligationId: second, amountPaise: 4_000 },
        ],
      }),
    )
    expect(over.ok).toBe(false)
    if (over.ok) return
    expect(over.code).toBe('allocation_exceeds_payment')
    expect(await balance()).toBe(before)
    expect((await db().collection('obligations').doc(first).get()).data()?.outstandingAmountPaise).toBe(4_000)
    expect((await db().collection('obligations').doc(second).get()).data()?.outstandingAmountPaise).toBe(4_000)
  })

  async function postedState(input: {
    transactionId: string
    obligationId: string
    idempotencyKey: string
    creditCustomerId: string
  }) {
    const database = db()
    const [balanceSnap, txSnap, ledgerSnap, allocationSnap, obligationSnap, idemSnap, creditSnap, allocations] =
      await Promise.all([
        database.collection('financialBalances').doc(ACCOUNT).get(),
        database.collection('transactions').doc(input.transactionId).get(),
        database.collection('financialLedger').doc(customerPaymentLedgerId(input.transactionId)).get(),
        database.collection('paymentAllocations').doc(paymentAllocationId(input.transactionId, input.obligationId)).get(),
        database.collection('obligations').doc(input.obligationId).get(),
        database.collection('idempotencyRecords').doc(input.idempotencyKey).get(),
        database.collection('obligations').doc(customerCreditObligationId(input.creditCustomerId)).get(),
        database.collection('paymentAllocations').where('obligationId', '==', input.obligationId).get(),
      ])
    return {
      balance: Number(balanceSnap.data()?.balancePaise ?? 0),
      transactionExists: txSnap.exists,
      ledgerExists: ledgerSnap.exists,
      ledgerAmount: Number(ledgerSnap.data()?.amountPaise ?? 0),
      allocationExists: allocationSnap.exists,
      allocationCount: allocations.size,
      outstanding: Number(obligationSnap.data()?.outstandingAmountPaise ?? 0),
      settled: Number(obligationSnap.data()?.settledAmountPaise ?? 0),
      idempotencyExists: idemSnap.exists,
      idempotencyHash: typeof idemSnap.data()?.requestHash === 'string' ? idemSnap.data()?.requestHash : null,
      idempotencyTransactionId:
        typeof idemSnap.data()?.transactionId === 'string' ? idemSnap.data()?.transactionId : null,
      creditExists: creditSnap.exists,
      creditOutstanding: Number(creditSnap.data()?.outstandingAmountPaise ?? 0),
    }
  }

  it('posts one result when two identical requests share an idempotency key', async () => {
    const customerId = `cust_${uuid().replace(/-/g, '').slice(0, 20)}`
    await db().collection('customers').doc(customerId).set({
      status: 'active',
      displayName: 'Concurrent Customer',
      consumerNumber: 'C-501',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 8_000, { customerId, customerName: 'Concurrent Customer' })
    const before = await balance()
    const body = paymentBody({
      customerId,
      amountPaise: 8_000,
      lines: [{ obligationId, amountPaise: 8_000 }],
    })
    const [left, right] = await Promise.all([pay(body), pay(body)])
    expect(left.ok && right.ok).toBe(true)
    if (!left.ok || !right.ok) return
    const posted = [left, right].filter((item) => item.data.reused === false)
    const replayed = [left, right].filter((item) => item.data.reused === true)
    expect(posted).toHaveLength(1)
    expect(replayed).toHaveLength(1)
    expect(left.data.transactionId).toBe(right.data.transactionId)
    const state = await postedState({
      transactionId: left.data.transactionId,
      obligationId,
      idempotencyKey: String(body.idempotencyKey),
      creditCustomerId: customerId,
    })
    expect(state.balance).toBe(before + 8_000)
    expect(state.transactionExists).toBe(true)
    expect(state.ledgerExists).toBe(true)
    expect(state.ledgerAmount).toBe(8_000)
    expect(state.allocationExists).toBe(true)
    expect(state.allocationCount).toBe(1)
    expect(state.outstanding).toBe(0)
    expect(state.settled).toBe(8_000)
    expect(state.idempotencyExists).toBe(true)
    expect(state.idempotencyTransactionId).toBe(left.data.transactionId)
    expect(state.creditExists).toBe(false)
  })

  it('rejects a second idempotency key that reuses a posted transaction id', async () => {
    const customerId = `cust_${uuid().replace(/-/g, '').slice(0, 20)}`
    await db().collection('customers').doc(customerId).set({
      status: 'active',
      displayName: 'Transaction Id Customer',
      consumerNumber: 'C-502',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 4_000, { customerId, customerName: 'Transaction Id Customer' })
    const before = await balance()
    const transactionId = uuid()
    const firstKey = uuid()
    const secondKey = uuid()
    const first = await pay(
      paymentBody({
        customerId,
        transactionId,
        idempotencyKey: firstKey,
        amountPaise: 4_000,
        lines: [{ obligationId, amountPaise: 4_000 }],
      }),
    )
    expect(first.ok).toBe(true)
    const second = await pay(
      paymentBody({
        customerId,
        transactionId,
        idempotencyKey: secondKey,
        amountPaise: 4_000,
        lines: [{ obligationId, amountPaise: 4_000 }],
      }),
    )
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.code).toBe('transaction_id_used')
    const state = await postedState({
      transactionId,
      obligationId,
      idempotencyKey: firstKey,
      creditCustomerId: customerId,
    })
    expect(state.balance).toBe(before + 4_000)
    expect(state.ledgerAmount).toBe(4_000)
    expect(state.allocationCount).toBe(1)
    expect(state.settled).toBe(4_000)
    expect(state.outstanding).toBe(0)
    expect(state.idempotencyTransactionId).toBe(transactionId)
    expect((await db().collection('idempotencyRecords').doc(secondKey).get()).exists).toBe(false)
    expect(state.creditExists).toBe(false)
  })

  it('rejects a pre-existing payment ledger entry that has no idempotency record', async () => {
    const customerId = `cust_${uuid().replace(/-/g, '').slice(0, 20)}`
    await db().collection('customers').doc(customerId).set({
      status: 'active',
      displayName: 'Orphan Ledger Customer',
      consumerNumber: 'C-503',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 2_500, { customerId, customerName: 'Orphan Ledger Customer' })
    const transactionId = uuid()
    const idempotencyKey = uuid()
    const before = await balance()
    const contentHash = buildLedgerContentHash({
      accountId: ACCOUNT,
      amountPaise: 2_500,
      direction: 'credit',
      entryClass: 'customer_payment',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
    })
    await db().collection('financialLedger').doc(customerPaymentLedgerId(transactionId)).set({
      accountId: ACCOUNT,
      amountPaise: 2_500,
      direction: 'credit',
      entryClass: 'customer_payment',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
      contentHash,
      customerId,
      obligationId,
    })
    const result = await pay(
      paymentBody({
        customerId,
        transactionId,
        idempotencyKey,
        amountPaise: 2_500,
        lines: [{ obligationId, amountPaise: 2_500 }],
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('ledger_conflict')
    const state = await postedState({
      transactionId,
      obligationId,
      idempotencyKey,
      creditCustomerId: customerId,
    })
    expect(state.balance).toBe(before)
    expect(state.transactionExists).toBe(false)
    expect(state.ledgerExists).toBe(true)
    expect(state.ledgerAmount).toBe(2_500)
    expect(state.allocationExists).toBe(false)
    expect(state.allocationCount).toBe(0)
    expect(state.outstanding).toBe(2_500)
    expect(state.settled).toBe(0)
    expect(state.idempotencyExists).toBe(false)
    expect(state.creditExists).toBe(false)
  })

  it('replays a stored idempotency record and conflicts when the hash differs', async () => {
    const customerId = `cust_${uuid().replace(/-/g, '').slice(0, 20)}`
    await db().collection('customers').doc(customerId).set({
      status: 'active',
      displayName: 'Replay Customer',
      consumerNumber: 'C-504',
    })
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 3_000, { customerId, customerName: 'Replay Customer' })
    const before = await balance()
    const body = paymentBody({
      customerId,
      amountPaise: 3_000,
      lines: [{ obligationId, amountPaise: 3_000 }],
    })
    const first = await pay(body)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const afterPost = await postedState({
      transactionId: first.data.transactionId,
      obligationId,
      idempotencyKey: String(body.idempotencyKey),
      creditCustomerId: customerId,
    })
    expect(afterPost.balance).toBe(before + 3_000)
    expect(afterPost.idempotencyExists).toBe(true)
    const replay = await pay(body)
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.data.reused).toBe(true)
    expect(replay.data.transactionId).toBe(first.data.transactionId)
    const afterReplay = await postedState({
      transactionId: first.data.transactionId,
      obligationId,
      idempotencyKey: String(body.idempotencyKey),
      creditCustomerId: customerId,
    })
    expect(afterReplay).toEqual(afterPost)

    const conflict = await pay({
      ...body,
      amountPaise: 2_000,
      proposedAllocations: [{ obligationId, amountPaise: 2_000 }],
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok) return
    expect(conflict.code).toBe('idempotency_conflict')
    const afterConflict = await postedState({
      transactionId: first.data.transactionId,
      obligationId,
      idempotencyKey: String(body.idempotencyKey),
      creditCustomerId: customerId,
    })
    expect(afterConflict).toEqual(afterPost)
  })

  it('rejects an inactive registered customer', async () => {
    const obligationId = `money_${uuid()}`
    await putMoney(obligationId, 400, { customerId: INACTIVE, customerName: 'Inactive Customer' })
    const result = await pay(
      paymentBody({
        customerId: INACTIVE,
        amountPaise: 400,
        lines: [{ obligationId, amountPaise: 400 }],
      }),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('customer_not_eligible')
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
    return { ok: false, message: String(json.error?.message ?? 'callable failed'), status: String(json.error?.status ?? ''), code }
  }
  return { ok: true, data: json.result as T }
}
