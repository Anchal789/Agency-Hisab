import { z } from 'zod'
import { normalizeWhitespace } from '../models/customer'
import { duplicateObligationId } from '../rules/customer-payment'

const isoDateSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')

const uuidLikeSchema = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id.')

/** Positive integer paise. Rejects zero, negatives, fractions, and non-finite values. */
export const positivePaiseSchema = z.number().int().positive().max(1_000_000_000)

const allocationLineSchema = z.object({
  obligationId: uuidLikeSchema,
  amountPaise: positivePaiseSchema,
})

const customNameSchema = z
  .union([z.string().trim().max(120), z.null()])
  .optional()
  .transform((value) => {
    if (typeof value !== 'string') return null
    const normalized = normalizeWhitespace(value)
    return normalized.length > 0 ? normalized : null
  })

const proposedLinesSchema = z.array(allocationLineSchema).superRefine((lines, ctx) => {
    if (duplicateObligationId(lines.map((line) => line.obligationId))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'duplicate_allocation_target',
      })
    }
  })

const noteSchema = z
  .union([z.string().trim().max(500), z.null()])
  .optional()
  .transform((value) => (value == null || value === '' ? null : normalizeWhitespace(value)))

export const receiveCustomerPaymentSchema = z
  .object({
    idempotencyKey: uuidLikeSchema,
    transactionId: uuidLikeSchema,
    customerKind: z.enum(['registered', 'custom']),
    customerId: uuidLikeSchema.nullable().optional(),
    customCustomerName: customNameSchema,
    amountPaise: positivePaiseSchema,
    paymentMethodId: uuidLikeSchema,
    destinationAccountId: uuidLikeSchema,
    businessDate: isoDateSchema,
    note: noteSchema,
    reference: noteSchema,
    proposedAllocations: proposedLinesSchema,
  })
  .superRefine((value, ctx) => {
    if (value.customerKind === 'registered') {
      if (!value.customerId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Select a registered customer.',
          path: ['customerId'],
        })
      }
      if (value.customCustomerName) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Registered payments must not include a custom customer name.',
          path: ['customCustomerName'],
        })
      }
    } else {
      if (value.customerId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Custom customers must not include a customer id.',
          path: ['customerId'],
        })
      }
      if (!value.customCustomerName || !normalizeWhitespace(value.customCustomerName)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Enter the custom customer name.',
          path: ['customCustomerName'],
        })
      }
    }
  })

export const applyCustomerCreditSchema = z.object({
  idempotencyKey: uuidLikeSchema,
  transactionId: uuidLikeSchema,
  customerId: uuidLikeSchema,
  businessDate: isoDateSchema,
  proposedApplications: proposedLinesSchema,
})

export const refundCustomerCreditSchema = z.object({
  idempotencyKey: uuidLikeSchema,
  transactionId: uuidLikeSchema,
  customerId: uuidLikeSchema,
  destinationAccountId: uuidLikeSchema,
  amountPaise: positivePaiseSchema,
  businessDate: isoDateSchema,
  reason: z.string().trim().min(3, 'Enter a reason.').max(500).transform((value) => normalizeWhitespace(value)),
})

export const approveFinancialTransactionSchema = z.object({
  idempotencyKey: uuidLikeSchema,
  transactionId: uuidLikeSchema,
  note: noteSchema,
})

export const rejectFinancialTransactionSchema = z.object({
  idempotencyKey: uuidLikeSchema,
  transactionId: uuidLikeSchema,
  reason: z.string().trim().min(3, 'Enter a reason.').max(500).transform((value) => normalizeWhitespace(value)),
})

export type ReceiveCustomerPaymentInput = z.infer<typeof receiveCustomerPaymentSchema>
export type ApplyCustomerCreditInput = z.infer<typeof applyCustomerCreditSchema>
export type RefundCustomerCreditInput = z.infer<typeof refundCustomerCreditSchema>
