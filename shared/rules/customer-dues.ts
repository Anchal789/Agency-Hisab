/**
 * Pure Stage 5A dues helpers. No Firebase access.
 */

export type DueMoneyObligation = {
  obligationId: string
  kind: string
  status: string
  originalAmountPaise: number
  settledAmountPaise: number
  outstandingAmountPaise: number
  businessDate: string
  recordScope: string
  openingSessionId: string | null
  openingGenerationId: string | null
  originTransactionId: string | null
  customerId: string | null
  customerName: string | null
}

export type PublicationPointer = {
  publishedSessionId: string
  publishedGenerationId: string
}

/** Eligible outstanding money dues only. Excludes non-money and settled/reversed. */
export function isOutstandingMoneyDue(
  obligation: DueMoneyObligation,
  publication: PublicationPointer | null,
): boolean {
  if (obligation.kind !== 'money') return false
  if (obligation.status !== 'open' && obligation.status !== 'partial') return false
  if (
    !Number.isSafeInteger(obligation.outstandingAmountPaise) ||
    obligation.outstandingAmountPaise <= 0 ||
    obligation.outstandingAmountPaise !== obligation.originalAmountPaise - obligation.settledAmountPaise
  ) {
    return false
  }
  if (obligation.recordScope === 'operational') return true
  if (
    obligation.recordScope === 'opening' &&
    publication &&
    obligation.openingSessionId === publication.publishedSessionId &&
    obligation.openingGenerationId === publication.publishedGenerationId
  ) {
    return true
  }
  return false
}

/** Whole days from business date to today (Asia/Kolkata calendar dates as YYYY-MM-DD). */
export function duesAgingDays(businessDate: string, today: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null
  const start = Date.parse(`${businessDate}T00:00:00+05:30`)
  const end = Date.parse(`${today}T00:00:00+05:30`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return Math.floor((end - start) / 86_400_000)
}

export function obligationLabel(obligation: DueMoneyObligation): string {
  if (obligation.recordScope === 'opening') return 'Opening receivable'
  if (obligation.originTransactionId) return `Sale ${obligation.originTransactionId}`
  return 'Money due'
}

export const DUES_HISTORY_TYPES = [
  'customer_payment',
  'customer_credit_application',
  'customer_credit_refund',
] as const

export type DuesHistoryType = (typeof DUES_HISTORY_TYPES)[number]

export function isDuesHistoryType(value: string): value is DuesHistoryType {
  return (DUES_HISTORY_TYPES as readonly string[]).includes(value)
}
