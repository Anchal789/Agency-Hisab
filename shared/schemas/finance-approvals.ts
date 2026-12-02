import { z } from 'zod'

const uuidLikeSchema = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id.')

const pageLimitSchema = z.number().int().min(1).max(50).optional().default(25)

export const APPROVAL_QUEUE_TYPES = ['customer_payment', 'customer_credit_application'] as const

export const listPendingFinancialApprovalsSchema = z.object({
  cursor: z.union([uuidLikeSchema, z.null()]).optional().transform((value) => value ?? null),
  limit: pageLimitSchema,
})

export const getPendingFinancialApprovalSchema = z.object({
  transactionId: uuidLikeSchema,
})

export type ListPendingFinancialApprovalsInput = z.infer<typeof listPendingFinancialApprovalsSchema>
export type GetPendingFinancialApprovalInput = z.infer<typeof getPendingFinancialApprovalSchema>
