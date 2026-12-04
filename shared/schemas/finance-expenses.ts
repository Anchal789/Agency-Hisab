import { z } from 'zod'
import { normalizeWhitespace } from '../models/customer'
import { positivePaiseSchema } from './finance-customer-payments'

/**
 * Shared Stage 5B expense shapes. Parsing only.
 * A client path, name, or status is not proof of a posted expense or a stored file.
 */

const isoDateSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')

/** Same identifier rule as customer-payment inputs. */
const financialIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id.')

/** Settings category ids are named-config ids: trimmed, 1–80, no path characters. */
const categoryIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id.')

const noteSchema = z
  .union([z.string().trim().max(500), z.null()])
  .optional()
  .transform((value) => {
    if (value == null || value === '') return null
    const normalized = normalizeWhitespace(value)
    return normalized.length > 0 ? normalized : null
  })

const receiptPathSchema = z
  .union([z.string().trim().max(240), z.null()])
  .optional()
  .transform((value) => (value == null || value === '' ? null : value))

export const EXPENSE_TRANSACTION_TYPE = 'expense' as const

export const EXPENSE_STATUSES = ['posted', 'pending_approval', 'rejected'] as const
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number]

export const EXPENSE_RECEIPT_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const
export type ExpenseReceiptContentType = (typeof EXPENSE_RECEIPT_CONTENT_TYPES)[number]

/** 5 MiB. Locked receipt limit. */
export const EXPENSE_RECEIPT_MAX_BYTES = 5_242_880

export const expenseStatusSchema = z.enum(EXPENSE_STATUSES)

export const createExpenseSchema = z.object({
  idempotencyKey: financialIdSchema,
  transactionId: financialIdSchema,
  accountId: financialIdSchema,
  paymentMethodId: financialIdSchema,
  categoryId: categoryIdSchema,
  amountPaise: positivePaiseSchema,
  businessDate: isoDateSchema,
  note: noteSchema,
  receiptPath: receiptPathSchema,
})

export const expenseCategorySnapshotSchema = z.object({
  categoryId: categoryIdSchema,
  name: z.string().trim().min(1).max(80),
})

export const expenseReceiptMetadataSchema = z.object({
  storagePath: z.string().trim().min(1).max(240),
  generation: z.string().trim().min(1).max(32).regex(/^[0-9]+$/, 'Invalid generation.'),
  contentType: z.enum(EXPENSE_RECEIPT_CONTENT_TYPES),
  sizeBytes: z.number().int().positive().max(EXPENSE_RECEIPT_MAX_BYTES),
  uploadedAt: z.string().trim().min(1).max(64),
})

const optionalFilter = <T extends z.ZodTypeAny>(schema: T) =>
  schema.nullable().optional().transform((value) => value ?? null)

export const listExpensesSchema = z
  .object({
    businessDateFrom: optionalFilter(isoDateSchema),
    businessDateTo: optionalFilter(isoDateSchema),
    categoryId: optionalFilter(categoryIdSchema),
    accountId: optionalFilter(financialIdSchema),
    status: optionalFilter(expenseStatusSchema),
    cursor: optionalFilter(financialIdSchema),
    limit: z.number().int().min(1).max(50).optional().default(25),
  })
  .superRefine((value, ctx) => {
    if (
      value.businessDateFrom &&
      value.businessDateTo &&
      value.businessDateFrom > value.businessDateTo
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'invalid_date_range' })
    }
  })

export const getExpenseSchema = z.object({
  transactionId: financialIdSchema,
})

export const getExpenseReceiptUrlSchema = getExpenseSchema

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>
export type ListExpensesInput = z.infer<typeof listExpensesSchema>
export type ExpenseCategorySnapshot = z.infer<typeof expenseCategorySnapshotSchema>
export type ExpenseReceiptMetadata = z.infer<typeof expenseReceiptMetadataSchema>
