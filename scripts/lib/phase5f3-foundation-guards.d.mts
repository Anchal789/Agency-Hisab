export const PROJECT_ID: string
export const ISOLATED_FIRESTORE_HOST: string
export const ISOLATED_AUTH_HOST: string
export const ISOLATED_FUNCTIONS_HOST: string
export const ISOLATED_HUB_HOST: string
export const ADMIN_EMAIL: string
export const PUB_SESSION: string
export const PUB_GEN: string

export type FoundationAccount = { id: string; name?: string }

export type FoundationExpected = {
  session: string
  generation: string
  totalConfiguredBalancePaise: number
  receivingAccounts: FoundationAccount[]
  balancesById: Record<string, number>
}

export function assertLocalEmulatorHost(value: string, label: string): { ok: boolean }
export function assertIsolatedHosts(input: {
  firestoreHost: string
  authHost: string
  functionsHost: string
  hubHost: string
  projectId: string
  allowDefaultEmulator: boolean
}): { ok: boolean; error?: string }
export function buildExpectedFoundation(
  evidence5f2: unknown,
  evidence5f0: unknown,
): { ok: boolean; expected: FoundationExpected }
export function evaluateFoundationSkip(
  snapshot: {
    publication: { publishedSessionId: string; publishedGenerationId: string }
    gate: { state: string; activeSessionId: string }
    openingSession: { state: string; generationId: string }
    receivingAccounts: FoundationAccount[]
    balancesById: Record<
      string,
      {
        balancePaise: number
        publishedSessionId: string
        publishedGenerationId: string
        needsReconciliation: boolean
      }
    >
  },
  expected: FoundationExpected,
): { ok: boolean; canSkip: boolean; problems: string[] }
export function evaluateHubEmulatorIdentity(
  hubJson: unknown,
  expected: { firestoreHost: string; authHost: string; functionsHost: string },
): { ok: boolean; error?: string }
export function evaluateAuthEmulatorIdentity(status: number, bodyText: string, projectId: string): { ok: boolean }
export function evaluateFunctionsEmulatorIdentity(status: number, bodyText: string, projectId: string): { ok: boolean }
export function evaluateAdminUserState(
  user: { email?: string; customClaims?: { role?: string } } | null,
  expectedEmail: string,
): { ok: boolean; error?: string }
export function planAdminCredentialRepair(
  user: { email?: string; customClaims?: { role?: string } } | null,
  signInOk: boolean,
): { action: string; resetPassword: boolean; setClaims: boolean }
