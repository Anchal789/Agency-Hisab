/**
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createExpenseReceiptStoreFromBucket,
  detectReceiptFormat,
  exactGenerationString,
  pinnedGenerationRequest,
  verifyExpenseReceipt,
  type ExpenseReceiptBucket,
  type ExpenseReceiptStore,
} from '../../functions/src/finance/expense-receipt'

const actorUid = 'user_12345678'
const transactionId = 'tx_12345678'
const receiptPath = `expense-receipts/${actorUid}/${transactionId}/receipt`

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0x00])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
])
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])

function storeFor(input: {
  contentType: string
  header: Uint8Array
  sizeBytes?: number
  generation?: string
  missing?: boolean
  failRead?: boolean
}): ExpenseReceiptStore & { deleted: string[] } {
  const deleted: string[] = []
  return {
    deleted,
    async read(storagePath: string) {
      if (storagePath !== receiptPath) throw new Error('read outside the expected path')
      if (input.failRead) throw new Error('storage unavailable')
      if (input.missing) return null
      return {
        contentType: input.contentType,
        sizeBytes: input.sizeBytes ?? input.header.length,
        generation: input.generation ?? '1700000000000001',
        header: input.header,
      }
    },
    async delete(storagePath: string, generation: string) {
      deleted.push(`${storagePath}#${generation}`)
    },
  }
}

describe('expense receipt signatures', () => {
  it('recognizes JPEG, PNG, WebP, and PDF headers', () => {
    expect(detectReceiptFormat(JPEG)).toBe('image/jpeg')
    expect(detectReceiptFormat(PNG)).toBe('image/png')
    expect(detectReceiptFormat(WEBP)).toBe('image/webp')
    expect(detectReceiptFormat(PDF)).toBe('application/pdf')
    expect(detectReceiptFormat(Uint8Array.from([0x00, 0x01, 0x02]))).toBeNull()
  })
})

describe('expense receipt storage adapter', () => {
  function bucketFor(input: {
    generation: string
    contentType?: string
    sizeBytes?: number
    headerFor: (generation: string) => Uint8Array | 'fail'
    onDelete?: (generation: string) => void
  }): ExpenseReceiptBucket & { reads: string[]; deletes: string[] } {
    const reads: string[] = []
    const deletes: string[] = []
    return {
      reads,
      deletes,
      async stat() {
        return {
          contentType: input.contentType ?? 'image/jpeg',
          sizeBytes: input.sizeBytes ?? JPEG.byteLength,
          generation: input.generation,
        }
      },
      async readHeader(_storagePath, generation) {
        reads.push(generation)
        const header = input.headerFor(generation)
        if (header === 'fail') throw new Error(`generation ${generation} unavailable`)
        return header
      },
      async deleteGeneration(_storagePath, generation) {
        if (input.onDelete) input.onDelete(generation)
        deletes.push(generation)
      },
    }
  }

  it('reads generation 11 even when an unpinned read would return a PDF', async () => {
    const bucket = bucketFor({
      generation: '11',
      headerFor: (generation) => (generation === '11' ? JPEG : PDF),
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      expectedGeneration: '11',
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(bucket.reads).toEqual(['11'])
    expect(bucket.deletes).toEqual([])
    expect(result).toEqual({
      ok: true,
      receipt: {
        storagePath: receiptPath,
        generation: '11',
        contentType: 'image/jpeg',
        sizeBytes: JPEG.byteLength,
      },
    })
  })

  it('deletes only generation 11 when that metadata generation is oversized', async () => {
    const bucket = bucketFor({
      generation: '11',
      sizeBytes: 5_242_881,
      headerFor: () => {
        throw new Error('unpinned or unexpected byte read')
      },
      onDelete: (generation) => {
        if (generation !== '11') throw new Error(`unpinned delete ${generation}`)
      },
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(bucket.reads).toEqual([])
    expect(bucket.deletes).toEqual(['11'])
    expect(result).toEqual({ ok: false, code: 'oversized', deleted: true })
  })

  it('does not fall back to the live object when the pinned read fails', async () => {
    const bucket = bucketFor({
      generation: '11',
      headerFor: (generation) => {
        if (generation !== '11') return PDF
        return 'fail'
      },
      onDelete: () => {
        throw new Error('delete is not allowed after a read failure')
      },
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(bucket.reads).toEqual(['11'])
    expect(bucket.deletes).toEqual([])
    expect(result).toEqual({ ok: false, code: 'storage_read_failed', deleted: false })
  })

  it('does not delete generation 12 when generation 11 disappears before the byte read', async () => {
    let liveGeneration = '11'
    const bucket = bucketFor({
      generation: '11',
      headerFor: (generation) => {
        liveGeneration = '12'
        if (generation === '12' || generation !== '11') return PDF
        return 'fail'
      },
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(liveGeneration).toBe('12')
    expect(bucket.reads).toEqual(['11'])
    expect(bucket.deletes).toEqual([])
    expect(result).toEqual({ ok: false, code: 'storage_read_failed', deleted: false })
  })

  it('keeps a generation above the safe integer range as the exact decimal string', async () => {
    const generation = '9007199254740993'
    expect(String(Number(generation))).not.toBe(generation)
    expect(exactGenerationString(generation)).toBe(generation)
    const read = pinnedGenerationRequest('read', generation)
    const remove = pinnedGenerationRequest('delete', generation)
    expect(read.qs.generation).toBe(generation)
    expect(remove.qs.generation).toBe(generation)
    expect(read.headers?.Range).toBe('bytes=0-11')
    const bucket = bucketFor({
      generation,
      headerFor: (requested) => (requested === generation ? JPEG : PDF),
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(bucket.reads).toEqual([generation])
    expect(result).toEqual({
      ok: true,
      receipt: {
        storagePath: receiptPath,
        generation,
        contentType: 'image/jpeg',
        sizeBytes: JPEG.byteLength,
      },
    })
  })

  it('keeps the signature failure when deleting that generation throws', async () => {
    const bucket = bucketFor({
      generation: '11',
      headerFor: () => Uint8Array.from([0x00, 0x11, 0x22, 0x33]),
      onDelete: () => {
        throw new Error('storage delete failed')
      },
    })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: createExpenseReceiptStoreFromBucket(bucket),
    })
    expect(bucket.deletes).toEqual([])
    expect(result).toEqual({ ok: false, code: 'invalid_signature', deleted: false })
  })

  it('does not download an object whose metadata size is above 5 MiB', async () => {
    const bucket = bucketFor({
      generation: '1700000000000001',
      sizeBytes: 5_242_881,
      headerFor: () => JPEG,
    })
    const store = createExpenseReceiptStoreFromBucket(bucket)
    const object = await store.read(receiptPath)
    expect(bucket.reads).toEqual([])
    expect(object?.sizeBytes).toBe(5_242_881)
    expect(object?.header.byteLength).toBe(0)
    expect(object?.generation).toBe('1700000000000001')
  })
})

describe('verifyExpenseReceipt', () => {
  it('accepts a valid JPEG, PNG, WebP, and PDF and returns the generation string', async () => {
    for (const [contentType, header] of [
      ['image/jpeg', JPEG],
      ['image/png', PNG],
      ['image/webp', WEBP],
      ['application/pdf', PDF],
    ] as const) {
      const store = storeFor({ contentType, header, generation: '1700000000000099' })
      const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
      expect(result).toEqual({
        ok: true,
        receipt: {
          storagePath: receiptPath,
          generation: '1700000000000099',
          contentType,
          sizeBytes: header.length,
        },
      })
      expect(store.deleted).toEqual([])
    }
  })

  it('rejects an invalid body with an allowed content type and deletes that object', async () => {
    const store = storeFor({ contentType: 'image/jpeg', header: Uint8Array.from([0x00, 0x11, 0x22, 0x33]) })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'invalid_signature', deleted: true })
    expect(store.deleted).toEqual([`${receiptPath}#1700000000000001`])
  })

  it('rejects a valid signature with the wrong content type', async () => {
    const store = storeFor({ contentType: 'image/png', header: JPEG })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'metadata_signature_mismatch', deleted: true })
  })

  it('rejects an unsupported MIME type even when the bytes are a JPEG', async () => {
    const store = storeFor({ contentType: 'text/plain', header: JPEG })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'unsupported_mime', deleted: true })
  })

  it('rejects an object over 5 MiB without treating the content type as proof', async () => {
    const store = storeFor({ contentType: 'image/jpeg', header: JPEG, sizeBytes: 5_242_881 })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'oversized', deleted: true })
  })

  it('rejects another uid, transaction id, prefix, or extra segment without reading or deleting', async () => {
    const cases = [
      `expense-receipts/other_user_01/${transactionId}/receipt`,
      `expense-receipts/${actorUid}/other_tx_0001/receipt`,
      `receipts/${actorUid}/${transactionId}/receipt`,
      `${receiptPath}/extra`,
    ]
    for (const wrongPath of cases) {
      const store = storeFor({ contentType: 'image/jpeg', header: JPEG })
      const result = await verifyExpenseReceipt({
        actorUid,
        transactionId,
        receiptPath: wrongPath,
        store,
      })
      expect(result).toEqual({ ok: false, code: 'invalid_receipt_path', deleted: false })
      expect(store.deleted).toEqual([])
    }
  })

  it('reports a missing object without deleting', async () => {
    const store = storeFor({ contentType: 'image/jpeg', header: JPEG, missing: true })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'missing_object', deleted: false })
    expect(store.deleted).toEqual([])
  })

  it('does not delete when the Storage read fails', async () => {
    const store = storeFor({ contentType: 'image/jpeg', header: JPEG, failRead: true })
    const result = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store })
    expect(result).toEqual({ ok: false, code: 'storage_read_failed', deleted: false })
    expect(store.deleted).toEqual([])
  })

  it('does not substitute a different generation', async () => {
    const store = storeFor({ contentType: 'image/jpeg', header: JPEG, generation: '22' })
    const result = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      expectedGeneration: '21',
      store,
    })
    expect(result).toEqual({ ok: false, code: 'generation_mismatch', deleted: false })
    expect(store.deleted).toEqual([])
  })

  it('does not delete when generation or size metadata is not a usable integer', async () => {
    const badGeneration = storeFor({ contentType: 'image/jpeg', header: JPEG, generation: '22abc' })
    const generationResult = await verifyExpenseReceipt({
      actorUid,
      transactionId,
      receiptPath,
      store: badGeneration,
    })
    expect(generationResult).toEqual({ ok: false, code: 'storage_read_failed', deleted: false })
    expect(badGeneration.deleted).toEqual([])

    const badSize = storeFor({ contentType: 'image/jpeg', header: JPEG, sizeBytes: Number.NaN })
    const sizeResult = await verifyExpenseReceipt({ actorUid, transactionId, receiptPath, store: badSize })
    expect(sizeResult).toEqual({ ok: false, code: 'storage_read_failed', deleted: false })
    expect(badSize.deleted).toEqual([])
  })

  it('does not call Storage from a Firestore transaction or write financial records', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'functions/src/finance/expense-receipt.ts'), 'utf8')
    expect(source.includes('runTransaction(')).toBe(false)
    expect(source).not.toMatch(/firebase-admin\/firestore/)
    expect(source).not.toMatch(/financialLedger|financialBalances|collection\(/)
    expect(source).toMatch(/before any Firestore transaction/)
  })
})
