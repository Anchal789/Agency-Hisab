/**
 * @vitest-environment node
 *
 * Storage rules for Stage 5B receipts.
 * Connects to the isolated Storage emulator on 9198.
 * Does not use Stage 5A, Stage 5F.3, or the default Storage port 9199.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { deleteObject, getBytes, listAll, ref, uploadBytes, updateMetadata } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const STORAGE_PORT = 9198
const BANNED_PORTS = new Set([8081, 9099, 5001, 8382, 9298, 5003, 8491, 9391, 5101, 9199])
if (BANNED_PORTS.has(STORAGE_PORT)) throw new Error(`Refusing banned storage port ${STORAGE_PORT}`)

const PROJECT_ID = 'hisab-5b-storage-rules'
const rules = readFileSync(path.resolve(process.cwd(), 'storage.rules'), 'utf8')
const actorUid = 'user_12345678'
const otherUid = 'user_87654321'
const transactionId = 'tx_12345678'
const receiptPath = `expense-receipts/${actorUid}/${transactionId}/receipt`
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0x00])

describe('Stage 5B expense receipt storage rules', () => {
  let testEnv: RulesTestEnvironment

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      storage: { rules, host: '127.0.0.1', port: STORAGE_PORT },
    })
  }, 120_000)

  afterAll(async () => {
    await testEnv?.cleanup()
  })

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const storage = context.storage()
      const actors = await listAll(ref(storage, 'expense-receipts'))
      for (const actor of actors.prefixes) {
        const transactions = await listAll(actor)
        for (const transaction of transactions.prefixes) {
          const objects = await listAll(transaction)
          await Promise.all(objects.items.map((item) => deleteObject(item)))
        }
      }
    })
  })

  // A metadata change is an update and must fail.
  // Create also requires resource == null, so a second upload cannot replace the object.
  it('lets the owner create only the exact receipt and denies read, update, delete, and other paths', async () => {
    const owner = testEnv.authenticatedContext(actorUid).storage()
    const receipt = ref(owner, receiptPath)
    await assertSucceeds(uploadBytes(receipt, jpeg, { contentType: 'image/jpeg' }))
    await assertFails(getBytes(receipt))
    await assertFails(updateMetadata(receipt, { contentType: 'image/png' }))
    await assertFails(uploadBytes(receipt, jpeg, { contentType: 'image/jpeg' }))
    await assertFails(deleteObject(receipt))
    await assertFails(listAll(ref(owner, 'expense-receipts')))
    await assertFails(uploadBytes(ref(owner, `expense-receipts/${actorUid}/${transactionId}/other`), jpeg, { contentType: 'image/jpeg' }))
    await assertFails(uploadBytes(ref(owner, 'invoices/note.txt'), jpeg, { contentType: 'image/jpeg' }))
  })

  it('rejects an unauthenticated create and a create under another uid', async () => {
    const anon = testEnv.unauthenticatedContext().storage()
    await assertFails(uploadBytes(ref(anon, `expense-receipts/${actorUid}/tx_anon_00001/receipt`), jpeg, { contentType: 'image/jpeg' }))
    const other = testEnv.authenticatedContext(otherUid).storage()
    await assertFails(
      uploadBytes(ref(other, `expense-receipts/${actorUid}/tx_other_uid1/receipt`), jpeg, {
        contentType: 'image/png',
      }),
    )
  })

  it('rejects an oversized object and an unsupported content type', async () => {
    const owner = testEnv.authenticatedContext(actorUid).storage()
    const oversized = new Uint8Array(5_242_881)
    oversized.set(jpeg, 0)
    await assertFails(
      uploadBytes(ref(owner, `expense-receipts/${actorUid}/tx_oversize_1/receipt`), oversized, {
        contentType: 'image/jpeg',
      }),
    )
    await assertFails(
      uploadBytes(ref(owner, `expense-receipts/${actorUid}/tx_text_0001/receipt`), jpeg, {
        contentType: 'text/plain',
      }),
    )
  })
})
