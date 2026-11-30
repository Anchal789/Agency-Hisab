/**
 * Stage 5F.3 fund transfer reversal against live Auth/Functions/Firestore emulators.
 * Preserves Phase 5.0 publication pointer; does not delete immutable Phase 5.0/5F.2 evidence.
 * Each test tracks and restores its own mutations; cleans only test-owned Auth/users records.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore'
import { parseAgencySettings } from '../../shared/models/agency-config'
import {
  fundTransferInLedgerId,
  fundTransferOutLedgerId,
  fundTransferReversalAuditId,
  fundTransferReversalCreditLedgerId,
  fundTransferReversalDebitLedgerId,
  fundTransferReversalTransactionId,
} from '../../shared/models/finance'
import { todayHisabBusinessDate } from '../../shared/rules/hisab-date'
// Emulator Auth passwords: local-only file or HISAB_5F3_* env (never hardcoded).
import { loadPhase5f3EmulatorCredentials } from '../../scripts/lib/phase5f3-emulator-credentials.mjs'

const {
  adminPassword: ADMIN_PASSWORD,
  admin2Password: ADMIN2_PASSWORD,
  staffPassword: STAFF_PASSWORD,
} = loadPhase5f3EmulatorCredentials()

const EMULATOR_HOST = process.env.HISAB_FIRESTORE_EMULATOR_HOST || '127.0.0.1:8081'
const AUTH_HOST = process.env.HISAB_AUTH_EMULATOR_HOST || '127.0.0.1:9099'
const FUNCTIONS_HOST = process.env.HISAB_FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001'
const PROJECT_ID = 'hisab-9d3e4'
const PUB_SESSION = '9b618b21-824a-4d16-934f-c93754447648'
const PUB_GEN = 'gen_mws7ampa_mnapjzo9'

type ReverseResult = {
  ok: true
  reused: boolean
  originalTransactionId: string
  reversalTransactionId: string
  amountPaise: number
  businessDate: string
  sourceAccountId: string
  destinationAccountId: string
}

type OwnedPaths = {
  transactionIds: string[]
  ledgerIds: string[]
  auditIds: string[]
  idempotencyKeys: string[]
  userUids: string[]
}

function uuid() {
  return crypto.randomUUID()
}

function ledgerContentHash(input: {
  accountId: string
  amountPaise: number
  direction: string
  entryClass: string
  businessDate: string
  transactionId: string
  recordScope: string
}): string {
  return [
    input.accountId,
    input.amountPaise,
    input.direction,
    input.entryClass,
    input.businessDate,
    input.transactionId,
    input.recordScope,
    '',
    '',
  ].join('|')
}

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

async function callFn<T = unknown>(
  name: string,
  data: Record<string, unknown>,
  idToken?: string | null,
): Promise<{ ok: true; data: T } | { ok: false; message: string; code?: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (idToken) headers.Authorization = `Bearer ${idToken}`
  const res = await fetch(`http://${FUNCTIONS_HOST}/${PROJECT_ID}/asia-south1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  })
  const json = (await res.json()) as {
    result?: T
    error?: { message?: string; status?: string }
  }
  if (!res.ok || json.error) {
    return {
      ok: false,
      message: String(json.error?.message ?? 'failed'),
      code: json.error?.status,
    }
  }
  return { ok: true, data: json.result as T }
}

describe('Stage 5F.3 fund transfer reversal (emulator)', () => {
  let app: App
  let adminToken: string
  let admin2Token: string
  let admin2Uid = ''
  let staffWithTransferToken: string
  let staffWithoutToken: string
  let staffUids: string[] = []
  let today = ''
  let cash = ''
  let bank = ''
  let upi = ''
  let saleCollectionBefore = 0
  let configuredTotalBefore = 0
  const runId = `5f3_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
  const owned: OwnedPaths = {
    transactionIds: [],
    ledgerIds: [],
    auditIds: [],
    idempotencyKeys: [],
    userUids: [],
  }

  class TestScope {
    private agencySnapshot: Record<string, unknown> | null = null
    private balancePatches: Array<{ id: string; before: Record<string, unknown> }> = []
    private gateBefore: Record<string, unknown> | null = null
    private deletedLedgers: Array<{ id: string; data: Record<string, unknown> }> = []
    private mutatedLedgers: Array<{ id: string; before: Record<string, unknown> }> = []
    private mutatedTx: Array<{ id: string; before: Record<string, unknown> }> = []
    private mutatedIdem: Array<{ id: string; before: Record<string, unknown> | null }> = []
    readonly note = `${runId}_${uuid().slice(0, 8)}`

    async snapshotAgency() {
      const db = getFirestore(app)
      this.agencySnapshot = (await db.collection('settings').doc('agency').get()).data() as Record<
        string,
        unknown
      >
    }

    async restoreAgency() {
      if (!this.agencySnapshot) return
      const db = getFirestore(app)
      await db.collection('settings').doc('agency').set({
        receivingAccounts: this.agencySnapshot.receivingAccounts,
      }, { merge: true })
    }

    async patchBalance(id: string, patch: Record<string, unknown>) {
      const db = getFirestore(app)
      const ref = db.collection('financialBalances').doc(id)
      const before = (await ref.get()).data() as Record<string, unknown>
      this.balancePatches.push({ id, before })
      await ref.set(patch, { merge: true })
    }

    async restoreBalances() {
      const db = getFirestore(app)
      for (const row of this.balancePatches.reverse()) {
        await db.collection('financialBalances').doc(row.id).set(row.before)
      }
      this.balancePatches = []
    }

    async patchGate(patch: Record<string, unknown>) {
      const db = getFirestore(app)
      const ref = db.doc('financialOpeningGate/default')
      this.gateBefore = (await ref.get()).data() as Record<string, unknown>
      await ref.set(patch, { merge: true })
    }

    async restoreGate() {
      if (!this.gateBefore) return
      const db = getFirestore(app)
      await db.doc('financialOpeningGate/default').set({
        state: this.gateBefore.state ?? 'published',
      }, { merge: true })
      this.gateBefore = null
    }

    trackTransfer(transactionId: string) {
      owned.transactionIds.push(transactionId)
      owned.ledgerIds.push(fundTransferOutLedgerId(transactionId), fundTransferInLedgerId(transactionId))
    }

    trackReversal(transactionId: string, idempotencyKey?: string) {
      const reversalId = fundTransferReversalTransactionId(transactionId)
      owned.transactionIds.push(reversalId)
      owned.ledgerIds.push(
        fundTransferReversalDebitLedgerId(transactionId),
        fundTransferReversalCreditLedgerId(transactionId),
      )
      owned.auditIds.push(fundTransferReversalAuditId(transactionId))
      if (idempotencyKey) owned.idempotencyKeys.push(idempotencyKey)
    }

    async mutateLedger(id: string, patch: Record<string, unknown>) {
      const db = getFirestore(app)
      const ref = db.collection('financialLedger').doc(id)
      const before = (await ref.get()).data() as Record<string, unknown>
      this.mutatedLedgers.push({ id, before })
      await ref.set(patch, { merge: true })
    }

    async deleteLedger(id: string) {
      const db = getFirestore(app)
      const ref = db.collection('financialLedger').doc(id)
      const snap = await ref.get()
      if (snap.exists) {
        this.deletedLedgers.push({ id, data: snap.data() as Record<string, unknown> })
        await ref.delete()
      }
    }

    async mutateTx(id: string, patch: Record<string, unknown>) {
      const db = getFirestore(app)
      const ref = db.collection('transactions').doc(id)
      const before = (await ref.get()).data() as Record<string, unknown>
      this.mutatedTx.push({ id, before })
      await ref.set(patch, { merge: true })
    }

    async mutateIdem(id: string, patch: Record<string, unknown>) {
      const db = getFirestore(app)
      const ref = db.collection('idempotencyRecords').doc(id)
      const snap = await ref.get()
      this.mutatedIdem.push({ id, before: snap.exists ? (snap.data() as Record<string, unknown>) : null })
      await ref.set(patch, { merge: true })
    }

    async restoreMutations() {
      const db = getFirestore(app)
      for (const row of this.mutatedIdem.reverse()) {
        const ref = db.collection('idempotencyRecords').doc(row.id)
        if (row.before) await ref.set(row.before)
        else await ref.delete()
      }
      this.mutatedIdem = []
      for (const row of this.mutatedTx.reverse()) {
        await db.collection('transactions').doc(row.id).set(row.before)
      }
      this.mutatedTx = []
      for (const row of this.mutatedLedgers.reverse()) {
        await db.collection('financialLedger').doc(row.id).set(row.before)
      }
      this.mutatedLedgers = []
      for (const row of this.deletedLedgers.reverse()) {
        await db.collection('financialLedger').doc(row.id).set(row.data)
      }
      this.deletedLedgers = []
      await this.restoreBalances()
      await this.restoreGate()
      await this.restoreAgency()
    }
  }

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = EMULATOR_HOST
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5f3-${Date.now()}`)
    adminToken = await signIn('919876543210@users.hisab.internal', ADMIN_PASSWORD)

    const db = getFirestore(app)
    const auth = getAuth(app)
    const [agencySnap, pub, sales] = await Promise.all([
      db.collection('settings').doc('agency').get(),
      db.doc('financePublication/current').get(),
      db.collection('financialLedger').where('entryClass', '==', 'sale_collection').get(),
    ])
    expect(pub.data()?.publishedSessionId).toBe(PUB_SESSION)
    expect(pub.data()?.publishedGenerationId).toBe(PUB_GEN)
    saleCollectionBefore = sales.size

    const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)
    for (const row of agency.receivingAccounts) {
      if (row.active === false) continue
      if (row.kind === 'cash' && row.ownership === 'agency' && !cash) cash = row.id
      if (row.kind === 'bank' && row.ownership === 'agency' && !bank) bank = row.id
      if (row.kind === 'upi' && row.ownership === 'agency' && !upi) upi = row.id
    }
    expect(cash && bank && upi).toBeTruthy()

    const bals = await db.collection('financialBalances').get()
    const ids = new Set(agency.receivingAccounts.map((a) => a.id))
    configuredTotalBefore = bals.docs
      .filter((d) => ids.has(d.id))
      .reduce((s, d) => s + Number(d.data()?.balancePaise ?? 0), 0)

    const dash = await callFn<{ today: string }>('getMainHisabDashboard', {}, adminToken)
    expect(dash.ok).toBe(true)
    if (dash.ok) today = dash.data.today
    expect(today).toBe(todayHisabBusinessDate())

    const admin2Email = `admin2_${runId}@users.hisab.internal`
    const admin2 = await auth.createUser({
      email: admin2Email,
      password: ADMIN2_PASSWORD,
      emailVerified: true,
    })
    admin2Uid = admin2.uid
    owned.userUids.push(admin2.uid)
    await auth.setCustomUserClaims(admin2.uid, { role: 'admin', name: 'Admin Two' })
    await db.collection('users').doc(admin2.uid).set({
      role: 'admin',
      displayName: 'Admin Two',
      email: admin2Email,
      active: true,
      permissions: {},
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    admin2Token = await signIn(admin2Email, ADMIN2_PASSWORD)

    const staffEmail = `staff_xfer_${runId}@users.hisab.internal`
    const staff = await auth.createUser({
      email: staffEmail,
      password: STAFF_PASSWORD,
      emailVerified: true,
    })
    staffUids.push(staff.uid)
    owned.userUids.push(staff.uid)
    await auth.setCustomUserClaims(staff.uid, {
      role: 'staff',
      name: 'Staff Transfer',
      permissions: { 'finance.transfer': true, 'finance.viewBalances': true },
    })
    await db.collection('users').doc(staff.uid).set({
      role: 'staff',
      displayName: 'Staff Transfer',
      email: staffEmail,
      active: true,
      permissions: { 'finance.transfer': true, 'finance.viewBalances': true },
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    staffWithTransferToken = await signIn(staffEmail, STAFF_PASSWORD)

    const staff2Email = `staff_none_${runId}@users.hisab.internal`
    const staff2 = await auth.createUser({
      email: staff2Email,
      password: STAFF_PASSWORD,
      emailVerified: true,
    })
    staffUids.push(staff2.uid)
    owned.userUids.push(staff2.uid)
    await auth.setCustomUserClaims(staff2.uid, { role: 'staff', name: 'Staff None', permissions: {} })
    await db.collection('users').doc(staff2.uid).set({
      role: 'staff',
      displayName: 'Staff None',
      email: staff2Email,
      active: true,
      permissions: {},
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    staffWithoutToken = await signIn(staff2Email, STAFF_PASSWORD)
  }, 180_000)

  afterAll(async () => {
    const db = getFirestore(app)
    const auth = getAuth(app)
    // Clean only test-owned Auth users + user profile docs. Do not delete financial ledger history.
    for (const uid of owned.userUids) {
      try {
        await auth.deleteUser(uid)
      } catch {
        /* already gone */
      }
      try {
        await db.collection('users').doc(uid).delete()
      } catch {
        /* ignore */
      }
    }
    if (getApps().some((a) => a.name.startsWith('p5f3-'))) await deleteApp(app)
  })

  async function bal(id: string) {
    const snap = await getFirestore(app).collection('financialBalances').doc(id).get()
    return Number(snap.data()?.balancePaise ?? 0)
  }

  async function configuredTotal() {
    const db = getFirestore(app)
    const agency = parseAgencySettings(
      (await db.collection('settings').doc('agency').get()).data() as Record<string, unknown>,
    )
    const ids = new Set(agency.receivingAccounts.map((a) => a.id))
    const bals = await db.collection('financialBalances').get()
    return bals.docs
      .filter((d) => ids.has(d.id))
      .reduce((s, d) => s + Number(d.data()?.balancePaise ?? 0), 0)
  }

  async function createTransfer(
    scope: TestScope,
    amountPaise: number,
    source = cash,
    dest = bank,
  ) {
    const transactionId = uuid()
    const idempotencyKey = uuid()
    const result = await callFn<{ transactionId: string; reused: boolean }>(
      'createFundTransfer',
      {
        idempotencyKey,
        transactionId,
        sourceAccountId: source,
        destinationAccountId: dest,
        amountPaise,
        businessDate: today,
        note: scope.note,
      },
      adminToken,
    )
    expect(result.ok).toBe(true)
    scope.trackTransfer(transactionId)
    owned.idempotencyKeys.push(idempotencyKey)
    return { transactionId, idempotencyKey, amountPaise, source, dest }
  }

  async function reverse(
    originalTransactionId: string,
    opts: {
      reason?: string
      confirmPhrase?: string
      idempotencyKey?: string
      token?: string | null
      extra?: Record<string, unknown>
      scope?: TestScope
      testNowIso?: string
      testAbortBeforeWrite?: boolean
    } = {},
  ) {
    const idempotencyKey = opts.idempotencyKey ?? uuid()
    const result = await callFn<ReverseResult>(
      'reverseFundTransfer',
      {
        idempotencyKey,
        originalTransactionId,
        reason: opts.reason ?? 'Stage 5F.3 test reverse',
        confirmPhrase: opts.confirmPhrase ?? 'REVERSE',
        ...(opts.testNowIso ? { testNowIso: opts.testNowIso } : {}),
        ...(opts.testAbortBeforeWrite ? { testAbortBeforeWrite: true } : {}),
        ...opts.extra,
      },
      opts.token === undefined ? adminToken : opts.token,
    )
    if (result.ok && opts.scope) {
      opts.scope.trackReversal(originalTransactionId, idempotencyKey)
    } else if (!result.ok) {
      owned.idempotencyKeys.push(idempotencyKey)
    } else {
      owned.idempotencyKeys.push(idempotencyKey)
    }
    return { ...result, idempotencyKey }
  }

  it('E01–E07 / E24 / E42 / E43 / E44 happy path accounting, cashbooks, audit', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const amount = 137
    const beforeCash = await bal(cash)
    const beforeBank = await bal(bank)
    const created = await createTransfer(scope, amount, cash, bank)

    const outBefore = (await db.collection('financialLedger').doc(fundTransferOutLedgerId(created.transactionId)).get()).data()
    const inBefore = (await db.collection('financialLedger').doc(fundTransferInLedgerId(created.transactionId)).get()).data()

    const reverseKey = uuid()
    const rev = await reverse(created.transactionId, {
      reason: 'Happy path reverse',
      idempotencyKey: reverseKey,
      scope,
    })
    expect(rev.ok).toBe(true)
    if (!rev.ok) return
    expect(rev.data.reused).toBe(false)
    expect(rev.data.reversalTransactionId).toBe(fundTransferReversalTransactionId(created.transactionId))
    expect(rev.data.amountPaise).toBe(amount)
    expect(rev.data.businessDate).toBe(today)
    expect(rev.data.sourceAccountId).toBe(cash)
    expect(rev.data.destinationAccountId).toBe(bank)

    expect(await bal(cash)).toBe(beforeCash)
    expect(await bal(bank)).toBe(beforeBank)

    const debit = await db.collection('financialLedger').doc(fundTransferReversalDebitLedgerId(created.transactionId)).get()
    const credit = await db.collection('financialLedger').doc(fundTransferReversalCreditLedgerId(created.transactionId)).get()
    expect(debit.exists).toBe(true)
    expect(credit.exists).toBe(true)
    expect(debit.data()?.entryClass).toBe('fund_transfer_reversal_debit')
    expect(debit.data()?.direction).toBe('debit')
    expect(debit.data()?.accountId).toBe(bank)
    expect(credit.data()?.entryClass).toBe('fund_transfer_reversal_credit')
    expect(credit.data()?.direction).toBe('credit')
    expect(credit.data()?.accountId).toBe(cash)

    const outAfter = (await db.collection('financialLedger').doc(fundTransferOutLedgerId(created.transactionId)).get()).data()
    const inAfter = (await db.collection('financialLedger').doc(fundTransferInLedgerId(created.transactionId)).get()).data()
    expect(outAfter).toEqual(outBefore)
    expect(inAfter).toEqual(inBefore)

    const original = await callFn<{
      status: string
      reversedByTransactionId: string | null
      reverseReason: string | null
    }>('getFundTransfer', { transactionId: created.transactionId }, adminToken)
    expect(original.ok).toBe(true)
    if (original.ok) {
      expect(original.data.status).toBe('reversed')
      expect(original.data.reversedByTransactionId).toBe(rev.data.reversalTransactionId)
      expect(original.data.reverseReason).toBe('Happy path reverse')
    }

    const cashbookSrc = await callFn<{
      operationalEntries: Array<{ entryClass: string; transactionId: string | null }>
    }>('listHisabCashbook', { accountId: cash, businessDate: today }, adminToken)
    const cashbookDst = await callFn<{
      operationalEntries: Array<{ entryClass: string; transactionId: string | null }>
    }>('listHisabCashbook', { accountId: bank, businessDate: today }, adminToken)
    expect(cashbookSrc.ok && cashbookDst.ok).toBe(true)
    if (cashbookSrc.ok && cashbookDst.ok) {
      expect(
        cashbookSrc.data.operationalEntries.some(
          (e) => e.entryClass === 'fund_transfer_reversal_credit' && e.transactionId === rev.data.reversalTransactionId,
        ),
      ).toBe(true)
      expect(
        cashbookDst.data.operationalEntries.some(
          (e) => e.entryClass === 'fund_transfer_reversal_debit' && e.transactionId === rev.data.reversalTransactionId,
        ),
      ).toBe(true)
    }

    const day = await callFn<{
      entries: Array<{ entryClass: string; transactionId: string | null }>
    }>('listHisabDayLedger', { businessDate: today }, adminToken)
    expect(day.ok).toBe(true)
    if (day.ok) {
      const reverseEntries = day.data.entries.filter(
        (e) =>
          (e.entryClass === 'fund_transfer_reversal_debit' || e.entryClass === 'fund_transfer_reversal_credit') &&
          e.transactionId === rev.data.reversalTransactionId,
      )
      expect(reverseEntries.length).toBe(2)
      expect(reverseEntries.every((e) => e.entryClass !== 'fund_transfer_out')).toBe(true)
    }

    const audit = await db.collection('auditLogs').doc(fundTransferReversalAuditId(created.transactionId)).get()
    expect(audit.exists).toBe(true)
    expect(audit.data()?.action).toBe('finance.fund_transfer_reversed')

    const retryDifferentKey = await reverse(created.transactionId, {
      reason: 'Happy path reverse',
      idempotencyKey: uuid(),
      scope,
    })
    expect(retryDifferentKey.ok).toBe(false)

    const sameKey = await reverse(created.transactionId, {
      reason: 'Happy path reverse',
      idempotencyKey: reverseKey,
      scope,
    })
    expect(sameKey.ok).toBe(true)
    if (sameKey.ok) {
      expect(sameKey.data.reused).toBe(true)
      expect(sameKey.data.reversalTransactionId).toBe(rev.data.reversalTransactionId)
      expect(sameKey.data.amountPaise).toBe(amount)
    }
  }, 120_000)

  it('E08 / E21 / E22 / E32 / E33 / E42 idempotency behaviors', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const created = await createTransfer(scope, 101, cash, bank)
    const key = uuid()
    const first = await reverse(created.transactionId, {
      reason: 'Idempotency reason',
      idempotencyKey: key,
      scope,
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const second = await reverse(created.transactionId, {
      reason: 'Idempotency reason',
      idempotencyKey: key,
      scope,
    })
    expect(second.ok).toBe(true)
    if (second.ok) {
      expect(second.data.reused).toBe(true)
      expect(second.data.reversalTransactionId).toBe(first.data.reversalTransactionId)
    }

    const audits = await db
      .collection('auditLogs')
      .where('originalTransactionId', '==', created.transactionId)
      .where('action', '==', 'finance.fund_transfer_reversed')
      .get()
    expect(audits.size).toBe(1)
    expect(audits.docs[0]?.id).toBe(fundTransferReversalAuditId(created.transactionId))

    const changedReason = await reverse(created.transactionId, {
      reason: 'Different reason text',
      idempotencyKey: key,
      scope,
    })
    expect(changedReason.ok).toBe(false)

    const other = await createTransfer(scope, 102, cash, bank)
    const changedOriginal = await reverse(other.transactionId, {
      reason: 'Idempotency reason',
      idempotencyKey: key,
      scope,
    })
    expect(changedOriginal.ok).toBe(false)

    const differentKey = await reverse(created.transactionId, {
      reason: 'Idempotency reason',
      idempotencyKey: uuid(),
      scope,
    })
    expect(differentKey.ok).toBe(false)
  }, 120_000)

  it('E09 / E39 concurrent different keys → one success, one audit, one ledger pair', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const created = await createTransfer(scope, 103, cash, bank)
    const [a, b] = await Promise.all([
      reverse(created.transactionId, { reason: 'Concurrent A', idempotencyKey: uuid(), scope }),
      reverse(created.transactionId, { reason: 'Concurrent B', idempotencyKey: uuid(), scope }),
    ])
    const successes = [a, b].filter((r) => r.ok)
    const failures = [a, b].filter((r) => !r.ok)
    expect(successes.length).toBe(1)
    expect(failures.length).toBe(1)

    const reversalId = fundTransferReversalTransactionId(created.transactionId)
    const debit = await db.collection('financialLedger').doc(fundTransferReversalDebitLedgerId(created.transactionId)).get()
    const credit = await db.collection('financialLedger').doc(fundTransferReversalCreditLedgerId(created.transactionId)).get()
    expect(debit.exists).toBe(true)
    expect(credit.exists).toBe(true)
    expect(debit.data()?.transactionId).toBe(reversalId)
    expect(credit.data()?.transactionId).toBe(reversalId)

    const audits = await db
      .collection('auditLogs')
      .where('originalTransactionId', '==', created.transactionId)
      .where('action', '==', 'finance.fund_transfer_reversed')
      .get()
    expect(audits.size).toBe(1)
  }, 120_000)

  it('E10 insufficient destination balance rejects with no writes', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const created = await createTransfer(scope, 200, cash, bank)
    const bankBal = await bal(bank)
    const drainAmount = Math.max(1, bankBal - 50)
    await createTransfer(scope, drainAmount, bank, upi)
    expect(await bal(bank)).toBeLessThan(200)

    const rev = await reverse(created.transactionId, { reason: 'Should fail insufficient', scope })
    expect(rev.ok).toBe(false)
    const debit = await db.collection('financialLedger').doc(fundTransferReversalDebitLedgerId(created.transactionId)).get()
    expect(debit.exists).toBe(false)
    const original = await db.collection('transactions').doc(created.transactionId).get()
    expect(original.data()?.status).toBe('posted')
  }, 120_000)

  it('E11 / E30 / E34 / E35 inactive accounts still reverse when other checks pass', async () => {
    const scope = new TestScope()
    await scope.snapshotAgency()
    try {
      const db = getFirestore(app)
      const agencyRef = db.collection('settings').doc('agency')
      const before = (await agencyRef.get()).data() as Record<string, unknown>
      const created = await createTransfer(scope, 111, cash, bank)
      const agency = parseAgencySettings(before)
      const nextAccounts = agency.receivingAccounts.map((row) =>
        row.id === cash || row.id === bank ? { ...row, active: false } : row,
      )
      await agencyRef.set({ receivingAccounts: nextAccounts }, { merge: true })
      const rev = await reverse(created.transactionId, { reason: 'Inactive allow', scope })
      expect(rev.ok).toBe(true)
    } finally {
      await scope.restoreAgency()
    }
  }, 120_000)

  it('E12 / E13 needsReconciliation blocks reverse', async () => {
    const scope = new TestScope()
    try {
      const createdA = await createTransfer(scope, 121, cash, bank)
      await scope.patchBalance(cash, { needsReconciliation: true })
      expect((await reverse(createdA.transactionId, { reason: 'recon A', scope })).ok).toBe(false)
      await scope.restoreBalances()

      const createdB = await createTransfer(scope, 122, cash, bank)
      await scope.patchBalance(bank, { needsReconciliation: true })
      expect((await reverse(createdB.transactionId, { reason: 'recon B', scope })).ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('E14–E18 / E40 unauthorized and schema rejects; staff cannot reuse Admin idempotency', async () => {
    const scope = new TestScope()
    const created = await createTransfer(scope, 131, cash, bank)
    expect((await reverse(created.transactionId, { token: null, reason: 'no auth', scope })).ok).toBe(false)
    expect((await reverse(created.transactionId, { token: staffWithTransferToken, reason: 'staff xfer', scope })).ok).toBe(
      false,
    )
    expect((await reverse(created.transactionId, { token: staffWithoutToken, reason: 'staff none', scope })).ok).toBe(false)
    expect((await reverse(created.transactionId, { reason: 'ab', scope })).ok).toBe(false)
    expect((await reverse(created.transactionId, { confirmPhrase: 'DELETE', reason: 'bad phrase', scope })).ok).toBe(false)

    const key = uuid()
    const ok = await reverse(created.transactionId, {
      reason: 'for unauthorized replay',
      idempotencyKey: key,
      scope,
    })
    expect(ok.ok).toBe(true)
    const replayStaff = await reverse(created.transactionId, {
      reason: 'for unauthorized replay',
      idempotencyKey: key,
      token: staffWithTransferToken,
      scope,
    })
    expect(replayStaff.ok).toBe(false)

    const replayUnauth = await reverse(created.transactionId, {
      reason: 'for unauthorized replay',
      idempotencyKey: key,
      token: null,
      scope,
    })
    expect(replayUnauth.ok).toBe(false)
  }, 120_000)

  it('E19 / E20 / E36 / E37 / E38 ledger and id integrity', async () => {
    const scope = new TestScope()
    await scope.snapshotAgency()
    try {
      expect((await reverse('not-a-real-transfer-id', { reason: 'missing', scope })).ok).toBe(false)

      const created = await createTransfer(scope, 141, cash, bank)
      const withExtras = await reverse(created.transactionId, {
        reason: 'ignore client money',
        extra: {
          amountPaise: 999999,
          sourceAccountId: upi,
          destinationAccountId: cash,
          businessDate: '2099-01-01',
        },
        scope,
      })
      expect(withExtras.ok).toBe(true)
      if (withExtras.ok) {
        expect(withExtras.data.amountPaise).toBe(141)
        expect(withExtras.data.sourceAccountId).toBe(cash)
        expect(withExtras.data.destinationAccountId).toBe(bank)
        expect(withExtras.data.businessDate).toBe(today)
      }

      const missingLedger = await createTransfer(scope, 142, cash, bank)
      await scope.deleteLedger(fundTransferOutLedgerId(missingLedger.transactionId))
      expect((await reverse(missingLedger.transactionId, { reason: 'missing ledger', scope })).ok).toBe(false)
      await scope.restoreMutations()
      await scope.snapshotAgency()

      const badLedger = await createTransfer(scope, 143, cash, bank)
      await scope.mutateLedger(fundTransferInLedgerId(badLedger.transactionId), { amountPaise: 1 })
      expect((await reverse(badLedger.transactionId, { reason: 'bad ledger', scope })).ok).toBe(false)
      await scope.restoreMutations()
      await scope.snapshotAgency()

      const ownership = await createTransfer(scope, 144, cash, bank)
      const db = getFirestore(app)
      const agencyRef = db.collection('settings').doc('agency')
      const before = (await agencyRef.get()).data() as Record<string, unknown>
      const agency = parseAgencySettings(before)
      const nextAccounts = agency.receivingAccounts.map((row) => {
        if (row.id !== bank) return row
        const { ownership: _removed, ...rest } = row
        return rest
      })
      await agencyRef.set({ receivingAccounts: nextAccounts }, { merge: true })
      expect((await reverse(ownership.transactionId, { reason: 'ownership', scope })).ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('original ledger rejects wrong transactionId, businessDate, and recordScope', async () => {
    const scope = new TestScope()
    try {
      const wrongTx = await createTransfer(scope, 145, cash, bank)
      await scope.mutateLedger(fundTransferOutLedgerId(wrongTx.transactionId), {
        transactionId: uuid(),
      })
      expect((await reverse(wrongTx.transactionId, { reason: 'wrong tx id', scope })).ok).toBe(false)
      await scope.restoreMutations()

      const wrongDate = await createTransfer(scope, 146, cash, bank)
      await scope.mutateLedger(fundTransferInLedgerId(wrongDate.transactionId), {
        businessDate: '2026-11-01',
      })
      expect((await reverse(wrongDate.transactionId, { reason: 'wrong businessDate', scope })).ok).toBe(false)
      await scope.restoreMutations()

      const wrongScope = await createTransfer(scope, 147, cash, bank)
      await scope.mutateLedger(fundTransferOutLedgerId(wrongScope.transactionId), {
        recordScope: 'opening',
      })
      expect((await reverse(wrongScope.transactionId, { reason: 'wrong scope', scope })).ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('identical source and destination account IDs are rejected', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const transactionId = uuid()
    const amountPaise = 88
    const outId = fundTransferOutLedgerId(transactionId)
    const inId = fundTransferInLedgerId(transactionId)
    scope.trackTransfer(transactionId)

    const cashBefore = await bal(cash)
    // Plant a malformed same-account transfer directly (forward API rejects this).
    await db.collection('transactions').doc(transactionId).set({
      type: 'fund_transfer',
      status: 'posted',
      approval: 'not_required',
      businessDate: today,
      timezone: 'Asia/Kolkata',
      amountsPaise: { amountPaise },
      financePayload: {
        sourceAccountId: cash,
        destinationAccountId: cash,
        sourceName: 'Cash',
        destinationName: 'Cash',
        note: scope.note,
        outEntryId: outId,
        inEntryId: inId,
      },
      idempotencyKey: uuid(),
      createdBy: 'test',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      reversedByTransactionId: null,
      reversalOf: null,
    })
    const hashOut = ledgerContentHash({
      accountId: cash,
      amountPaise,
      direction: 'debit',
      entryClass: 'fund_transfer_out',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
    })
    const hashIn = ledgerContentHash({
      accountId: cash,
      amountPaise,
      direction: 'credit',
      entryClass: 'fund_transfer_in',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
    })
    await db.collection('financialLedger').doc(outId).set({
      accountId: cash,
      amountPaise,
      direction: 'debit',
      entryClass: 'fund_transfer_out',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
      contentHash: hashOut,
      createdBy: 'test',
      createdAt: FieldValue.serverTimestamp(),
    })
    await db.collection('financialLedger').doc(inId).set({
      accountId: cash,
      amountPaise,
      direction: 'credit',
      entryClass: 'fund_transfer_in',
      businessDate: today,
      transactionId,
      recordScope: 'operational',
      contentHash: hashIn,
      createdBy: 'test',
      createdAt: FieldValue.serverTimestamp(),
    })

    const rev = await reverse(transactionId, { reason: 'same account', scope })
    expect(rev.ok).toBe(false)
    expect(await bal(cash)).toBe(cashBefore)
  }, 120_000)

  it('E25 / E31 / E41 / E48 same-day, midnight, future, and mismatch cases', async () => {
    const scope = new TestScope()
    try {
      const past = await createTransfer(scope, 151, cash, bank)
      await scope.mutateTx(past.transactionId, { businessDate: '2026-11-20' })
      expect((await reverse(past.transactionId, { reason: 'past businessDate', scope })).ok).toBe(false)
      await scope.restoreMutations()

      const createdAtPrev = await createTransfer(scope, 152, cash, bank)
      await scope.mutateTx(createdAtPrev.transactionId, {
        createdAt: Timestamp.fromDate(new Date('2026-11-24T12:00:00+05:30')),
      })
      expect((await reverse(createdAtPrev.transactionId, { reason: 'prev createdAt', scope })).ok).toBe(false)
      await scope.restoreMutations()

      const missingCreated = await createTransfer(scope, 153, cash, bank)
      await scope.mutateTx(missingCreated.transactionId, { createdAt: null })
      expect((await reverse(missingCreated.transactionId, { reason: 'missing createdAt', scope })).ok).toBe(false)
      await scope.restoreMutations()

      // Asia/Kolkata midnight boundary: createdAt just before today's 00:00:00 IST.
      const midnight = await createTransfer(scope, 154, cash, bank)
      const justBeforeMidnight = new Date(`${today}T00:00:00+05:30`)
      justBeforeMidnight.setTime(justBeforeMidnight.getTime() - 1000)
      await scope.mutateTx(midnight.transactionId, {
        businessDate: today,
        createdAt: Timestamp.fromDate(justBeforeMidnight),
      })
      expect((await reverse(midnight.transactionId, { reason: 'pre-midnight createdAt', scope })).ok).toBe(false)
      await scope.restoreMutations()

      const future = await createTransfer(scope, 155, cash, bank)
      const futureDate = new Date(`${today}T12:00:00+05:30`)
      futureDate.setUTCDate(futureDate.getUTCDate() + 2)
      await scope.mutateTx(future.transactionId, {
        createdAt: Timestamp.fromDate(futureDate),
      })
      expect((await reverse(future.transactionId, { reason: 'future createdAt', scope })).ok).toBe(false)
      await scope.restoreMutations()

      // businessDate today but createdAt day string elsewhere (mismatch already covered); also
      // yesterday businessDate with today's createdAt.
      const mismatch = await createTransfer(scope, 156, cash, bank)
      await scope.mutateTx(mismatch.transactionId, {
        businessDate: '2026-11-20',
        createdAt: FieldValue.serverTimestamp(),
      })
      expect((await reverse(mismatch.transactionId, { reason: 'date/timestamp mismatch', scope })).ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('E26–E29 / E04 conservation and non-effects; publication preserved', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const beforeTotal = await configuredTotal()
    const created = await createTransfer(scope, 161, cash, bank)
    const rev = await reverse(created.transactionId, { reason: 'conservation', scope })
    expect(rev.ok).toBe(true)
    expect(await configuredTotal()).toBe(beforeTotal)

    const sales = await db.collection('financialLedger').where('entryClass', '==', 'sale_collection').get()
    expect(sales.size).toBe(saleCollectionBefore)

    const pub = await db.doc('financePublication/current').get()
    expect(pub.data()?.publishedSessionId).toBe(PUB_SESSION)
    expect(pub.data()?.publishedGenerationId).toBe(PUB_GEN)
    expect(configuredTotalBefore).toBeGreaterThan(0)
  }, 120_000)

  it('E45 cross-Admin idempotency key reuse is rejected', async () => {
    const scope = new TestScope()
    const created = await createTransfer(scope, 171, cash, bank)
    const key = uuid()
    const first = await reverse(created.transactionId, {
      reason: 'admin1 reverse',
      idempotencyKey: key,
      token: adminToken,
      scope,
    })
    expect(first.ok).toBe(true)
    const secondAdmin = await reverse(created.transactionId, {
      reason: 'admin1 reverse',
      idempotencyKey: key,
      token: admin2Token,
      scope,
    })
    expect(secondAdmin.ok).toBe(false)
    expect(admin2Uid).toBeTruthy()
  }, 120_000)

  it('E46 / E47 publication and account-config failures', async () => {
    const scope = new TestScope()
    await scope.snapshotAgency()
    try {
      const createdGate = await createTransfer(scope, 181, cash, bank)
      await scope.patchGate({ state: 'sealing' })
      expect((await reverse(createdGate.transactionId, { reason: 'gate', scope })).ok).toBe(false)
      await scope.restoreGate()

      const createdMissingAcct = await createTransfer(scope, 182, cash, bank)
      const db = getFirestore(app)
      const agencyRef = db.collection('settings').doc('agency')
      const before = (await agencyRef.get()).data() as Record<string, unknown>
      const agency = parseAgencySettings(before)
      const nextAccounts = agency.receivingAccounts.filter((row) => row.id !== bank)
      await agencyRef.set({ receivingAccounts: nextAccounts }, { merge: true })
      expect((await reverse(createdMissingAcct.transactionId, { reason: 'missing acct', scope })).ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('E49 / E50 pointer mismatch and deterministic audit id', async () => {
    const scope = new TestScope()
    try {
      const created = await createTransfer(scope, 191, cash, bank)
      await scope.patchBalance(bank, { publishedGenerationId: 'gen_wrong' })
      expect((await reverse(created.transactionId, { reason: 'bad pointer', scope })).ok).toBe(false)
      await scope.restoreBalances()

      const ok = await createTransfer(scope, 192, cash, bank)
      const rev = await reverse(ok.transactionId, { reason: 'audit id', scope })
      expect(rev.ok).toBe(true)
      const audit = await getFirestore(app).collection('auditLogs').doc(fundTransferReversalAuditId(ok.transactionId)).get()
      expect(audit.exists).toBe(true)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('incomplete replay state is rejected (missing tx / metadata / audit / bad idempotency)', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    try {
      // 1) Matching reversal ledger entries but missing reversal transaction.
      const planted = await createTransfer(scope, 201, cash, bank)
      const reversalId = fundTransferReversalTransactionId(planted.transactionId)
      const debitId = fundTransferReversalDebitLedgerId(planted.transactionId)
      const creditId = fundTransferReversalCreditLedgerId(planted.transactionId)
      const debitHash = ledgerContentHash({
        accountId: bank,
        amountPaise: 201,
        direction: 'debit',
        entryClass: 'fund_transfer_reversal_debit',
        businessDate: today,
        transactionId: reversalId,
        recordScope: 'operational',
      })
      const creditHash = ledgerContentHash({
        accountId: cash,
        amountPaise: 201,
        direction: 'credit',
        entryClass: 'fund_transfer_reversal_credit',
        businessDate: today,
        transactionId: reversalId,
        recordScope: 'operational',
      })
      await db.collection('financialLedger').doc(debitId).set({
        accountId: bank,
        amountPaise: 201,
        direction: 'debit',
        entryClass: 'fund_transfer_reversal_debit',
        businessDate: today,
        transactionId: reversalId,
        recordScope: 'operational',
        contentHash: debitHash,
        createdBy: 'test',
        createdAt: FieldValue.serverTimestamp(),
      })
      await db.collection('financialLedger').doc(creditId).set({
        accountId: cash,
        amountPaise: 201,
        direction: 'credit',
        entryClass: 'fund_transfer_reversal_credit',
        businessDate: today,
        transactionId: reversalId,
        recordScope: 'operational',
        contentHash: creditHash,
        createdBy: 'test',
        createdAt: FieldValue.serverTimestamp(),
      })
      owned.ledgerIds.push(debitId, creditId)
      const missingTx = await reverse(planted.transactionId, { reason: 'missing reversal tx', scope })
      expect(missingTx.ok).toBe(false)
      expect(missingTx.message.toLowerCase()).toContain('integrity')

      // 2) Missing original metadata update (complete artifacts except original still posted).
      const meta = await createTransfer(scope, 202, cash, bank)
      const metaKey = uuid()
      const metaOk = await reverse(meta.transactionId, {
        reason: 'Complete then strip metadata',
        idempotencyKey: metaKey,
        scope,
      })
      expect(metaOk.ok).toBe(true)
      await db.collection('idempotencyRecords').doc(metaKey).delete()
      await scope.mutateTx(meta.transactionId, {
        status: 'posted',
        reversedByTransactionId: null,
        reverseReason: null,
        reversedBy: null,
        reversedAt: null,
      })
      const metaRetry = await reverse(meta.transactionId, {
        reason: 'Complete then strip metadata',
        idempotencyKey: metaKey,
        scope,
      })
      expect(metaRetry.ok).toBe(false)
      expect(metaRetry.message.toLowerCase()).toContain('integrity')
      await scope.restoreMutations()

      // 3) Missing audit after a successful reverse (delete audit + idempotency, keep rest).
      const auditCase = await createTransfer(scope, 203, cash, bank)
      const auditKey = uuid()
      const auditOk = await reverse(auditCase.transactionId, {
        reason: 'strip audit',
        idempotencyKey: auditKey,
        scope,
      })
      expect(auditOk.ok).toBe(true)
      await db.collection('idempotencyRecords').doc(auditKey).delete()
      await db.collection('auditLogs').doc(fundTransferReversalAuditId(auditCase.transactionId)).delete()
      const auditRetry = await reverse(auditCase.transactionId, {
        reason: 'strip audit',
        idempotencyKey: auditKey,
        scope,
      })
      expect(auditRetry.ok).toBe(false)
      expect(auditRetry.message.toLowerCase()).toContain('integrity')

      // 4) Incorrect idempotency record (corrupt purpose / original id).
      const idemCase = await createTransfer(scope, 204, cash, bank)
      const idemKey = uuid()
      const idemOk = await reverse(idemCase.transactionId, {
        reason: 'bad idem later',
        idempotencyKey: idemKey,
        scope,
      })
      expect(idemOk.ok).toBe(true)
      await scope.mutateIdem(idemKey, {
        purpose: 'wrong_purpose',
        originalTransactionId: uuid(),
      })
      const idemRetry = await reverse(idemCase.transactionId, {
        reason: 'bad idem later',
        idempotencyKey: idemKey,
        scope,
      })
      expect(idemRetry.ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 180_000)

  it('E23 injected abort before write leaves no partial effects; same key retry succeeds', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const created = await createTransfer(scope, 211, cash, bank)
    const key = uuid()
    const beforeCash = await bal(cash)
    const beforeBank = await bal(bank)
    const aborted = await reverse(created.transactionId, {
      reason: 'abort then retry',
      idempotencyKey: key,
      testAbortBeforeWrite: true,
      scope,
    })
    expect(aborted.ok).toBe(false)
    expect(aborted.ok === false && aborted.message.toLowerCase()).toContain('injected')

    const reversalId = fundTransferReversalTransactionId(created.transactionId)
    expect((await db.collection('transactions').doc(reversalId).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').doc(fundTransferReversalDebitLedgerId(created.transactionId)).get()).exists).toBe(false)
    expect((await db.collection('financialLedger').doc(fundTransferReversalCreditLedgerId(created.transactionId)).get()).exists).toBe(false)
    expect((await db.collection('auditLogs').doc(fundTransferReversalAuditId(created.transactionId)).get()).exists).toBe(false)
    expect((await db.collection('idempotencyRecords').doc(key).get()).exists).toBe(false)
    const original = await db.collection('transactions').doc(created.transactionId).get()
    expect(original.data()?.status).toBe('posted')
    expect(original.data()?.reversedByTransactionId ?? null).toBeNull()
    expect(await bal(cash)).toBe(beforeCash)
    expect(await bal(bank)).toBe(beforeBank)

    const retry = await reverse(created.transactionId, {
      reason: 'abort then retry',
      idempotencyKey: key,
      scope,
    })
    expect(retry.ok).toBe(true)
    if (retry.ok) expect(retry.data.reused).toBe(false)
    expect((await db.collection('transactions').doc(reversalId).get()).exists).toBe(true)
    expect(await bal(cash)).toBe(beforeCash + 211)
    expect(await bal(bank)).toBe(beforeBank - 211)
  }, 120_000)

  it('E09 same-key concurrency yields one reversal and one idempotent replay', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const created = await createTransfer(scope, 212, cash, bank)
    const key = uuid()
    const beforeCash = await bal(cash)
    const beforeBank = await bal(bank)
    const [a, b] = await Promise.all([
      reverse(created.transactionId, { reason: 'same key race', idempotencyKey: key, scope }),
      reverse(created.transactionId, { reason: 'same key race', idempotencyKey: key, scope }),
    ])
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    const reusedFlags = [a.data.reused, b.data.reused].sort()
    expect(reusedFlags).toEqual([false, true])
    expect(a.data.reversalTransactionId).toBe(b.data.reversalTransactionId)
    expect(await bal(cash)).toBe(beforeCash + 212)
    expect(await bal(bank)).toBe(beforeBank - 212)
    const audits = await db
      .collection('auditLogs')
      .where('originalTransactionId', '==', created.transactionId)
      .where('action', '==', 'finance.fund_transfer_reversed')
      .get()
    expect(audits.size).toBe(1)
    expect((await db.collection('financialLedger').doc(fundTransferReversalDebitLedgerId(created.transactionId)).get()).exists).toBe(true)
    expect((await db.collection('financialLedger').doc(fundTransferReversalCreditLedgerId(created.transactionId)).get()).exists).toBe(true)
  }, 120_000)

  it('E34 inactive source only still reverses', async () => {
    const scope = new TestScope()
    await scope.snapshotAgency()
    try {
      const created = await createTransfer(scope, 213, cash, bank)
      const db = getFirestore(app)
      const agencyRef = db.collection('settings').doc('agency')
      const before = (await agencyRef.get()).data() as Record<string, unknown>
      const agency = parseAgencySettings(before)
      const nextAccounts = agency.receivingAccounts.map((row) =>
        row.id === cash ? { ...row, active: false } : row,
      )
      await agencyRef.set({ receivingAccounts: nextAccounts }, { merge: true })
      const rev = await reverse(created.transactionId, { reason: 'inactive source only', scope })
      expect(rev.ok).toBe(true)
    } finally {
      await scope.restoreAgency()
    }
  }, 120_000)

  it('E35 inactive destination only still reverses', async () => {
    const scope = new TestScope()
    await scope.snapshotAgency()
    try {
      const created = await createTransfer(scope, 214, cash, bank)
      const db = getFirestore(app)
      const agencyRef = db.collection('settings').doc('agency')
      const before = (await agencyRef.get()).data() as Record<string, unknown>
      const agency = parseAgencySettings(before)
      const nextAccounts = agency.receivingAccounts.map((row) =>
        row.id === bank ? { ...row, active: false } : row,
      )
      await agencyRef.set({ receivingAccounts: nextAccounts }, { merge: true })
      const rev = await reverse(created.transactionId, { reason: 'inactive destination only', scope })
      expect(rev.ok).toBe(true)
    } finally {
      await scope.restoreAgency()
    }
  }, 120_000)

  it('E41 injectable clock immediately before and after Asia/Kolkata midnight', async () => {
    const scope = new TestScope()
    try {
      const beforeMidnight = await createTransfer(scope, 215, cash, bank)
      const justBefore = `${today}T23:59:59+05:30`
      await scope.mutateTx(beforeMidnight.transactionId, {
        businessDate: today,
        createdAt: Timestamp.fromDate(new Date(`${today}T23:59:30+05:30`)),
      })
      const accepted = await reverse(beforeMidnight.transactionId, {
        reason: 'clock before midnight',
        testNowIso: justBefore,
        scope,
      })
      expect(accepted.ok).toBe(true)

      const afterMidnight = await createTransfer(scope, 216, cash, bank)
      const [y, m, d] = today.split('-').map(Number)
      const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
      const justAfter = `${nextDay}T00:00:01+05:30`
      await scope.mutateTx(afterMidnight.transactionId, {
        businessDate: today,
        createdAt: Timestamp.fromDate(new Date(`${today}T23:59:59+05:30`)),
      })
      const rejected = await reverse(afterMidnight.transactionId, {
        reason: 'clock after midnight',
        testNowIso: justAfter,
        scope,
      })
      expect(rejected.ok).toBe(false)
    } finally {
      await scope.restoreMutations()
    }
  }, 120_000)

  it('E27 / E28 inventory and non-finance documents stay unchanged', async () => {
    const scope = new TestScope()
    const db = getFirestore(app)
    const markerId = `5f3_accept_inv_${runId}`
    await db.collection('inventoryBalances').doc(markerId).set({
      marker: true,
      quantity: 7,
      note: scope.note,
      owner: '5f3_acceptance_test',
    })
    try {
      const beforeInv = (await db.collection('inventoryBalances').get()).docs.map((d) => ({
        id: d.id,
        data: d.data(),
      }))
      const beforeLedger = (await db.collection('inventoryLedger').get()).size
      const beforeOpenings = (await db.collection('inventoryOpenings').get()).size
      const beforeGodown = (await db.collection('transactions').where('type', '==', 'godown_sale').get()).size
      const beforeEmpty = (await db.collection('transactions').where('type', '==', 'empty_return').get()).size
      const beforeExpense = (await db.collection('financialLedger').where('entryClass', '==', 'expense').get()).size
      const beforeSale = (await db.collection('financialLedger').where('entryClass', '==', 'sale_collection').get()).size
      const beforeAccessory = (
        await db.collection('financialLedger').where('entryClass', '==', 'accessories_sale_collection').get()
      ).size
      const beforeDues = (await db.collection('moneyObligations').get()).size

      const created = await createTransfer(scope, 217, cash, bank)
      const rev = await reverse(created.transactionId, { reason: 'non effects', scope })
      expect(rev.ok).toBe(true)

      const afterInv = (await db.collection('inventoryBalances').get()).docs.map((d) => ({
        id: d.id,
        data: d.data(),
      }))
      expect(afterInv).toEqual(beforeInv)
      expect((await db.collection('inventoryLedger').get()).size).toBe(beforeLedger)
      expect((await db.collection('inventoryOpenings').get()).size).toBe(beforeOpenings)
      expect((await db.collection('transactions').where('type', '==', 'godown_sale').get()).size).toBe(beforeGodown)
      expect((await db.collection('transactions').where('type', '==', 'empty_return').get()).size).toBe(beforeEmpty)
      expect((await db.collection('financialLedger').where('entryClass', '==', 'expense').get()).size).toBe(beforeExpense)
      expect((await db.collection('financialLedger').where('entryClass', '==', 'sale_collection').get()).size).toBe(beforeSale)
      expect(
        (await db.collection('financialLedger').where('entryClass', '==', 'accessories_sale_collection').get()).size,
      ).toBe(beforeAccessory)
      expect((await db.collection('moneyObligations').get()).size).toBe(beforeDues)
    } finally {
      await db.collection('inventoryBalances').doc(markerId).delete()
    }
  }, 120_000)
})
