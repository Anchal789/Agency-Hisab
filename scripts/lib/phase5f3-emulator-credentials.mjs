/**
 * Load Stage 5F.3 isolated-emulator Auth passwords from local-only sources.
 * Never hardcodes password values. Fails closed if credentials are missing.
 *
 * Resolution order (first non-empty wins per field):
 * 1. Process env: HISAB_5F3_ADMIN_PASSWORD / HISAB_5F3_ADMIN2_PASSWORD / HISAB_5F3_STAFF_PASSWORD
 * 2. config/phase5f3-emulator.credentials.local.json (gitignored)
 */
import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'

const LOCAL_CREDENTIALS_PATH = resolve('config/phase5f3-emulator.credentials.local.json')
const EXAMPLE_CREDENTIALS_PATH = 'config/phase5f3-emulator.credentials.example.json'

function readLocalFile() {
  if (!existsSync(LOCAL_CREDENTIALS_PATH)) return null
  try {
    return JSON.parse(readFileSync(LOCAL_CREDENTIALS_PATH, 'utf8'))
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${LOCAL_CREDENTIALS_PATH}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function pickPassword(envKey, fileValue, label) {
  const fromEnv = typeof process.env[envKey] === 'string' ? process.env[envKey].trim() : ''
  if (fromEnv) return fromEnv
  if (typeof fileValue === 'string' && fileValue.trim() && !fileValue.startsWith('REPLACE_WITH_')) {
    return fileValue.trim()
  }
  throw new Error(
    `Missing ${label}. Set ${envKey} or copy ${EXAMPLE_CREDENTIALS_PATH} to config/phase5f3-emulator.credentials.local.json and fill emulator-only passwords.`,
  )
}

/**
 * @returns {{ adminPassword: string, admin2Password: string, staffPassword: string, source: string }}
 */
export function loadPhase5f3EmulatorCredentials() {
  const file = readLocalFile()
  const sourceParts = []
  if (process.env.HISAB_5F3_ADMIN_PASSWORD || process.env.HISAB_5F3_ADMIN2_PASSWORD || process.env.HISAB_5F3_STAFF_PASSWORD) {
    sourceParts.push('env')
  }
  if (file) sourceParts.push('local-json')

  return {
    adminPassword: pickPassword('HISAB_5F3_ADMIN_PASSWORD', file?.adminPassword, 'admin emulator password'),
    admin2Password: pickPassword('HISAB_5F3_ADMIN2_PASSWORD', file?.admin2Password, 'admin2 emulator password'),
    staffPassword: pickPassword('HISAB_5F3_STAFF_PASSWORD', file?.staffPassword, 'staff emulator password'),
    source: sourceParts.join('+') || 'unknown',
  }
}
