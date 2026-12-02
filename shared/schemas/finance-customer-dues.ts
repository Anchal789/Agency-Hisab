import { z } from 'zod'

const uuidLikeSchema = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id.')

const searchSchema = z
  .union([z.string().trim().max(120), z.null()])
  .optional()
  .transform((value) => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  })

const pageLimitSchema = z.number().int().min(1).max(50).optional().default(25)

export const listCustomerDuesSchema = z.object({
  search: searchSchema,
  cursor: z.union([uuidLikeSchema, z.null()]).optional().transform((value) => value ?? null),
  limit: pageLimitSchema,
})

export const getCustomerDueDetailSchema = z.object({
  customerId: uuidLikeSchema,
})

export const listCustomerPaymentHistorySchema = z.object({
  customerId: uuidLikeSchema,
  cursor: z.union([uuidLikeSchema, z.null()]).optional().transform((value) => value ?? null),
  limit: pageLimitSchema,
})

export const getCustomerPaymentSchema = z.object({
  transactionId: uuidLikeSchema,
})

export type ListCustomerDuesInput = z.infer<typeof listCustomerDuesSchema>
export type GetCustomerDueDetailInput = z.infer<typeof getCustomerDueDetailSchema>
export type ListCustomerPaymentHistoryInput = z.infer<typeof listCustomerPaymentHistorySchema>
export type GetCustomerPaymentInput = z.infer<typeof getCustomerPaymentSchema>
