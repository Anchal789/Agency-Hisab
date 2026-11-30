/**
 * Restore Phase 5.0 publication markers + Stage 5F.2 configured balances into a
 * local Firestore/Auth emulator for Stage 5F.3 tests.
 *
 * Emulator-only. Does not touch production.
 * Requires explicit HISAB_RESTORE_* hosts. Default ports 8081/9099/5001 are always refused.
 * There is no --allow-default-emulator acceptance bypass.
 *
 * Usage:
 *   HISAB_RESTORE_FIRESTORE_HOST=127.0.0.1:8382 \
 *   HISAB_RESTORE_AUTH_HOST=127.0.0.1:9298 \
 *   node scripts/restore-emulator-5f3-foundation.mjs
 *   node scripts/restore-emulator-5f3-foundation.mjs --force
 */
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import {
  ADMIN_DISPLAY_NAME,
  ADMIN_EMAIL,
  PROJECT_ID,
  assertLocalEmulatorHost,
  buildExpectedFoundation,
  evaluateAdminUserState,
  evaluateFoundationSkip,
  planAdminCredentialRepair,
} from './lib/phase5f3-foundation-guards.mjs'
import { loadPhase5f3EmulatorCredentials } from './lib/phase5f3-emulator-credentials.mjs'

const { adminPassword: ADMIN_PASSWORD } = loadPhase5f3EmulatorCredentials()

process.env.NO_GCE_CHECK = 'true'
process.env.GOOGLE_CLOUD_PROJECT ||= PROJECT_ID
process.env.GCLOUD_PROJECT ||= process.env.GOOGLE_CLOUD_PROJECT

if (process.argv.includes('--allow-default-emulator')) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error:
          '--allow-default-emulator is removed from Stage 5F.3 acceptance restore. Use isolated ports only.',
      },
      null,
      2,
    ),
  )
  process.exit(1)
}

const { initializeApp, deleteApp } = await import('firebase-admin/app')
const { getAuth } = await import('firebase-admin/auth')
const { FieldValue, getFirestore } = await import('firebase-admin/firestore')

const FORCE = process.argv.includes('--force')

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2))
  process.exit(1)
}

const fsHostCheck = assertLocalEmulatorHost(
  process.env.HISAB_RESTORE_FIRESTORE_HOST,
  'HISAB_RESTORE_FIRESTORE_HOST',
)
if (!fsHostCheck.ok) fail(fsHostCheck.error)
const authHostCheck = assertLocalEmulatorHost(
  process.env.HISAB_RESTORE_AUTH_HOST,
  'HISAB_RESTORE_AUTH_HOST',
)
if (!authHostCheck.ok) fail(authHostCheck.error)

const EXPECTED_EMULATOR_HOST = fsHostCheck.host
const EXPECTED_AUTH_HOST = authHostCheck.host

if (process.env.FIRESTORE_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST !== EXPECTED_EMULATOR_HOST) {
  fail(
    `Refusing restore: FIRESTORE_EMULATOR_HOST is already "${process.env.FIRESTORE_EMULATOR_HOST}", expected "${EXPECTED_EMULATOR_HOST}".`,
  )
}
if (
  process.env.FIREBASE_AUTH_EMULATOR_HOST &&
  process.env.FIREBASE_AUTH_EMULATOR_HOST !== EXPECTED_AUTH_HOST
) {
  fail(
    `Refusing restore: FIREBASE_AUTH_EMULATOR_HOST is already "${process.env.FIREBASE_AUTH_EMULATOR_HOST}", expected "${EXPECTED_AUTH_HOST}".`,
  )
}

process.env.FIRESTORE_EMULATOR_HOST = EXPECTED_EMULATOR_HOST
process.env.FIREBASE_AUTH_EMULATOR_HOST = EXPECTED_AUTH_HOST

if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT_ID) {
  fail(`Refusing restore: GCLOUD_PROJECT is "${process.env.GCLOUD_PROJECT}", expected "${PROJECT_ID}".`)
}
if (process.env.GOOGLE_CLOUD_PROJECT && process.env.GOOGLE_CLOUD_PROJECT !== PROJECT_ID) {
  fail(
    `Refusing restore: GOOGLE_CLOUD_PROJECT is "${process.env.GOOGLE_CLOUD_PROJECT}", expected "${PROJECT_ID}".`,
  )
}

const evidence5f2Path = resolve('docs/evidence/phase5f2_final_balances.json')
const evidence5f0Path = resolve('docs/evidence/phase5_0_published_opening_emulator.json')

function loadJson(path, label) {
  if (!existsSync(path)) fail(`Missing ${label}: ${path}`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`Invalid JSON in ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function readFoundationSnapshot(db, expected) {
  const [pub, gate, opening, agency, bals] = await Promise.all([
    db.doc('financePublication/current').get(),
    db.doc('financialOpeningGate/default').get(),
    db.collection('openingSessions').doc(expected.session).get(),
    db.collection('settings').doc('agency').get(),
    db.collection('financialBalances').get(),
  ])
  const balancesById = {}
  for (const doc of bals.docs) {
    balancesById[doc.id] = doc.data() ?? {}
  }
  return {
    publication: pub.exists ? pub.data() : null,
    gate: gate.exists ? gate.data() : null,
    openingSession: opening.exists ? opening.data() : null,
    receivingAccounts: Array.isArray(agency.data()?.receivingAccounts)
      ? agency.data().receivingAccounts
      : [],
    balancesById,
  }
}

async function verifyAdminPasswordSignIn(authHost) {
  const res = await fetch(
    `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        returnSecureToken: true,
      }),
    },
  )
  const json = await res.json()
  if (!json.idToken) {
    return { ok: false, error: json.error?.message ?? String(res.status) }
  }
  return { ok: true, localId: json.localId ?? null }
}

async function ensureAdminProfile(db, uid) {
  await db.collection('users').doc(uid).set(
    {
      phoneE164: '+919876543210',
      authEmail: ADMIN_EMAIL,
      displayName: ADMIN_DISPLAY_NAME,
      role: 'admin',
      status: 'active',
      permissions: {},
      language: 'en',
      mustChangePassword: false,
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: 'restore-5f3',
    },
    { merge: true },
  )
}

async function ensureAuthUsers(auth, db) {
  let user = null
  try {
    user = await auth.getUserByEmail(ADMIN_EMAIL)
  } catch (error) {
    if (error?.code !== 'auth/user-not-found') throw error
  }

  let signInOk = false
  if (user) {
    const probe = await verifyAdminPasswordSignIn(EXPECTED_AUTH_HOST)
    signInOk = probe.ok
  }
  const plan = planAdminCredentialRepair(user, signInOk)

  if (plan.action === 'create') {
    user = await auth.createUser({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      displayName: ADMIN_DISPLAY_NAME,
      emailVerified: true,
    })
  } else if (plan.resetPassword) {
    await auth.updateUser(user.uid, { password: ADMIN_PASSWORD, displayName: ADMIN_DISPLAY_NAME })
  }
  if (plan.setClaims || plan.action === 'create') {
    await auth.setCustomUserClaims(user.uid, { role: 'admin', name: ADMIN_DISPLAY_NAME })
    user = await auth.getUser(user.uid)
  }

  const state = evaluateAdminUserState(user, ADMIN_EMAIL)
  if (!state.ok) fail(state.error)
  await ensureAdminProfile(db, user.uid)

  const signIn = await verifyAdminPasswordSignIn(EXPECTED_AUTH_HOST)
  if (!signIn.ok) fail(`Admin password sign-in failed after credential repair: ${signIn.error}`)

  return {
    email: ADMIN_EMAIL,
    uid: user.uid,
    created: plan.action === 'create',
    passwordReset: Boolean(plan.resetPassword),
    claimsEnsured: true,
    signIn,
  }
}

async function writeFoundation(db, expected) {
  await db.collection('settings').doc('agency').set(
    {
      name: 'Miragpur Indane',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      paymentMethods: [
        { id: 'pm_cash', name: 'Cash', kind: 'cash', active: true },
        { id: 'pm_upi', name: 'UPI', kind: 'upi', active: true },
        { id: 'pm_bank', name: 'Bank', kind: 'bank', active: true },
        { id: 'pm_portal', name: 'Portal', kind: 'indane_portal', active: true },
      ],
      receivingAccounts: expected.receivingAccounts,
      expenseCategories: [],
      inventoryStates: ['filled', 'empty', 'damaged'],
      inventoryCutoverDate: '2026-11-01',
      financialOpeningDate: expected.openingDate,
      ownerLoanOutstandingPaise: 0,
      negativeStockAllowed: false,
      historicalCorrectionRequiresSecondAdmin: true,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  )

  await db.doc('financePublication/current').set({
    publishedSessionId: expected.session,
    publishedGenerationId: expected.generation,
    publishedAt: FieldValue.serverTimestamp(),
  })
  await db.doc('financialOpeningGate/default').set({
    state: expected.gateState,
    mutationEpoch: 0,
    activeSessionId: expected.session,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: 'restore-5f3',
  })
  await db.collection('openingSessions').doc(expected.session).set(
    {
      state: expected.sessionState,
      generationId: expected.generation,
      openingDate: expected.openingDate,
      fence: expected.fence,
      mutationEpochAtPlan: expected.mutationEpochAtPlan,
      createdBy: 'restore-5f3',
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  )

  for (const account of expected.receivingAccounts) {
    await db.collection('financialBalances').doc(account.id).set({
      accountId: account.id,
      balancePaise: expected.balancesById[account.id],
      publishedSessionId: expected.session,
      publishedGenerationId: expected.generation,
      needsReconciliation: false,
      reconciliationReason: null,
      updatedByTransactionId: null,
      updatedAt: FieldValue.serverTimestamp(),
    })
  }
}

const evidence5f2 = loadJson(evidence5f2Path, 'phase5f2_final_balances.json')
const evidence5f0 = loadJson(evidence5f0Path, 'phase5_0_published_opening_emulator.json')
const built = buildExpectedFoundation(evidence5f2, evidence5f0)
if (!built.ok) fail(built.error)
const expected = built.expected

const app = initializeApp({ projectId: PROJECT_ID }, `restore5f3-${Date.now()}`)
const db = getFirestore(app)
const auth = getAuth(app)

try {
  const authUser = await ensureAuthUsers(auth, db)
  const before = await readFoundationSnapshot(db, expected)
  const skipEval = evaluateFoundationSkip(before, expected)

  let restored = false
  let forced = false
  if (skipEval.canSkip && !FORCE) {
    // Exact foundation already present — Auth was still repaired/verified above.
  } else if (skipEval.canSkip && FORCE) {
    await writeFoundation(db, expected)
    restored = true
    forced = true
  } else if (!before.publication && Object.keys(before.balancesById).length === 0 && !before.gate) {
    await writeFoundation(db, expected)
    restored = true
  } else if (FORCE) {
    await writeFoundation(db, expected)
    restored = true
    forced = true
  } else {
    fail(
      `Emulator foundation is incomplete or inconsistent; refusing skip. Problems: ${skipEval.problems.join('; ')}. Re-run with --force only on the intended isolated emulator.`,
    )
  }

  const after = await readFoundationSnapshot(db, expected)
  const afterEval = evaluateFoundationSkip(after, expected)
  if (!afterEval.ok) {
    fail(`Post-restore foundation verification failed: ${afterEval.problems.join('; ')}`)
  }

  const report = {
    ok: true,
    restored,
    forced,
    skipped: !restored,
    emulator: {
      firestore: process.env.FIRESTORE_EMULATOR_HOST,
      auth: process.env.FIREBASE_AUTH_EMULATOR_HOST,
      projectId: PROJECT_ID,
    },
    publication: {
      publishedSessionId: after.publication?.publishedSessionId ?? null,
      publishedGenerationId: after.publication?.publishedGenerationId ?? null,
    },
    gate: {
      state: after.gate?.state ?? null,
      activeSessionId: after.gate?.activeSessionId ?? null,
    },
    openingSession: {
      state: after.openingSession?.state ?? null,
      generationId: after.openingSession?.generationId ?? null,
    },
    accountCount: expected.receivingAccounts.length,
    /** Evidence field totalConfiguredBalancePaise is integer paise across configured destinations. */
    totalConfiguredBalancePaise: expected.totalConfiguredBalancePaise,
    artificialSaleCollectionSeeded: false,
    authUser,
    allowDefaultEmulator: false,
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  await deleteApp(app)
}
