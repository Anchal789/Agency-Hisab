/**
 * Shared Stage 5F.3 foundation guards for isolated emulator bootstrap/restore.
 * Pure validation helpers are unit-tested without live emulators.
 */

export const PROJECT_ID = 'hisab-9d3e4'
export const ISOLATED_FIRESTORE_HOST = '127.0.0.1:8382'
export const ISOLATED_AUTH_HOST = '127.0.0.1:9298'
export const ISOLATED_FUNCTIONS_HOST = '127.0.0.1:5003'
export const ISOLATED_HUB_HOST = '127.0.0.1:4408'

export const BANNED_DEFAULT_PORTS = new Set(['8081', '9099', '5001'])

export const ADMIN_EMAIL = '919876543210@users.hisab.internal'
/** Emulator Admin password is loaded via phase5f3-emulator-credentials.mjs (local-only). */
export const ADMIN_DISPLAY_NAME = 'Administrator'

export const PUB_SESSION = '9b618b21-824a-4d16-934f-c93754447648'
export const PUB_GEN = 'gen_mws7ampa_mnapjzo9'

/**
 * Validate a restore/bootstrap host string.
 * Always refuses default emulator ports. Never falls back.
 */
export function assertLocalEmulatorHost(value, label) {
  if (!value) {
    return {
      ok: false,
      error: `${label} is required. Set it explicitly. Silent fallback is disabled.`,
    }
  }
  if (!/^127\.0\.0\.1:\d+$/.test(value)) {
    return { ok: false, error: `Refusing non-local emulator host "${value}" for ${label}.` }
  }
  const port = value.split(':')[1]
  if (BANNED_DEFAULT_PORTS.has(port)) {
    return {
      ok: false,
      error: `Refusing default-emulator port in ${label}="${value}". Isolated acceptance must use non-default ports.`,
    }
  }
  return { ok: true, host: value }
}

export function assertIsolatedHosts(input) {
  const checks = [
    assertLocalEmulatorHost(input.firestoreHost, 'Firestore host'),
    assertLocalEmulatorHost(input.authHost, 'Auth host'),
    assertLocalEmulatorHost(input.functionsHost, 'Functions host'),
    assertLocalEmulatorHost(input.hubHost, 'Hub host'),
  ]
  for (const check of checks) {
    if (!check.ok) return check
  }
  if (input.firestoreHost !== ISOLATED_FIRESTORE_HOST) {
    return {
      ok: false,
      error: `Firestore host must be ${ISOLATED_FIRESTORE_HOST}, got "${input.firestoreHost}".`,
    }
  }
  if (input.authHost !== ISOLATED_AUTH_HOST) {
    return { ok: false, error: `Auth host must be ${ISOLATED_AUTH_HOST}, got "${input.authHost}".` }
  }
  if (input.functionsHost !== ISOLATED_FUNCTIONS_HOST) {
    return {
      ok: false,
      error: `Functions host must be ${ISOLATED_FUNCTIONS_HOST}, got "${input.functionsHost}".`,
    }
  }
  if (input.hubHost !== ISOLATED_HUB_HOST) {
    return { ok: false, error: `Hub host must be ${ISOLATED_HUB_HOST}, got "${input.hubHost}".` }
  }
  if (input.projectId !== PROJECT_ID) {
    return { ok: false, error: `Project ID must be ${PROJECT_ID}, got "${input.projectId}".` }
  }
  if (input.allowDefaultEmulator === true) {
    return {
      ok: false,
      error: 'Isolated acceptance forbids --allow-default-emulator / allowDefaultEmulator.',
    }
  }
  return { ok: true }
}

export function buildExpectedFoundation(evidence5f2, evidence5f0) {
  if (!Array.isArray(evidence5f2?.balances) || evidence5f2.balances.length === 0) {
    return { ok: false, error: '5F.2 evidence balances[] is missing or empty.' }
  }
  for (const row of evidence5f2.balances) {
    if (!row?.id || typeof row.name !== 'string' || typeof row.kind !== 'string' || typeof row.ownership !== 'string') {
      return { ok: false, error: `5F.2 evidence balance row invalid: ${row?.id ?? '(missing id)'}` }
    }
    if (!Number.isSafeInteger(row.balancePaise) || row.balancePaise < 0) {
      return { ok: false, error: `5F.2 evidence balance ${row.id} has invalid balancePaise.` }
    }
  }
  const sumPaise = evidence5f2.balances.reduce((s, b) => s + b.balancePaise, 0)
  if (
    Number.isSafeInteger(evidence5f2.totalConfiguredBalancePaise) &&
    evidence5f2.totalConfiguredBalancePaise !== sumPaise
  ) {
    return {
      ok: false,
      error: `Evidence totalConfiguredBalancePaise (${evidence5f2.totalConfiguredBalancePaise}) does not match balance sum (${sumPaise}).`,
    }
  }

  const session =
    evidence5f2.publication?.publishedSessionId ||
    evidence5f0.session?.id ||
    evidence5f0.publication?.publishedSessionId
  const generation =
    evidence5f2.publication?.publishedGenerationId ||
    evidence5f0.session?.generationId ||
    evidence5f0.publication?.publishedGenerationId
  if (typeof session !== 'string' || !session) {
    return { ok: false, error: 'Evidence missing publishedSessionId.' }
  }
  if (typeof generation !== 'string' || !generation) {
    return { ok: false, error: 'Evidence missing publishedGenerationId.' }
  }
  if (session !== PUB_SESSION || generation !== PUB_GEN) {
    return {
      ok: false,
      error: `Evidence publication markers must equal suite constants (${PUB_SESSION} / ${PUB_GEN}).`,
    }
  }
  const session5f0 = evidence5f0.session?.id || evidence5f0.publication?.publishedSessionId
  const gen5f0 = evidence5f0.session?.generationId || evidence5f0.publication?.publishedGenerationId
  if (session5f0 && session5f0 !== session) {
    return { ok: false, error: `5.0/5F.2 session mismatch: ${session} vs ${session5f0}` }
  }
  if (gen5f0 && gen5f0 !== generation) {
    return { ok: false, error: `5.0/5F.2 generation mismatch: ${generation} vs ${gen5f0}` }
  }

  const receivingAccounts = evidence5f2.balances.map((b) => ({
    id: b.id,
    name: b.name,
    kind: b.kind,
    ownership: b.ownership,
    active: true,
  }))

  return {
    ok: true,
    expected: {
      session,
      generation,
      /** Integer paise total across configured destination balances from evidence. */
      totalConfiguredBalancePaise: sumPaise,
      receivingAccounts,
      balancesById: Object.fromEntries(evidence5f2.balances.map((b) => [b.id, b.balancePaise])),
      openingDate: evidence5f0.session?.openingDate || '2026-11-19',
      fence: evidence5f0.session?.fence ?? 1,
      mutationEpochAtPlan: evidence5f0.session?.mutationEpochAtPlan ?? 0,
      gateState: 'published',
      sessionState: 'published',
    },
  }
}

/**
 * Decide whether an already-populated emulator can skip rewrite.
 * Matching publication alone is never enough — every expected balance and gate field must match.
 */
export function evaluateFoundationSkip(snapshot, expected) {
  const problems = []
  if (!snapshot?.publication) problems.push('financePublication/current missing')
  if (snapshot.publication?.publishedSessionId !== expected.session) {
    problems.push(
      `publication session ${snapshot.publication?.publishedSessionId ?? 'null'} != ${expected.session}`,
    )
  }
  if (snapshot.publication?.publishedGenerationId !== expected.generation) {
    problems.push(
      `publication generation ${snapshot.publication?.publishedGenerationId ?? 'null'} != ${expected.generation}`,
    )
  }

  if (!snapshot?.gate) problems.push('financialOpeningGate/default missing')
  if (snapshot.gate?.state !== expected.gateState) {
    problems.push(`gate state ${snapshot.gate?.state ?? 'null'} != ${expected.gateState}`)
  }
  if (snapshot.gate?.activeSessionId !== expected.session) {
    problems.push(`gate activeSessionId ${snapshot.gate?.activeSessionId ?? 'null'} != ${expected.session}`)
  }
  // Gate documents in this project store session via activeSessionId; generation is on publication + opening session.
  if (
    snapshot.gate?.publishedGenerationId != null &&
    snapshot.gate.publishedGenerationId !== expected.generation
  ) {
    problems.push(
      `gate publishedGenerationId ${snapshot.gate.publishedGenerationId} != ${expected.generation}`,
    )
  }

  if (!snapshot?.openingSession) problems.push(`openingSessions/${expected.session} missing`)
  if (snapshot.openingSession?.state !== expected.sessionState) {
    problems.push(`opening session state ${snapshot.openingSession?.state ?? 'null'} != ${expected.sessionState}`)
  }
  if (snapshot.openingSession?.generationId !== expected.generation) {
    problems.push(
      `opening session generationId ${snapshot.openingSession?.generationId ?? 'null'} != ${expected.generation}`,
    )
  }

  const accounts = Array.isArray(snapshot.receivingAccounts) ? snapshot.receivingAccounts : []
  for (const expectedAccount of expected.receivingAccounts) {
    const actual = accounts.find((row) => row.id === expectedAccount.id)
    if (!actual) {
      problems.push(`receiving account missing: ${expectedAccount.id}`)
      continue
    }
    if (actual.kind !== expectedAccount.kind) {
      problems.push(`account ${expectedAccount.id} kind ${actual.kind} != ${expectedAccount.kind}`)
    }
    if (actual.ownership !== expectedAccount.ownership) {
      problems.push(
        `account ${expectedAccount.id} ownership ${actual.ownership} != ${expectedAccount.ownership}`,
      )
    }
    if (actual.active === false) {
      problems.push(`account ${expectedAccount.id} is inactive`)
    }
  }

  const hasCash = expected.receivingAccounts.some((a) => a.kind === 'cash' && a.ownership === 'agency')
  const hasBank = expected.receivingAccounts.some((a) => a.kind === 'bank' && a.ownership === 'agency')
  const hasUpi = expected.receivingAccounts.some((a) => a.kind === 'upi' && a.ownership === 'agency')
  if (!hasCash || !hasBank || !hasUpi) {
    problems.push('evidence must include agency-owned cash, bank, and UPI accounts')
  } else {
    const activeAgency = accounts.filter((a) => a.active !== false && a.ownership === 'agency')
    if (!activeAgency.some((a) => a.kind === 'cash')) problems.push('active agency cash missing')
    if (!activeAgency.some((a) => a.kind === 'bank')) problems.push('active agency bank missing')
    if (!activeAgency.some((a) => a.kind === 'upi')) problems.push('active agency upi missing')
  }

  const balances = snapshot.balancesById && typeof snapshot.balancesById === 'object' ? snapshot.balancesById : {}
  let configuredTotal = 0
  for (const [accountId, expectedPaise] of Object.entries(expected.balancesById)) {
    const row = balances[accountId]
    if (!row) {
      problems.push(`balance missing for ${accountId}`)
      continue
    }
    if (Number(row.balancePaise) !== expectedPaise) {
      problems.push(
        `balance ${accountId} paise ${row.balancePaise} != expected ${expectedPaise}`,
      )
    }
    if (row.publishedSessionId !== expected.session) {
      problems.push(`balance ${accountId} publishedSessionId mismatch`)
    }
    if (row.publishedGenerationId !== expected.generation) {
      problems.push(`balance ${accountId} publishedGenerationId mismatch`)
    }
    if (row.needsReconciliation === true) {
      problems.push(`balance ${accountId} needsReconciliation=true`)
    }
    configuredTotal += Number(row.balancePaise) || 0
  }
  if (configuredTotal !== expected.totalConfiguredBalancePaise) {
    problems.push(
      `configured total ${configuredTotal} paise != evidence totalConfiguredBalancePaise ${expected.totalConfiguredBalancePaise}`,
    )
  }

  if (problems.length) {
    return { ok: false, canSkip: false, problems }
  }
  return { ok: true, canSkip: true, problems: [] }
}

/**
 * Validate hub /emulators payload against the isolated accept config.
 */
export function evaluateHubEmulatorIdentity(hubJson, expected) {
  if (!hubJson || typeof hubJson !== 'object') {
    return { ok: false, error: 'Emulator hub /emulators response missing or invalid.' }
  }
  const firestore = hubJson.firestore || hubJson.emulators?.firestore
  const auth = hubJson.auth || hubJson.emulators?.auth
  const functions = hubJson.functions || hubJson.emulators?.functions
  if (!firestore || !auth || !functions) {
    return {
      ok: false,
      error: 'Hub response must include firestore, auth, and functions emulator entries.',
    }
  }

  const normHost = (host) => (host === 'localhost' ? '127.0.0.1' : host)
  const fsHost = `${normHost(firestore.host)}:${firestore.port}`
  const authHost = `${normHost(auth.host)}:${auth.port}`
  const fnHost = `${normHost(functions.host)}:${functions.port}`

  if (fsHost !== expected.firestoreHost) {
    return { ok: false, error: `Hub Firestore ${fsHost} != expected ${expected.firestoreHost}` }
  }
  if (authHost !== expected.authHost) {
    return { ok: false, error: `Hub Auth ${authHost} != expected ${expected.authHost}` }
  }
  if (fnHost !== expected.functionsHost) {
    return { ok: false, error: `Hub Functions ${fnHost} != expected ${expected.functionsHost}` }
  }
  return { ok: true, firestoreHost: fsHost, authHost, functionsHost: fnHost }
}

export function evaluateAuthEmulatorIdentity(status, bodyText, projectId) {
  if (status === 404) {
    return { ok: false, error: 'Auth emulator identity endpoint returned 404.' }
  }
  // Auth emulator typically answers with a non-empty body / known failure shape for unknown routes,
  // or succeeds for emulator config routes. Reject empty production-like HTML homepage only when status 200 and Google cloud.
  if (typeof bodyText === 'string' && /accounts\.google\.com|Firebase console/i.test(bodyText)) {
    return { ok: false, error: 'Auth host appears to be production, not the Auth emulator.' }
  }
  if (status >= 500) {
    return { ok: false, error: `Auth emulator identity check failed with status ${status}.` }
  }
  if (projectId && typeof bodyText === 'string' && bodyText.includes('projectId') && !bodyText.includes(projectId)) {
    return { ok: false, error: `Auth emulator response does not mention project ${projectId}.` }
  }
  return { ok: true }
}

export function evaluateFunctionsEmulatorIdentity(status, bodyText, projectId) {
  if (status === 404 && typeof bodyText === 'string' && /Cannot (GET|POST)/i.test(bodyText)) {
    // Functions emulator often returns Express-style 404 for bare root — that still proves a local functions process.
    return { ok: true }
  }
  if (status >= 200 && status < 500) return { ok: true }
  if (typeof bodyText === 'string' && bodyText.includes(projectId)) return { ok: true }
  return { ok: false, error: `Functions emulator identity check failed with status ${status}.` }
}

export function evaluateAdminUserState(user, expectedEmail) {
  if (!user) return { ok: false, error: 'Admin Auth user missing.' }
  if (user.email !== expectedEmail) {
    return { ok: false, error: `Admin email ${user.email} != ${expectedEmail}` }
  }
  const role = user.customClaims?.role
  if (role !== 'admin') {
    return { ok: false, error: `Admin custom claim role is "${role ?? 'missing'}", expected "admin".` }
  }
  return { ok: true }
}

/**
 * Decide Auth mutations for deterministic Admin credentials on an isolated emulator.
 */
export function planAdminCredentialRepair(user, signInOk) {
  if (!user) {
    return { action: 'create', resetPassword: true, setClaims: true }
  }
  const roleOk = user.customClaims?.role === 'admin'
  if (!signInOk) {
    return { action: 'repair', resetPassword: true, setClaims: true }
  }
  if (!roleOk) {
    return { action: 'repair', resetPassword: false, setClaims: true }
  }
  return { action: 'ok', resetPassword: false, setClaims: false }
}
