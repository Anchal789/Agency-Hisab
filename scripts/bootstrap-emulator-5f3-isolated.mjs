/**
 * Stage 5F.3 isolated-emulator bootstrap orchestrator.
 *
 * Targets ONLY firebase.5f3-accept.json ports:
 *   project hisab-9d3e4
 *   Firestore 127.0.0.1:8382
 *   Auth      127.0.0.1:9298
 *   Functions 127.0.0.1:5003
 *   Hub       127.0.0.1:4408
 *
 * Never falls back to 8081 / 9099 / 5001.
 * --allow-default-emulator is rejected and never forwarded to restore.
 * Does not start the emulator itself — start firebase.5f3-accept.json first.
 * Does not touch production.
 *
 * Usage (after isolated emulators are ready):
 *   node scripts/bootstrap-emulator-5f3-isolated.mjs
 *   node scripts/bootstrap-emulator-5f3-isolated.mjs --force
 */
import { spawn } from 'child_process'
import { createConnection } from 'net'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import {
  ADMIN_EMAIL,
  ISOLATED_AUTH_HOST,
  ISOLATED_FIRESTORE_HOST,
  ISOLATED_FUNCTIONS_HOST,
  ISOLATED_HUB_HOST,
  PROJECT_ID,
  assertIsolatedHosts,
  buildExpectedFoundation,
  evaluateAuthEmulatorIdentity,
  evaluateFoundationSkip,
  evaluateFunctionsEmulatorIdentity,
  evaluateHubEmulatorIdentity,
} from './lib/phase5f3-foundation-guards.mjs'
import { loadPhase5f3EmulatorCredentials } from './lib/phase5f3-emulator-credentials.mjs'

const { adminPassword: ADMIN_PASSWORD } = loadPhase5f3EmulatorCredentials()

const FORCE = process.argv.includes('--force')

if (process.argv.includes('--allow-default-emulator')) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error:
          'Isolated acceptance bootstrap rejects --allow-default-emulator. Use firebase.5f3-accept.json ports only.',
      },
      null,
      2,
    ),
  )
  process.exit(1)
}

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2))
  process.exit(1)
}

const hostPlan = assertIsolatedHosts({
  firestoreHost: ISOLATED_FIRESTORE_HOST,
  authHost: ISOLATED_AUTH_HOST,
  functionsHost: ISOLATED_FUNCTIONS_HOST,
  hubHost: ISOLATED_HUB_HOST,
  projectId: PROJECT_ID,
  allowDefaultEmulator: false,
})
if (!hostPlan.ok) fail(hostPlan.error)

function assertPort(hostPort) {
  const [host, portText] = hostPort.split(':')
  const port = Number(portText)
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port })
    socket.setTimeout(2000)
    socket.on('connect', () => {
      socket.destroy()
      resolvePromise(true)
    })
    socket.on('timeout', () => {
      socket.destroy()
      resolvePromise(false)
    })
    socket.on('error', () => resolvePromise(false))
  })
}

async function requireListening(label, hostPort) {
  const ok = await assertPort(hostPort)
  if (!ok) {
    fail(
      `${label} is not listening on ${hostPort}. Start the isolated emulator first with firebase.5f3-accept.json, then re-run this script.`,
    )
  }
}

async function fetchText(url) {
  try {
    const res = await fetch(url, { method: 'GET' })
    const text = await res.text()
    return { status: res.status, text }
  } catch (error) {
    return { status: 0, text: error instanceof Error ? error.message : String(error) }
  }
}

async function verifyEmulatorIdentity() {
  const hub = await fetchText(`http://${ISOLATED_HUB_HOST}/emulators`)
  let hubJson = null
  try {
    hubJson = JSON.parse(hub.text)
  } catch {
    fail(`Emulator hub at ${ISOLATED_HUB_HOST} did not return JSON /emulators. Not the expected Firebase hub.`)
  }
  const hubEval = evaluateHubEmulatorIdentity(hubJson, {
    firestoreHost: ISOLATED_FIRESTORE_HOST,
    authHost: ISOLATED_AUTH_HOST,
    functionsHost: ISOLATED_FUNCTIONS_HOST,
  })
  if (!hubEval.ok) fail(hubEval.error)

  const authConfig = await fetchText(
    `http://${ISOLATED_AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/config`,
  )
  const authEval = evaluateAuthEmulatorIdentity(authConfig.status, authConfig.text, PROJECT_ID)
  if (!authEval.ok) fail(authEval.error)

  const functionsRoot = await fetchText(`http://${ISOLATED_FUNCTIONS_HOST}/`)
  const fnEval = evaluateFunctionsEmulatorIdentity(
    functionsRoot.status,
    functionsRoot.text,
    PROJECT_ID,
  )
  if (!fnEval.ok) fail(fnEval.error)

  return {
    hub: hubEval,
    authStatus: authConfig.status,
    functionsStatus: functionsRoot.status,
  }
}

async function verifyAdminSignIn() {
  const res = await fetch(
    `http://${ISOLATED_AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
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
    fail(`Post-bootstrap Admin sign-in failed: ${json.error?.message ?? res.status}`)
  }
  return { ok: true, localId: json.localId ?? null }
}

function loadJson(path, label) {
  if (!existsSync(path)) fail(`Missing ${label}: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function runRestore() {
  return new Promise((resolvePromise, reject) => {
    const args = [resolve('scripts/restore-emulator-5f3-foundation.mjs')]
    if (FORCE) args.push('--force')
    // Never forward --allow-default-emulator.
    const child = spawn(process.execPath, args, {
      cwd: resolve('.'),
      env: {
        ...process.env,
        NO_GCE_CHECK: 'true',
        GOOGLE_CLOUD_PROJECT: PROJECT_ID,
        GCLOUD_PROJECT: PROJECT_ID,
        HISAB_RESTORE_FIRESTORE_HOST: ISOLATED_FIRESTORE_HOST,
        HISAB_RESTORE_AUTH_HOST: ISOLATED_AUTH_HOST,
        FIRESTORE_EMULATOR_HOST: ISOLATED_FIRESTORE_HOST,
        FIREBASE_AUTH_EMULATOR_HOST: ISOLATED_AUTH_HOST,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
      process.stdout.write(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      process.stderr.write(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function verifyFoundation(expected) {
  process.env.NO_GCE_CHECK = 'true'
  process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID
  process.env.GCLOUD_PROJECT = PROJECT_ID
  process.env.FIRESTORE_EMULATOR_HOST = ISOLATED_FIRESTORE_HOST
  process.env.FIREBASE_AUTH_EMULATOR_HOST = ISOLATED_AUTH_HOST

  const { initializeApp, deleteApp } = await import('firebase-admin/app')
  const { getFirestore } = await import('firebase-admin/firestore')

  const app = initializeApp({ projectId: PROJECT_ID }, `bootstrap5f3-${Date.now()}`)
  const db = getFirestore(app)
  try {
    const [pub, gate, opening, agencySnap, bals] = await Promise.all([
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
    const snapshot = {
      publication: pub.exists ? pub.data() : null,
      gate: gate.exists ? gate.data() : null,
      openingSession: opening.exists ? opening.data() : null,
      receivingAccounts: Array.isArray(agencySnap.data()?.receivingAccounts)
        ? agencySnap.data().receivingAccounts
        : [],
      balancesById,
    }
    const evalResult = evaluateFoundationSkip(snapshot, expected)
    if (!evalResult.ok) {
      fail(`Post-bootstrap foundation verification failed: ${evalResult.problems.join('; ')}`)
    }
    return {
      publication: {
        publishedSessionId: snapshot.publication?.publishedSessionId,
        publishedGenerationId: snapshot.publication?.publishedGenerationId,
      },
      gate: {
        state: snapshot.gate?.state,
        activeSessionId: snapshot.gate?.activeSessionId,
      },
      openingSession: {
        state: snapshot.openingSession?.state,
        generationId: snapshot.openingSession?.generationId,
      },
      accountCount: expected.receivingAccounts.length,
      totalConfiguredBalancePaise: expected.totalConfiguredBalancePaise,
      balanceDocCount: bals.size,
    }
  } finally {
    await deleteApp(app)
  }
}

const evidence5f2 = loadJson(
  resolve('docs/evidence/phase5f2_final_balances.json'),
  'phase5f2_final_balances.json',
)
const evidence5f0 = loadJson(
  resolve('docs/evidence/phase5_0_published_opening_emulator.json'),
  'phase5_0_published_opening_emulator.json',
)
const built = buildExpectedFoundation(evidence5f2, evidence5f0)
if (!built.ok) fail(built.error)

await requireListening('Firestore', ISOLATED_FIRESTORE_HOST)
await requireListening('Auth', ISOLATED_AUTH_HOST)
await requireListening('Functions', ISOLATED_FUNCTIONS_HOST)
await requireListening('Hub', ISOLATED_HUB_HOST)

const identity = await verifyEmulatorIdentity()

const restore = await runRestore()
if (restore.code !== 0) {
  fail(`Foundation restore exited with code ${restore.code}.`)
}

const adminSignIn = await verifyAdminSignIn()
const foundation = await verifyFoundation(built.expected)

console.log(
  JSON.stringify(
    {
      ok: true,
      projectId: PROJECT_ID,
      emulator: {
        firestore: ISOLATED_FIRESTORE_HOST,
        auth: ISOLATED_AUTH_HOST,
        functions: ISOLATED_FUNCTIONS_HOST,
        hub: ISOLATED_HUB_HOST,
      },
      identity,
      adminEmail: ADMIN_EMAIL,
      adminSignIn,
      foundation,
      allowDefaultEmulator: false,
      note: 'Isolated bootstrap complete. Do not point tests at 8081/9099/5001.',
    },
    null,
    2,
  ),
)
