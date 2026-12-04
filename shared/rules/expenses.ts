import type { NamedConfigItem, PaymentMethod, ReceivingAccount } from '../models/agency-config'
import type { AppRole, PermissionMap } from './permissions'
import { hasStaffPermission, isAdminRole } from './permissions'
import { isDestinationCompatibleWithPaymentMethod } from './payment-destinations'
import { normalizeConfigName } from './settings-uniqueness'
import { positivePaiseSchema } from '../schemas/finance-customer-payments'

/** Same cap as payment methods and destinations. */
export const EXPENSE_CATEGORY_LIMIT = 40

const EXPENSE_OWNERSHIPS = ['agency', 'third_party_held'] as const
export type ExpenseDestinationOwnership = (typeof EXPENSE_OWNERSHIPS)[number]

export type ExpenseAmountResult =
  | { ok: true; amountPaise: number }
  | { ok: false; code: 'invalid_amount' }

/** Positive integer paise, at most the shared financial maximum. */
export function validateExpenseAmountPaise(value: unknown): ExpenseAmountResult {
  const parsed = positivePaiseSchema.safeParse(value)
  if (!parsed.success) return { ok: false, code: 'invalid_amount' }
  return { ok: true, amountPaise: parsed.data }
}

export type ActiveExpenseCategoryResult =
  | { ok: true; category: NamedConfigItem }
  | { ok: false; code: 'category_missing' | 'category_inactive' }

export function validateActiveExpenseCategory(
  categories: readonly NamedConfigItem[],
  categoryId: string,
): ActiveExpenseCategoryResult {
  const category = categories.find((item) => item.id === categoryId)
  if (!category) return { ok: false, code: 'category_missing' }
  if (category.active !== true) return { ok: false, code: 'category_inactive' }
  return { ok: true, category }
}

type ExpenseDestinationInput = {
  id: string
  name: string
  active: boolean
  kind: ReceivingAccount['kind']
  ownership?: string | null
  compatiblePaymentMethodIds?: string[]
}

export type ExpenseDestinationResult =
  | { ok: true; ownership: ExpenseDestinationOwnership }
  | { ok: false; code: 'incompatible_destination' | 'ownership_missing' | 'ownership_not_allowed' }

/**
 * Compatibility comes from `isDestinationCompatibleWithPaymentMethod`.
 * Ownership is read from the destination and is never inferred.
 */
export function validateExpenseDestination(input: {
  method: PaymentMethod | null | undefined
  account: ExpenseDestinationInput | null | undefined
}): ExpenseDestinationResult {
  const account = input.account
  const compatibleAccount: ReceivingAccount | null = account
    ? {
        id: account.id,
        name: account.name,
        active: account.active,
        kind: account.kind,
        compatiblePaymentMethodIds: account.compatiblePaymentMethodIds,
        ownership:
          account.ownership === 'agency' ||
          account.ownership === 'third_party_held' ||
          account.ownership === 'portal'
            ? account.ownership
            : undefined,
      }
    : null
  if (!isDestinationCompatibleWithPaymentMethod(input.method, compatibleAccount)) {
    return { ok: false, code: 'incompatible_destination' }
  }
  const ownership = account?.ownership
  if (ownership == null || ownership === '') return { ok: false, code: 'ownership_missing' }
  if (ownership !== 'agency' && ownership !== 'third_party_held') {
    return { ok: false, code: 'ownership_not_allowed' }
  }
  return { ok: true, ownership }
}

export type ExpenseBalanceResult =
  | { ok: true; balanceAfterPaise: number }
  | { ok: false; code: 'invalid_amount' | 'invalid_balance' | 'insufficient_balance' }

/** True only when the integer balance can pay the expense without going negative. Does not write a balance. */
export function validateExpenseDestinationBalance(
  balancePaise: number,
  amountPaise: number,
): ExpenseBalanceResult {
  const amount = validateExpenseAmountPaise(amountPaise)
  if (!amount.ok) return { ok: false, code: 'invalid_amount' }
  if (!Number.isSafeInteger(balancePaise)) return { ok: false, code: 'invalid_balance' }
  if (balancePaise < amount.amountPaise) return { ok: false, code: 'insufficient_balance' }
  return { ok: true, balanceAfterPaise: balancePaise - amount.amountPaise }
}

export type ExpenseCategorySetResult =
  | { ok: true }
  | {
      ok: false
      code:
        | 'invalid_category'
        | 'duplicate_category_id'
        | 'removed_category_id'
        | 'duplicate_category_name'
        | 'too_many_categories'
    }

function categoryItemInvalid(item: NamedConfigItem): boolean {
  const id = item.id.trim()
  const name = item.name.trim()
  return (
    id.length < 1 ||
    id.length > 80 ||
    name.length < 1 ||
    name.length > 80 ||
    id !== item.id ||
    typeof item.active !== 'boolean'
  )
}

/** Proposed category ids must include every existing id. Ids are not removed. Names may change. */
export function validateExpenseCategoryIdSet(
  existing: readonly NamedConfigItem[],
  proposed: readonly NamedConfigItem[],
): ExpenseCategorySetResult {
  if (proposed.length > EXPENSE_CATEGORY_LIMIT) return { ok: false, code: 'too_many_categories' }
  if (proposed.some(categoryItemInvalid)) return { ok: false, code: 'invalid_category' }

  const proposedIds = new Set<string>()
  const proposedNames = new Set<string>()
  for (const item of proposed) {
    if (proposedIds.has(item.id)) return { ok: false, code: 'duplicate_category_id' }
    proposedIds.add(item.id)
    const nameKey = normalizeConfigName(item.name)
    if (proposedNames.has(nameKey)) return { ok: false, code: 'duplicate_category_name' }
    proposedNames.add(nameKey)
  }

  for (const item of existing) {
    if (!proposedIds.has(item.id)) return { ok: false, code: 'removed_category_id' }
  }
  return { ok: true }
}

export type ExpenseReceiptPathResult =
  | { ok: true; receiptPath: string | null }
  | { ok: false; code: 'invalid_receipt_path' }

function isSinglePathSegment(value: string): boolean {
  return value.length > 0 && !value.includes('/') && !value.includes('\\') && value !== '.' && value !== '..'
}

/** Exact object name for one caller and one expense. Null means no file. This does not read Storage. */
export function validateExpenseReceiptPath(input: {
  receiptPath: string | null
  actorUid: string
  transactionId: string
}): ExpenseReceiptPathResult {
  if (input.receiptPath == null) return { ok: true, receiptPath: null }
  if (!isSinglePathSegment(input.actorUid) || !isSinglePathSegment(input.transactionId)) {
    return { ok: false, code: 'invalid_receipt_path' }
  }
  const expected = `expense-receipts/${input.actorUid}/${input.transactionId}/receipt`
  if (input.receiptPath !== expected) return { ok: false, code: 'invalid_receipt_path' }
  return { ok: true, receiptPath: expected }
}

export type ExpenseVisibilityInput = {
  role: AppRole
  permissions: PermissionMap
  callerUid: string
  createdBy: string
  /** Present so a caller must pass the record. It does not grant access. */
  transactionId: string
}

/** Admin sees every expense. Staff with `expenses.create` see only rows they created. */
export function canViewExpense(input: ExpenseVisibilityInput): boolean {
  if (isAdminRole(input.role)) return true
  if (input.role !== 'staff') return false
  if (!hasStaffPermission(input.permissions, 'expenses.create')) return false
  if (!input.callerUid || !input.createdBy) return false
  return input.callerUid === input.createdBy
}

export type ExpenseCashbookLink = {
  entryClass: string
  transactionId: string | null
}

/** Detail route for an expense ledger line. Other entry classes get no expense route. */
export function expenseCashbookDetailPath(entry: ExpenseCashbookLink): string | null {
  if (entry.entryClass !== 'expense' || !entry.transactionId) return null
  return `/expenses/${entry.transactionId}`
}
