import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import {
  ADMIN_EMAIL,
  ISOLATED_AUTH_HOST,
  ISOLATED_FIRESTORE_HOST,
  ISOLATED_FUNCTIONS_HOST,
  ISOLATED_HUB_HOST,
  PROJECT_ID,
  PUB_GEN,
  PUB_SESSION,
  assertIsolatedHosts,
  assertLocalEmulatorHost,
  buildExpectedFoundation,
  evaluateAdminUserState,
  evaluateAuthEmulatorIdentity,
  evaluateFoundationSkip,
  evaluateFunctionsEmulatorIdentity,
  evaluateHubEmulatorIdentity,
  planAdminCredentialRepair,
} from '../../scripts/lib/phase5f3-foundation-guards.mjs'

const evidence5f2 = JSON.parse(
  readFileSync(resolve('docs/evidence/phase5f2_final_balances.json'), 'utf8'),
)
const evidence5f0 = JSON.parse(
  readFileSync(resolve('docs/evidence/phase5_0_published_opening_emulator.json'), 'utf8'),
)

function goodExpected() {
  const built = buildExpectedFoundation(evidence5f2, evidence5f0)
  expect(built.ok).toBe(true)
  return built.expected
}

function goodSnapshot(expected: ReturnType<typeof goodExpected>) {
  return {
    publication: {
      publishedSessionId: expected.session,
      publishedGenerationId: expected.generation,
    },
    gate: {
      state: 'published',
      activeSessionId: expected.session,
    },
    openingSession: {
      state: 'published',
      generationId: expected.generation,
    },
    receivingAccounts: expected.receivingAccounts.map((a) => ({ ...a })),
    balancesById: Object.fromEntries(
      Object.entries(expected.balancesById).map(([id, balancePaise]) => [
        id,
        {
          balancePaise,
          publishedSessionId: expected.session,
          publishedGenerationId: expected.generation,
          needsReconciliation: false,
        },
      ]),
    ),
  }
}

describe('phase5f3 foundation guards', () => {
  it('builds expected foundation from authoritative evidence (640000 paise total)', () => {
    const built = buildExpectedFoundation(evidence5f2, evidence5f0)
    expect(built.ok).toBe(true)
    expect(built.expected.session).toBe(PUB_SESSION)
    expect(built.expected.generation).toBe(PUB_GEN)
    expect(built.expected.totalConfiguredBalancePaise).toBe(640000)
    expect(built.expected.totalConfiguredBalancePaise).toBe(evidence5f2.totalConfiguredBalancePaise)
  })

  it('allows skip only when a correctly prepared fixture matches every required field', () => {
    const expected = goodExpected()
    const result = evaluateFoundationSkip(goodSnapshot(expected), expected)
    expect(result.ok).toBe(true)
    expect(result.canSkip).toBe(true)
    expect(result.problems).toEqual([])
  })

  it('refuses skip on incorrect publication generation', () => {
    const expected = goodExpected()
    const snapshot = goodSnapshot(expected)
    snapshot.publication.publishedGenerationId = 'gen_wrong'
    const result = evaluateFoundationSkip(snapshot, expected)
    expect(result.canSkip).toBe(false)
    expect(result.problems.some((p) => p.includes('publication generation'))).toBe(true)
  })

  it('refuses skip on incorrect opening gate', () => {
    const expected = goodExpected()
    const snapshot = goodSnapshot(expected)
    snapshot.gate.state = 'draft'
    snapshot.gate.activeSessionId = 'other-session'
    const result = evaluateFoundationSkip(snapshot, expected)
    expect(result.canSkip).toBe(false)
    expect(result.problems.some((p) => p.includes('gate state'))).toBe(true)
    expect(result.problems.some((p) => p.includes('gate activeSessionId'))).toBe(true)
  })

  it('refuses skip on incorrect destination balance', () => {
    const expected = goodExpected()
    const snapshot = goodSnapshot(expected)
    const firstId = expected.receivingAccounts[0].id
    snapshot.balancesById[firstId].balancePaise = expected.balancesById[firstId] + 1
    const result = evaluateFoundationSkip(snapshot, expected)
    expect(result.canSkip).toBe(false)
    expect(result.problems.some((p) => p.includes(`balance ${firstId}`))).toBe(true)
  })

  it('refuses skip when a receiving account is missing', () => {
    const expected = goodExpected()
    const snapshot = goodSnapshot(expected)
    const removed = expected.receivingAccounts[0].id
    snapshot.receivingAccounts = snapshot.receivingAccounts.filter((a) => a.id !== removed)
    const result = evaluateFoundationSkip(snapshot, expected)
    expect(result.canSkip).toBe(false)
    expect(result.problems.some((p) => p.includes(`receiving account missing: ${removed}`))).toBe(
      true,
    )
  })

  it('rejects unexpected emulator host and default ports', () => {
    expect(assertLocalEmulatorHost('10.0.0.5:8382', 'Firestore host').ok).toBe(false)
    expect(assertLocalEmulatorHost('127.0.0.1:8081', 'Firestore host').ok).toBe(false)
    expect(assertLocalEmulatorHost('127.0.0.1:9099', 'Auth host').ok).toBe(false)
    expect(assertLocalEmulatorHost(ISOLATED_FIRESTORE_HOST, 'Firestore host').ok).toBe(true)
  })

  it('rejects wrong project ID and default-emulator bypass for isolated hosts', () => {
    const wrongProject = assertIsolatedHosts({
      firestoreHost: ISOLATED_FIRESTORE_HOST,
      authHost: ISOLATED_AUTH_HOST,
      functionsHost: ISOLATED_FUNCTIONS_HOST,
      hubHost: ISOLATED_HUB_HOST,
      projectId: 'other-project',
      allowDefaultEmulator: false,
    })
    expect(wrongProject.ok).toBe(false)
    expect(wrongProject.error).toMatch(/Project ID/)

    const bypass = assertIsolatedHosts({
      firestoreHost: ISOLATED_FIRESTORE_HOST,
      authHost: ISOLATED_AUTH_HOST,
      functionsHost: ISOLATED_FUNCTIONS_HOST,
      hubHost: ISOLATED_HUB_HOST,
      projectId: PROJECT_ID,
      allowDefaultEmulator: true,
    })
    expect(bypass.ok).toBe(false)
    expect(bypass.error).toMatch(/allow-default-emulator|allowDefaultEmulator/)
  })

  it('rejects hub identity when hosts do not match isolated accept ports', () => {
    const result = evaluateHubEmulatorIdentity(
      {
        firestore: { host: '127.0.0.1', port: 8081 },
        auth: { host: '127.0.0.1', port: 9099 },
        functions: { host: '127.0.0.1', port: 5001 },
      },
      {
        firestoreHost: ISOLATED_FIRESTORE_HOST,
        authHost: ISOLATED_AUTH_HOST,
        functionsHost: ISOLATED_FUNCTIONS_HOST,
      },
    )
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Hub Firestore/)
  })

  it('accepts matching hub identity for isolated accept config', () => {
    const result = evaluateHubEmulatorIdentity(
      {
        firestore: { host: '127.0.0.1', port: 8382 },
        auth: { host: '127.0.0.1', port: 9298 },
        functions: { host: '127.0.0.1', port: 5003 },
      },
      {
        firestoreHost: ISOLATED_FIRESTORE_HOST,
        authHost: ISOLATED_AUTH_HOST,
        functionsHost: ISOLATED_FUNCTIONS_HOST,
      },
    )
    expect(result.ok).toBe(true)
  })

  it('rejects Auth identity that looks like production', () => {
    const result = evaluateAuthEmulatorIdentity(
      200,
      '<html>accounts.google.com Firebase console</html>',
      PROJECT_ID,
    )
    expect(result.ok).toBe(false)
  })

  it('accepts Functions emulator Express-style 404 as identity evidence', () => {
    const result = evaluateFunctionsEmulatorIdentity(404, 'Cannot GET /', PROJECT_ID)
    expect(result.ok).toBe(true)
  })

  it('plans password reset when existing Admin password sign-in fails', () => {
    const plan = planAdminCredentialRepair(
      { email: ADMIN_EMAIL, customClaims: { role: 'admin' } },
      false,
    )
    expect(plan.action).toBe('repair')
    expect(plan.resetPassword).toBe(true)
    expect(plan.setClaims).toBe(true)
  })

  it('plans claim repair when existing Admin has incorrect role', () => {
    const bad = evaluateAdminUserState(
      { email: ADMIN_EMAIL, customClaims: { role: 'staff' } },
      ADMIN_EMAIL,
    )
    expect(bad.ok).toBe(false)
    expect(bad.error).toMatch(/role/)

    const plan = planAdminCredentialRepair(
      { email: ADMIN_EMAIL, customClaims: { role: 'staff' } },
      true,
    )
    expect(plan.action).toBe('repair')
    expect(plan.resetPassword).toBe(false)
    expect(plan.setClaims).toBe(true)
  })

  it('plans create when Admin is absent', () => {
    const plan = planAdminCredentialRepair(null, false)
    expect(plan.action).toBe('create')
    expect(plan.resetPassword).toBe(true)
    expect(plan.setClaims).toBe(true)
  })

  it('acceptance scripts reject --allow-default-emulator in source (no bypass inheritance)', () => {
    const restoreSrc = readFileSync(resolve('scripts/restore-emulator-5f3-foundation.mjs'), 'utf8')
    const bootstrapSrc = readFileSync(
      resolve('scripts/bootstrap-emulator-5f3-isolated.mjs'),
      'utf8',
    )
    expect(restoreSrc).toMatch(/--allow-default-emulator/)
    expect(restoreSrc).toMatch(/removed from Stage 5F\.3 acceptance restore/)
    expect(bootstrapSrc).toMatch(/rejects --allow-default-emulator/)
    expect(bootstrapSrc).toMatch(/Never forward --allow-default-emulator/)
    expect(bootstrapSrc).not.toMatch(/args\.push\('--allow-default-emulator'\)/)
  })
})
