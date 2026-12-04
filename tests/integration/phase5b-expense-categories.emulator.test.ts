/**
 * @vitest-environment node
 *
 * Stage 5B Step 2 — expense category settings.
 * Isolated emulator: auth 9392, firestore 8492, functions 5102.
 * Refuses shared, Stage 5A, and Stage 5F.3 ports.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const FIRESTORE_PORT = '8492'
const AUTH_PORT = '9392'
const FUNCTIONS_PORT = '5102'
const BANNED_PORTS = new Set(['8081', '9099', '5001', '8382', '9298', '5003', '8491', '9391', '5101', '9199'])
for (const port of [FIRESTORE_PORT, AUTH_PORT, FUNCTIONS_PORT]) {
  if (BANNED_PORTS.has(port)) throw new Error(`Refusing banned emulator port ${port}`)
}

const PROJECT_ID = 'hisab-9d3e4'
const AUTH_HOST = `127.0.0.1:${AUTH_PORT}`
const FUNCTIONS_HOST = `127.0.0.1:${FUNCTIONS_PORT}`

const TEA = { id: 'cat_tea', name: 'Tea', active: true }
const FUEL = { id: 'cat_fuel', name: 'Fuel', active: false }
const PAYMENT_METHOD = { id: 'method_cash_5b', name: 'Cash', kind: 'cash', active: true }
const DESTINATION = { id: 'acct_cash_5b', name: 'Cash drawer', kind: 'cash', active: true, ownership: 'agency' }

type CallResult<T> = { ok: true; data: T } | { ok: false; message: string; status: string; code: string | null }
type Category = { id: string; name: string; active: boolean }
type Saved = { ok: boolean; action: string; items: Category[] }

let app: App

describe('Stage 5B Step 2 expense categories (isolated emulator)', () => {
  let adminToken = ''
  let staffToken = ''
  let staffCreateToken = ''

  beforeAll(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${FIRESTORE_PORT}`
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST
    app = initializeApp({ projectId: PROJECT_ID }, `p5b-step2-${Date.now()}`)
    const db = getFirestore(app)
    const auth = getAuth(app)

    async function ensureUser(email: string, password: string, role: 'admin' | 'staff', expensesCreate = false) {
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
          permissions: { 'expenses.create': expensesCreate },
        })
      }
      return user.uid
    }

    await ensureUser('admin.5b.step2@users.hisab.internal', 'Admin@123', 'admin')
    await ensureUser('staff.5b.step2@users.hisab.internal', 'Staff@123', 'staff', false)
    await ensureUser('staff.exp.5b.step2@users.hisab.internal', 'Staff@123', 'staff', true)
    adminToken = await signIn('admin.5b.step2@users.hisab.internal', 'Admin@123')
    staffToken = await signIn('staff.5b.step2@users.hisab.internal', 'Staff@123')
    staffCreateToken = await signIn('staff.exp.5b.step2@users.hisab.internal', 'Staff@123')
  })

  beforeEach(async () => {
    await getFirestore(app).collection('settings').doc('agency').set({
      name: 'Miragpur Indane Gas Agency',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      paymentMethods: [PAYMENT_METHOD],
      receivingAccounts: [DESTINATION],
      expenseCategories: [TEA, FUEL],
    })
    await getFirestore(app).collection('transactions').doc('exp_snapshot').set({
      type: 'expense',
      categorySnapshot: { categoryId: TEA.id, name: 'Tea' },
      financePayload: { categoryId: TEA.id, categoryName: 'Tea' },
    })
    await getFirestore(app).collection('financialLedger').doc('expense_exp_snapshot').set({
      entryClass: 'expense',
      amountPaise: 100,
    })
    await getFirestore(app).collection('financialBalances').doc(DESTINATION.id).set({ balancePaise: 5000 })
  })

  afterAll(async () => {
    await Promise.all(getApps().filter((item) => item.name.startsWith('p5b-step2-')).map((item) => deleteApp(item)))
  })

  it('lets an admin add, rename, and deactivate a category', async () => {
    const added = await save(adminToken, [TEA, FUEL, { id: 'cat_rent', name: 'Rent', active: true }])
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.data.items.map((item) => item.id)).toEqual(['cat_tea', 'cat_fuel', 'cat_rent'])

    const renamed = await save(adminToken, [
      { ...TEA, name: 'Chai' },
      FUEL,
      { id: 'cat_rent', name: 'Rent', active: true },
    ])
    expect(renamed.ok).toBe(true)
    if (!renamed.ok) return
    expect(renamed.data.items.find((item) => item.id === 'cat_tea')?.name).toBe('Chai')

    const deactivated = await save(adminToken, [
      { id: 'cat_tea', name: 'Chai', active: false },
      FUEL,
      { id: 'cat_rent', name: 'Rent', active: true },
    ])
    expect(deactivated.ok).toBe(true)
    if (!deactivated.ok) return
    expect(deactivated.data.items.find((item) => item.id === 'cat_tea')?.active).toBe(false)
    expect((await categories()).find((item) => item.id === 'cat_rent')?.active).toBe(true)
  })

  it('rejects removal of an active or inactive category id', async () => {
    const activeRemoved = await save(adminToken, [FUEL])
    expect(activeRemoved.ok).toBe(false)
    if (activeRemoved.ok) return
    expect(activeRemoved.code).toBe('removed_category_id')

    const inactiveRemoved = await save(adminToken, [TEA])
    expect(inactiveRemoved.ok).toBe(false)
    if (inactiveRemoved.ok) return
    expect(inactiveRemoved.code).toBe('removed_category_id')
    expect((await categories()).map((item) => item.id).sort()).toEqual(['cat_fuel', 'cat_tea'])
  })

  it('rejects duplicate ids, duplicate normalized names, more than 40, and reactivation', async () => {
    const duplicateId = await save(adminToken, [TEA, { ...FUEL, id: TEA.id }])
    expect(duplicateId.ok).toBe(false)

    const duplicateName = await save(adminToken, [TEA, { ...FUEL, name: ' tea ' }])
    expect(duplicateName.ok).toBe(false)
    if (duplicateName.ok) return
    expect(duplicateName.code).toBe('duplicate_category_name')

    const tooMany = await save(
      adminToken,
      Array.from({ length: 41 }, (_, index) => ({ id: `cat_${index}`, name: `Category ${index}`, active: true })),
    )
    expect(tooMany.ok).toBe(false)

    const reactivated = await save(adminToken, [TEA, { ...FUEL, active: true }])
    expect(reactivated.ok).toBe(false)
    if (reactivated.ok) return
    expect(reactivated.code).toBe('category_reactivation_blocked')
    expect((await categories()).find((item) => item.id === 'cat_fuel')?.active).toBe(false)
  })

  it('denies staff, staff with expenses.create, and a signed-out caller', async () => {
    for (const token of [staffToken, staffCreateToken, null]) {
      const result = await save(token, [TEA, FUEL, { id: 'cat_rent', name: 'Rent', active: true }])
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.status === 'PERMISSION_DENIED' || result.status === 'UNAUTHENTICATED').toBe(true)
    }
    expect((await categories()).map((item) => item.id)).toEqual(['cat_tea', 'cat_fuel'])
  })

  it('ignores a fabricated shorter list and leaves unrelated settings and snapshots unchanged', async () => {
    const bypass = await save(adminToken, [{ ...TEA, name: 'Only tea' }])
    expect(bypass.ok).toBe(false)
    const doc = await agency()
    expect(doc.expenseCategories).toEqual([TEA, FUEL])
    expect(doc.name).toBe('Miragpur Indane Gas Agency')
    expect(doc.paymentMethods).toEqual([PAYMENT_METHOD])
    expect(doc.receivingAccounts).toEqual([DESTINATION])
    expect(doc.timezone).toBe('Asia/Kolkata')

    const renamed = await save(adminToken, [{ ...TEA, name: 'Chai' }, FUEL])
    expect(renamed.ok).toBe(true)
    const db = getFirestore(app)
    expect((await db.collection('transactions').doc('exp_snapshot').get()).data()).toMatchObject({
      categorySnapshot: { categoryId: 'cat_tea', name: 'Tea' },
      financePayload: { categoryName: 'Tea' },
    })
    expect((await db.collection('financialLedger').doc('expense_exp_snapshot').get()).data()).toMatchObject({
      amountPaise: 100,
    })
    expect((await db.collection('financialBalances').doc(DESTINATION.id).get()).data()).toMatchObject({
      balancePaise: 5000,
    })
  })

  it('does not drop a category id when two updates commit together', async () => {
    const first = save(adminToken, [TEA, FUEL, { id: 'cat_rent', name: 'Rent', active: true }])
    const second = save(adminToken, [TEA, FUEL, { id: 'cat_oil', name: 'Oil', active: true }])
    const [left, right] = await Promise.all([first, second])
    const stored = await categories()
    expect(stored.map((item) => item.id)).toEqual(expect.arrayContaining(['cat_tea', 'cat_fuel']))
    const successes = [left, right].filter((result) => result.ok)
    expect(successes.length).toBe(1)
    const winner = successes[0]
    if (!winner || !winner.ok) return
    for (const item of winner.data.items) {
      expect(stored.map((row) => row.id)).toContain(item.id)
    }
    const failure = [left, right].find((result) => !result.ok)
    expect(failure && !failure.ok ? failure.code : null).toBe('removed_category_id')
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

async function save(idToken: string | null, items: Category[]): Promise<CallResult<Saved>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (idToken) headers.Authorization = `Bearer ${idToken}`
  const res = await fetch(`http://${FUNCTIONS_HOST}/${PROJECT_ID}/asia-south1/manageAgencyConfig`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data: { action: 'setExpenseCategories', payload: { items } } }),
  })
  const json = (await res.json()) as {
    result?: Saved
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
  return { ok: true, data: json.result as Saved }
}

async function agency(): Promise<Record<string, unknown> & { expenseCategories: Category[] }> {
  const snap = await getFirestore(app).collection('settings').doc('agency').get()
  return snap.data() as Record<string, unknown> & { expenseCategories: Category[] }
}

async function categories(): Promise<Category[]> {
  return (await agency()).expenseCategories
}
