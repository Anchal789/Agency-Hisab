import {
  FieldValue,
  Timestamp,
  getFirestore,
  type DocumentData,
} from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import { AGENCY_TIME_ZONE } from '../../../shared/calculations/business-date'
import { parseAgencySettings, type ReceivingAccount } from '../../../shared/models/agency-config'
import {
  fundTransferInLedgerId,
  fundTransferOutLedgerId,
  fundTransferReversalAuditId,
  fundTransferReversalCreditLedgerId,
  fundTransferReversalDebitLedgerId,
  fundTransferReversalTransactionId,
} from '../../../shared/models/finance'
import { isSameDayFundTransferReversalEligible } from '../../../shared/rules/hisab-date'
import { reverseFundTransferSchema } from '../../../shared/schemas/finance-hisab'
import { requireAdmin } from '../auth/guards'
import {
  commitBalanceDeltasInTx,
  commitLedgerLinesInTx,
  prepareBalanceDocsInTx,
  prepareLedgerLinesInTx,
} from './ledger-write'
import { GATE_DOC, PUBLICATION_DOC, sha256Hex } from './opening-context'

/** Single-tenant agency document path used as idempotency agency scope. */
const AGENCY_SCOPE_KEY = 'settings/agency'
const IDEMPOTENCY_PURPOSE = 'fund_transfer_reversal'
const ORDINARY_TRANSFER_APPROVAL = 'not_required'

function firstZodMessage(error: { issues: Array<{ message?: string }> }): string {
  return error.issues[0]?.message || 'Invalid request.'
}

function integrityError(message: string): never {
  throw new functions.https.HttpsError('failed-precondition', message)
}

/** Emulator-only test seam. Ignored unless FUNCTIONS_EMULATOR=true. */
function emulatorTestNow(data: unknown): Date {
  if (process.env.FUNCTIONS_EMULATOR !== 'true') return new Date()
  const raw =
    data && typeof data === 'object' ? (data as { testNowIso?: unknown }).testNowIso : undefined
  if (typeof raw !== 'string' || !raw) return new Date()
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed
}

function emulatorAbortBeforeWrite(data: unknown): boolean {
  return (
    process.env.FUNCTIONS_EMULATOR === 'true' &&
    Boolean(data && typeof data === 'object' && (data as { testAbortBeforeWrite?: unknown }).testAbortBeforeWrite === true)
  )
}

function toDate(value: unknown): Date | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (value instanceof Timestamp) return value.toDate()
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      const date = (value as { toDate: () => Date }).toDate()
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null
    } catch {
      return null
    }
  }
  return null
}

function resolveAccountById(
  accounts: ReceivingAccount[],
  accountId: string,
): ReceivingAccount | null {
  return accounts.find((row) => row.id === accountId) ?? null
}

function reverseRequestHash(input: {
  actorUid: string
  agencyKey: string
  originalTransactionId: string
  reason: string
  confirmPhrase: string
}): string {
  return sha256Hex(
    JSON.stringify({
      actorUid: input.actorUid,
      agencyKey: input.agencyKey,
      originalTransactionId: input.originalTransactionId,
      reason: input.reason,
      confirmPhrase: input.confirmPhrase,
    }),
  )
}

function readOriginalAccounts(original: DocumentData): {
  amountPaise: number
  sourceAccountId: string
  destinationAccountId: string
  businessDate: string
} {
  const amountPaise = Number(original.amountsPaise?.amountPaise ?? 0)
  const sourceAccountId =
    typeof original.financePayload?.sourceAccountId === 'string'
      ? original.financePayload.sourceAccountId
      : ''
  const destinationAccountId =
    typeof original.financePayload?.destinationAccountId === 'string'
      ? original.financePayload.destinationAccountId
      : ''
  const businessDate = typeof original.businessDate === 'string' ? original.businessDate : ''
  return { amountPaise, sourceAccountId, destinationAccountId, businessDate }
}

function assertCompleteReversalState(input: {
  original: DocumentData
  originalTransactionId: string
  reversal: DocumentData | undefined
  reversalExists: boolean
  reversalId: string
  debit: DocumentData | undefined
  debitExists: boolean
  credit: DocumentData | undefined
  creditExists: boolean
  debitEntryId: string
  creditEntryId: string
  audit: DocumentData | undefined
  auditExists: boolean
  amountPaise: number
  sourceAccountId: string
  destinationAccountId: string
  businessDate: string
}): void {
  if (!input.reversalExists || !input.reversal) {
    integrityError('Reversal integrity failure: deterministic reversal transaction is missing.')
  }
  const reversal = input.reversal!
  if (
    reversal.type !== 'fund_transfer_reversal' ||
    reversal.status !== 'posted' ||
    Number(reversal.amountsPaise?.amountPaise ?? 0) !== input.amountPaise ||
    reversal.reversalOf !== input.originalTransactionId ||
    reversal.financePayload?.originalTransactionId !== input.originalTransactionId ||
    reversal.financePayload?.sourceAccountId !== input.sourceAccountId ||
    reversal.financePayload?.destinationAccountId !== input.destinationAccountId ||
    reversal.financePayload?.debitEntryId !== input.debitEntryId ||
    reversal.financePayload?.creditEntryId !== input.creditEntryId ||
    (typeof reversal.businessDate === 'string' ? reversal.businessDate : '') !== input.businessDate
  ) {
    integrityError('Reversal integrity failure: reversal transaction does not match the expected state.')
  }

  if (
    input.original.status !== 'reversed' ||
    input.original.reversedByTransactionId !== input.reversalId
  ) {
    integrityError('Reversal integrity failure: original transfer metadata is incomplete or inconsistent.')
  }

  if (!input.debitExists || !input.debit || !input.creditExists || !input.credit) {
    integrityError('Reversal integrity failure: compensating ledger entries are incomplete.')
  }
  const debit = input.debit!
  const credit = input.credit!
  if (
    debit.accountId !== input.destinationAccountId ||
    debit.direction !== 'debit' ||
    debit.entryClass !== 'fund_transfer_reversal_debit' ||
    Number(debit.amountPaise) !== input.amountPaise ||
    debit.transactionId !== input.reversalId ||
    debit.businessDate !== input.businessDate ||
    debit.recordScope !== 'operational' ||
    credit.accountId !== input.sourceAccountId ||
    credit.direction !== 'credit' ||
    credit.entryClass !== 'fund_transfer_reversal_credit' ||
    Number(credit.amountPaise) !== input.amountPaise ||
    credit.transactionId !== input.reversalId ||
    credit.businessDate !== input.businessDate ||
    credit.recordScope !== 'operational'
  ) {
    integrityError('Reversal integrity failure: compensating ledger entries do not match the expected reversal.')
  }

  // Balance-effect consistency is encoded in the posted compensating pair (B debit / A credit for X).
  // Do not re-apply deltas on replay; reject if the pair is incomplete (checked above).

  if (!input.auditExists || !input.audit) {
    integrityError('Reversal integrity failure: audit record is missing.')
  }
  const audit = input.audit!
  if (
    audit.action !== 'finance.fund_transfer_reversed' ||
    audit.originalTransactionId !== input.originalTransactionId ||
    audit.reversalTransactionId !== input.reversalId ||
    Number(audit.amountPaise) !== input.amountPaise ||
    audit.sourceAccountId !== input.sourceAccountId ||
    audit.destinationAccountId !== input.destinationAccountId ||
    (typeof audit.businessDate === 'string' ? audit.businessDate : '') !== input.businessDate
  ) {
    integrityError('Reversal integrity failure: audit record does not match the expected reversal.')
  }
}

/**
 * Stage 5F.3 — reverse a posted ordinary fund transfer (Admin, same-day only).
 * Compensating debit on original destination + credit on original source.
 */
export const reverseFundTransfer = functions.region('asia-south1').https.onCall(async (data, context) => {
  const actorUid = requireAdmin(context)
  const parsed = reverseFundTransferSchema.safeParse(data)
  if (!parsed.success) {
    throw new functions.https.HttpsError('invalid-argument', firstZodMessage(parsed.error))
  }
  const input = parsed.data
  const hash = reverseRequestHash({
    actorUid,
    agencyKey: AGENCY_SCOPE_KEY,
    originalTransactionId: input.originalTransactionId,
    reason: input.reason,
    confirmPhrase: input.confirmPhrase,
  })

  const db = getFirestore()
  const originalRef = db.collection('transactions').doc(input.originalTransactionId)
  const reversalId = fundTransferReversalTransactionId(input.originalTransactionId)
  const reversalRef = db.collection('transactions').doc(reversalId)
  const debitEntryId = fundTransferReversalDebitLedgerId(input.originalTransactionId)
  const creditEntryId = fundTransferReversalCreditLedgerId(input.originalTransactionId)
  const auditId = fundTransferReversalAuditId(input.originalTransactionId)
  const auditRef = db.collection('auditLogs').doc(auditId)
  const debitRef = db.collection('financialLedger').doc(debitEntryId)
  const creditRef = db.collection('financialLedger').doc(creditEntryId)
  const idemRef = db.collection('idempotencyRecords').doc(input.idempotencyKey)
  const agencyRef = db.doc(AGENCY_SCOPE_KEY)
  const gateRef = db.doc(GATE_DOC)
  const publicationRef = db.doc(PUBLICATION_DOC)

  const result = await db.runTransaction(async (tx) => {
    // --- all reads first ---
    const [
      idemSnap,
      originalSnap,
      reversalSnap,
      agencySnap,
      gateSnap,
      publicationSnap,
      debitSnap,
      creditSnap,
      auditSnap,
    ] = await Promise.all([
      tx.get(idemRef),
      tx.get(originalRef),
      tx.get(reversalRef),
      tx.get(agencyRef),
      tx.get(gateRef),
      tx.get(publicationRef),
      tx.get(debitRef),
      tx.get(creditRef),
      tx.get(auditRef),
    ])

    if (idemSnap.exists) {
      const existing = idemSnap.data() ?? {}
      const existingHash = typeof existing.requestHash === 'string' ? existing.requestHash : null
      const existingActor = typeof existing.actorUid === 'string' ? existing.actorUid : null
      const existingAgency = typeof existing.agencyKey === 'string' ? existing.agencyKey : null
      const existingPurpose = typeof existing.purpose === 'string' ? existing.purpose : null
      const existingOriginal =
        typeof existing.originalTransactionId === 'string' ? existing.originalTransactionId : null
      const existingTx = typeof existing.transactionId === 'string' ? existing.transactionId : null

      const idempotencyComplete =
        existingHash === hash &&
        existingActor === actorUid &&
        existingAgency === AGENCY_SCOPE_KEY &&
        existingPurpose === IDEMPOTENCY_PURPOSE &&
        existingOriginal === input.originalTransactionId &&
        existingTx === reversalId

      if (!idempotencyComplete) {
        throw new functions.https.HttpsError(
          'already-exists',
          'This request conflicts with a previous submission that used the same idempotency key.',
        )
      }

      if (!originalSnap.exists) {
        integrityError('Reversal integrity failure: original transfer is missing for idempotent replay.')
      }
      const original = originalSnap.data() ?? {}
      const accounts = readOriginalAccounts(original)
      if (
        !Number.isSafeInteger(accounts.amountPaise) ||
        accounts.amountPaise <= 0 ||
        !accounts.sourceAccountId ||
        !accounts.destinationAccountId ||
        !accounts.businessDate
      ) {
        integrityError('Reversal integrity failure: original transfer payload is incomplete for replay.')
      }

      assertCompleteReversalState({
        original,
        originalTransactionId: input.originalTransactionId,
        reversal: reversalSnap.data(),
        reversalExists: reversalSnap.exists,
        reversalId,
        debit: debitSnap.data(),
        debitExists: debitSnap.exists,
        credit: creditSnap.data(),
        creditExists: creditSnap.exists,
        debitEntryId,
        creditEntryId,
        audit: auditSnap.data(),
        auditExists: auditSnap.exists,
        amountPaise: accounts.amountPaise,
        sourceAccountId: accounts.sourceAccountId,
        destinationAccountId: accounts.destinationAccountId,
        businessDate: accounts.businessDate,
      })

      return {
        reused: true as const,
        originalTransactionId: input.originalTransactionId,
        reversalTransactionId: reversalId,
        amountPaise: accounts.amountPaise,
        businessDate: accounts.businessDate,
        sourceAccountId: accounts.sourceAccountId,
        destinationAccountId: accounts.destinationAccountId,
      }
    }

    if (!originalSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Transfer not found.')
    }
    const original = originalSnap.data() ?? {}
    if (original.type !== 'fund_transfer') {
      throw new functions.https.HttpsError('failed-precondition', 'Transaction is not a fund transfer.')
    }
    if (original.approval !== ORDINARY_TRANSFER_APPROVAL) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Only ordinary fund transfers with the expected approval state can be reversed.',
      )
    }

    const { amountPaise, sourceAccountId, destinationAccountId, businessDate } = readOriginalAccounts(original)
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || !sourceAccountId || !destinationAccountId || !businessDate) {
      throw new functions.https.HttpsError('failed-precondition', 'Original transfer payload is incomplete.')
    }
    if (sourceAccountId === destinationAccountId) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Original transfer source and destination must be different accounts.',
      )
    }

    const reverseArtifactsPresent =
      original.status === 'reversed' ||
      Boolean(original.reversedByTransactionId) ||
      reversalSnap.exists ||
      debitSnap.exists ||
      creditSnap.exists ||
      auditSnap.exists

    if (reverseArtifactsPresent) {
      // Matching ledger lines alone must never report success. Require the full consistent set.
      // Incomplete / inconsistent artifacts → integrity error (no silent repair).
      assertCompleteReversalState({
        original,
        originalTransactionId: input.originalTransactionId,
        reversal: reversalSnap.data(),
        reversalExists: reversalSnap.exists,
        reversalId,
        debit: debitSnap.data(),
        debitExists: debitSnap.exists,
        credit: creditSnap.data(),
        creditExists: creditSnap.exists,
        debitEntryId,
        creditEntryId,
        audit: auditSnap.data(),
        auditExists: auditSnap.exists,
        amountPaise,
        sourceAccountId,
        destinationAccountId,
        businessDate,
      })
      const reversalData = reversalSnap.data() ?? {}
      // Recover missing idempotency only for the same key that originally posted the reversal.
      if (reversalData.idempotencyKey === input.idempotencyKey) {
        tx.set(idemRef, {
          actorUid,
          agencyKey: AGENCY_SCOPE_KEY,
          requestHash: hash,
          transactionId: reversalId,
          purpose: IDEMPOTENCY_PURPOSE,
          originalTransactionId: input.originalTransactionId,
          createdAt: FieldValue.serverTimestamp(),
        })
        return {
          reused: true as const,
          originalTransactionId: input.originalTransactionId,
          reversalTransactionId: reversalId,
          amountPaise,
          businessDate,
          sourceAccountId,
          destinationAccountId,
        }
      }
      throw new functions.https.HttpsError('failed-precondition', 'Transfer is already reversed.')
    }

    if (original.status !== 'posted') {
      throw new functions.https.HttpsError('failed-precondition', 'Only posted transfers can be reversed.')
    }

    const gateState = String(gateSnap.data()?.state ?? 'not_opened')
    const publishedSessionId =
      typeof publicationSnap.data()?.publishedSessionId === 'string'
        ? publicationSnap.data()!.publishedSessionId
        : null
    const publishedGenerationId =
      typeof publicationSnap.data()?.publishedGenerationId === 'string'
        ? publicationSnap.data()!.publishedGenerationId
        : null
    if (gateState !== 'published' || !publishedSessionId || !publishedGenerationId) {
      throw new functions.https.HttpsError('failed-precondition', 'Financial opening is not published.')
    }

    const agency = parseAgencySettings(agencySnap.data() as Record<string, unknown> | undefined)

    const sameDay = isSameDayFundTransferReversalEligible({
      businessDate,
      createdAt: toDate(original.createdAt),
      now: emulatorTestNow(data),
    })
    if (!sameDay.ok) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        sameDay.code === 'created_at_missing'
          ? 'Original transfer is missing a trusted creation timestamp.'
          : 'Only today’s fund transfers can be reversed.',
      )
    }

    const sourceAccount = resolveAccountById(agency.receivingAccounts, sourceAccountId)
    const destinationAccount = resolveAccountById(agency.receivingAccounts, destinationAccountId)
    if (!sourceAccount || !destinationAccount) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'An original account cannot be resolved by its stored id.',
      )
    }
    if (!sourceAccount.ownership || !destinationAccount.ownership) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'An original account is missing ownership configuration.',
      )
    }
    if (sourceAccount.ownership === 'portal' || destinationAccount.ownership === 'portal') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Portal destinations cannot be reversed through ordinary fund transfer reversal.',
      )
    }

    const expectedOutId = fundTransferOutLedgerId(input.originalTransactionId)
    const expectedInId = fundTransferInLedgerId(input.originalTransactionId)
    const storedOutId =
      typeof original.financePayload?.outEntryId === 'string' ? original.financePayload.outEntryId : null
    const storedInId =
      typeof original.financePayload?.inEntryId === 'string' ? original.financePayload.inEntryId : null
    if (storedOutId !== expectedOutId || storedInId !== expectedInId) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'An original ledger entry id does not match the expected deterministic id.',
      )
    }

    const [outSnap, inSnap] = await Promise.all([
      tx.get(db.collection('financialLedger').doc(expectedOutId)),
      tx.get(db.collection('financialLedger').doc(expectedInId)),
    ])
    if (!outSnap.exists || !inSnap.exists) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'An original ledger entry is missing.',
      )
    }
    const outLine = outSnap.data() ?? {}
    const inLine = inSnap.data() ?? {}
    if (
      outLine.transactionId !== input.originalTransactionId ||
      outLine.accountId !== sourceAccountId ||
      outLine.direction !== 'debit' ||
      outLine.entryClass !== 'fund_transfer_out' ||
      Number(outLine.amountPaise) !== amountPaise ||
      outLine.businessDate !== businessDate ||
      outLine.recordScope !== 'operational' ||
      inLine.transactionId !== input.originalTransactionId ||
      inLine.accountId !== destinationAccountId ||
      inLine.direction !== 'credit' ||
      inLine.entryClass !== 'fund_transfer_in' ||
      Number(inLine.amountPaise) !== amountPaise ||
      inLine.businessDate !== businessDate ||
      inLine.recordScope !== 'operational'
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'An original ledger entry does not match the expected amount, account, class, direction, date, scope, or transaction id.',
      )
    }

    const balances = await prepareBalanceDocsInTx(tx, db, [sourceAccountId, destinationAccountId])
    const sourceBal = balances.get(sourceAccountId)
    const destBal = balances.get(destinationAccountId)
    if (!sourceBal || !destBal) {
      throw new functions.https.HttpsError('failed-precondition', 'Destination balance is missing.')
    }
    if (
      sourceBal.publishedSessionId !== publishedSessionId ||
      sourceBal.publishedGenerationId !== publishedGenerationId ||
      destBal.publishedSessionId !== publishedSessionId ||
      destBal.publishedGenerationId !== publishedGenerationId
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Balances do not match the publication pointer.',
      )
    }
    if (sourceBal.needsReconciliation === true || destBal.needsReconciliation === true) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Cannot reverse while a destination needs reconciliation.',
      )
    }
    const destBalancePaise = Number(destBal.balancePaise ?? 0)
    if (destBalancePaise < amountPaise) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Insufficient balance in the destination to reverse this transfer.',
      )
    }

    const prepared = await prepareLedgerLinesInTx(tx, db, [
      {
        entryId: debitEntryId,
        accountId: destinationAccountId,
        amountPaise,
        direction: 'debit',
        entryClass: 'fund_transfer_reversal_debit',
        businessDate,
        transactionId: reversalId,
        recordScope: 'operational',
        relatedTransactionId: input.originalTransactionId,
        reversalOfEntryId: expectedInId,
        idempotencyKey: input.idempotencyKey,
      },
      {
        entryId: creditEntryId,
        accountId: sourceAccountId,
        amountPaise,
        direction: 'credit',
        entryClass: 'fund_transfer_reversal_credit',
        businessDate,
        transactionId: reversalId,
        recordScope: 'operational',
        relatedTransactionId: input.originalTransactionId,
        reversalOfEntryId: expectedOutId,
        idempotencyKey: input.idempotencyKey,
      },
    ])
    if (prepared.some((line) => line.conflict)) {
      throw new functions.https.HttpsError('failed-precondition', 'Ledger integrity conflict for this reversal.')
    }

    // Defense: matching ledger hashes without earlier artifact detection is an integrity failure.
    // Never report success from ledger presence alone.
    if (prepared.length === 2 && prepared.every((line) => line.existsWithSameHash)) {
      integrityError(
        'Reversal integrity failure: compensating ledger entries exist without a verified complete reversal state.',
      )
    }

    if (emulatorAbortBeforeWrite(data)) {
      throw new functions.https.HttpsError('failed-precondition', 'Injected reversal abort before write.')
    }

    // --- writes only below ---
    commitLedgerLinesInTx(tx, db, prepared, actorUid)
    commitBalanceDeltasInTx(tx, db, {
      balances,
      deltas: [
        { accountId: destinationAccountId, deltaPaise: -amountPaise, transactionId: reversalId },
        { accountId: sourceAccountId, deltaPaise: amountPaise, transactionId: reversalId },
      ],
      publishedSessionId,
      publishedGenerationId,
    })

    tx.set(reversalRef, {
      type: 'fund_transfer_reversal',
      status: 'posted',
      approval: 'not_required',
      businessDate,
      timezone: AGENCY_TIME_ZONE,
      amountsPaise: { amountPaise },
      financePayload: {
        originalTransactionId: input.originalTransactionId,
        sourceAccountId,
        destinationAccountId,
        sourceName: sourceAccount.name,
        destinationName: destinationAccount.name,
        reason: input.reason,
        debitEntryId,
        creditEntryId,
        originalOutEntryId: expectedOutId,
        originalInEntryId: expectedInId,
      },
      idempotencyKey: input.idempotencyKey,
      createdBy: actorUid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      reversalOf: input.originalTransactionId,
      reversedByTransactionId: null,
    })

    tx.update(originalRef, {
      status: 'reversed',
      reversedByTransactionId: reversalId,
      reverseReason: input.reason,
      reversedAt: FieldValue.serverTimestamp(),
      reversedBy: actorUid,
      updatedAt: FieldValue.serverTimestamp(),
    })

    if (!auditSnap.exists) {
      tx.set(auditRef, {
        action: 'finance.fund_transfer_reversed',
        actorUid,
        originalTransactionId: input.originalTransactionId,
        reversalTransactionId: reversalId,
        sourceAccountId,
        destinationAccountId,
        amountPaise,
        businessDate,
        reason: input.reason,
        createdAt: FieldValue.serverTimestamp(),
      })
    }

    tx.set(idemRef, {
      actorUid,
      agencyKey: AGENCY_SCOPE_KEY,
      requestHash: hash,
      transactionId: reversalId,
      purpose: IDEMPOTENCY_PURPOSE,
      originalTransactionId: input.originalTransactionId,
      createdAt: FieldValue.serverTimestamp(),
    })

    return {
      reused: false as const,
      originalTransactionId: input.originalTransactionId,
      reversalTransactionId: reversalId,
      amountPaise,
      businessDate,
      sourceAccountId,
      destinationAccountId,
    }
  })

  return {
    ok: true as const,
    reused: result.reused,
    originalTransactionId: result.originalTransactionId,
    reversalTransactionId: result.reversalTransactionId,
    amountPaise: result.amountPaise,
    businessDate: result.businessDate,
    sourceAccountId: result.sourceAccountId,
    destinationAccountId: result.destinationAccountId,
  }
})
