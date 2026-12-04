import { getStorage } from 'firebase-admin/storage'
import {
  EXPENSE_RECEIPT_CONTENT_TYPES,
  EXPENSE_RECEIPT_MAX_BYTES,
  type ExpenseReceiptContentType,
} from '../../../shared/schemas/finance-expenses'
import { validateExpenseReceiptPath } from '../../../shared/rules/expenses'

/**
 * Receipt verification runs before any Firestore transaction.
 * This file does not import Firestore and does not call runTransaction.
 *
 * A definite mismatch (size, MIME, or signature) may be deleted only for the
 * generation that was inspected, and only when that object is already on the
 * caller's exact path and no transaction has started.
 * The byte read and the delete both use that generation string. They do not
 * fall back to the live object. Wrong-path objects, missing objects, generation
 * mismatches, and Storage read failures are never deleted.
 *
 * After a Firestore transaction starts, callers must not delete the receipt.
 * A failed commit, a conflict, a retry, a missing expense read, or an unknown
 * commit result is not permission to delete. There is no sweeper, lease, or
 * delayed cleanup here. A verified object that is never committed stays an
 * inaccessible orphan.
 */

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])
const RIFF = Uint8Array.from([0x52, 0x49, 0x46, 0x46])
const WEBP = Uint8Array.from([0x57, 0x45, 0x42, 0x50])

export const EXPENSE_RECEIPT_FAILURE_CODES = [
  'invalid_receipt_path',
  'missing_object',
  'oversized',
  'unsupported_mime',
  'invalid_signature',
  'metadata_signature_mismatch',
  'generation_mismatch',
  'storage_read_failed',
] as const

export type ExpenseReceiptFailureCode = (typeof EXPENSE_RECEIPT_FAILURE_CODES)[number]

export type VerifiedExpenseReceipt = {
  storagePath: string
  generation: string
  contentType: ExpenseReceiptContentType
  sizeBytes: number
}

export type VerifyExpenseReceiptResult =
  | { ok: true; receipt: VerifiedExpenseReceipt }
  | { ok: false; code: ExpenseReceiptFailureCode; deleted: boolean }

export type ExpenseReceiptObject = {
  contentType: string
  sizeBytes: number
  generation: string
  header: Uint8Array
}

/** Storage port. Implementations must not touch Firestore. */
export type ExpenseReceiptStore = {
  read(storagePath: string): Promise<ExpenseReceiptObject | null>
  /** Delete that generation only. Must not delete a newer live object. */
  delete(storagePath: string, generation: string): Promise<void>
}

/**
 * Decimal generation string. This is not passed through Number().
 * `@google-cloud/storage` 8.4.0 `File` constructor does `Number(generation)`,
 * which rounds integers above Number.MAX_SAFE_INTEGER.
 */
export function exactGenerationString(value: string | number | null | undefined): string | null {
  if (typeof value === 'string') {
    const generation = value.trim()
    if (!/^[0-9]+$/.test(generation)) return null
    return generation
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null
    return String(value)
  }
  return null
}

/** Query used for a pinned media read or delete. The generation value stays a string. */
export function pinnedGenerationRequest(kind: 'read' | 'delete', generation: string): {
  method: 'GET' | 'DELETE'
  uri: ''
  qs: { alt?: 'media'; generation: string }
  headers?: { Range: string }
} {
  const pinned = exactGenerationString(generation)
  if (pinned == null || pinned !== generation) {
    throw new ExpenseReceiptReadError()
  }
  if (kind === 'delete') {
    return { method: 'DELETE', uri: '', qs: { generation: pinned } }
  }
  return {
    method: 'GET',
    uri: '',
    qs: { alt: 'media', generation: pinned },
    headers: { Range: 'bytes=0-11' },
  }
}

export class ExpenseReceiptReadError extends Error {
  constructor() {
    super('expense_receipt_read_failed')
    this.name = 'ExpenseReceiptReadError'
  }
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false
  }
  return true
}

/** Format from the leading bytes. A file extension is not consulted. */
export function detectReceiptFormat(bytes: Uint8Array): ExpenseReceiptContentType | null {
  if (startsWith(bytes, PNG)) return 'image/png'
  if (startsWith(bytes, JPEG)) return 'image/jpeg'
  if (
    bytes.length >= 12 &&
    startsWith(bytes, RIFF) &&
    bytes[8] === WEBP[0] &&
    bytes[9] === WEBP[1] &&
    bytes[10] === WEBP[2] &&
    bytes[11] === WEBP[3]
  ) {
    return 'image/webp'
  }
  if (startsWith(bytes, PDF)) return 'application/pdf'
  return null
}

function isAllowedContentType(value: string): value is ExpenseReceiptContentType {
  return (EXPENSE_RECEIPT_CONTENT_TYPES as readonly string[]).includes(value)
}

function failure(code: ExpenseReceiptFailureCode, deleted: boolean): VerifyExpenseReceiptResult {
  return { ok: false, code, deleted }
}

/**
 * Verify one uploaded object. Call this before runTransaction.
 * Pass expectedGeneration only to require that exact object version.
 * A different generation is a mismatch and is not substituted.
 */
export async function verifyExpenseReceipt(input: {
  actorUid: string
  transactionId: string
  receiptPath: string
  expectedGeneration?: string | null
  store: ExpenseReceiptStore
}): Promise<VerifyExpenseReceiptResult> {
  const path = validateExpenseReceiptPath({
    receiptPath: input.receiptPath,
    actorUid: input.actorUid,
    transactionId: input.transactionId,
  })
  if (!path.ok || path.receiptPath == null) return failure('invalid_receipt_path', false)

  let object: ExpenseReceiptObject | null
  try {
    object = await input.store.read(path.receiptPath)
  } catch {
    return failure('storage_read_failed', false)
  }
  if (!object) return failure('missing_object', false)

  const generation = object.generation.trim()
  if (!/^[0-9]+$/.test(generation)) return failure('storage_read_failed', false)
  if (input.expectedGeneration != null && input.expectedGeneration !== generation) {
    return failure('generation_mismatch', false)
  }

  const sizeBytes = object.sizeBytes
  if (!Number.isSafeInteger(sizeBytes)) return failure('storage_read_failed', false)
  if (sizeBytes < 1) {
    const deleted = await deleteOwnObject(input.store, path.receiptPath, generation)
    return failure('invalid_signature', deleted)
  }
  if (sizeBytes > EXPENSE_RECEIPT_MAX_BYTES) {
    const deleted = await deleteOwnObject(input.store, path.receiptPath, generation)
    return failure('oversized', deleted)
  }

  if (!isAllowedContentType(object.contentType)) {
    const deleted = await deleteOwnObject(input.store, path.receiptPath, generation)
    return failure('unsupported_mime', deleted)
  }

  const detected = detectReceiptFormat(object.header)
  if (!detected) {
    const deleted = await deleteOwnObject(input.store, path.receiptPath, generation)
    return failure('invalid_signature', deleted)
  }
  if (detected !== object.contentType) {
    const deleted = await deleteOwnObject(input.store, path.receiptPath, generation)
    return failure('metadata_signature_mismatch', deleted)
  }

  return {
    ok: true,
    receipt: {
      storagePath: path.receiptPath,
      generation,
      contentType: detected,
      sizeBytes,
    },
  }
}

async function deleteOwnObject(
  store: ExpenseReceiptStore,
  storagePath: string,
  generation: string,
): Promise<boolean> {
  try {
    await store.delete(storagePath, generation)
    return true
  } catch {
    return false
  }
}

/**
 * Storage port. `stat` may see the live object. Byte reads and deletes cannot:
 * they receive the generation string and must not fall back to the live object.
 */
export type ExpenseReceiptBucket = {
  stat(storagePath: string): Promise<{
    contentType: string
    sizeBytes: number
    generation: string
  } | null>
  readHeader(storagePath: string, generation: string): Promise<Uint8Array>
  deleteGeneration(storagePath: string, generation: string): Promise<void>
}

export function createExpenseReceiptStoreFromBucket(bucket: ExpenseReceiptBucket): ExpenseReceiptStore {
  return {
    async read(storagePath: string) {
      let stat: Awaited<ReturnType<ExpenseReceiptBucket['stat']>>
      try {
        stat = await bucket.stat(storagePath)
      } catch {
        throw new ExpenseReceiptReadError()
      }
      if (!stat) return null
      const generation = exactGenerationString(stat.generation)
      if (generation == null || generation !== stat.generation) throw new ExpenseReceiptReadError()
      const contentType = stat.contentType
      const sizeBytes = stat.sizeBytes
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes > EXPENSE_RECEIPT_MAX_BYTES) {
        return { contentType, sizeBytes, generation, header: new Uint8Array() }
      }
      try {
        const header = await bucket.readHeader(storagePath, generation)
        return { contentType, sizeBytes, generation, header }
      } catch {
        throw new ExpenseReceiptReadError()
      }
    },
    async delete(storagePath: string, generation: string) {
      const pinned = exactGenerationString(generation)
      if (pinned == null || pinned !== generation) throw new ExpenseReceiptReadError()
      await bucket.deleteGeneration(storagePath, pinned)
    },
  }
}

/** Read-only receipt URL lifetime. The URL is not stored. */
export const EXPENSE_RECEIPT_URL_TTL_MS = 15 * 60 * 1000

/**
 * V4 GET sign request. `generation` stays the exact decimal string.
 * Do not pass it as `FileOptions.generation`: that constructor uses Number().
 */
export function expenseReceiptReadSignRequest(input: { generation: string; nowMs: number }): {
  action: 'read'
  version: 'v4'
  expires: number
  queryParams: { generation: string }
} {
  const generation = exactGenerationString(input.generation)
  if (generation == null || generation !== input.generation) {
    throw new Error('receipt_generation_invalid')
  }
  return {
    action: 'read',
    version: 'v4',
    expires: input.nowMs + EXPENSE_RECEIPT_URL_TTL_MS,
    queryParams: { generation },
  }
}

/**
 * Signs the stored generation only. The file handle is not generation-scoped,
 * because scoping it would round an unsafe integer. The generation is a query
 * parameter string, and a URL that does not contain that exact string is rejected.
 */
export async function signExpenseReceiptReadUrl(input: {
  storagePath: string
  generation: string
  nowMs?: number
  bucketName?: string
}): Promise<{ url: string; expiresAtMs: number }> {
  const nowMs = input.nowMs ?? Date.now()
  const request = expenseReceiptReadSignRequest({ generation: input.generation, nowMs })
  const bucket = input.bucketName ? getStorage().bucket(input.bucketName) : getStorage().bucket()
  const file = bucket.file(input.storagePath)
  const [url] = await file.getSignedUrl(request)
  if (!url.includes(`generation=${request.queryParams.generation}`)) {
    throw new Error('receipt_generation_invalid')
  }
  return { url, expiresAtMs: request.expires }
}

export function createAdminExpenseReceiptStore(bucketName?: string): ExpenseReceiptStore {
  const selected = () => (bucketName ? getStorage().bucket(bucketName) : getStorage().bucket())
  return createExpenseReceiptStoreFromBucket({
    async stat(storagePath: string) {
      const file = selected().file(storagePath)
      let exists = false
      try {
        ;[exists] = await file.exists()
      } catch {
        throw new ExpenseReceiptReadError()
      }
      if (!exists) return null
      const [metadata] = await file.getMetadata()
      const generation = exactGenerationString(metadata.generation)
      if (generation == null) throw new ExpenseReceiptReadError()
      return {
        contentType: typeof metadata.contentType === 'string' ? metadata.contentType : '',
        sizeBytes: Number(metadata.size ?? NaN),
        generation,
      }
    },
    async readHeader(storagePath: string, generation: string) {
      const file = selected().file(storagePath)
      const stream = file.requestStream(pinnedGenerationRequest('read', generation))
      const chunks: Buffer[] = []
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
      }
      return new Uint8Array(Buffer.concat(chunks))
    },
    async deleteGeneration(storagePath: string, generation: string) {
      const file = selected().file(storagePath)
      await file.request(pinnedGenerationRequest('delete', generation))
    },
  })
}
