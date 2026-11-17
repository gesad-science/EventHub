import { z } from "zod"
import type { PaymentService } from "@/services/contracts"
import type { Payment, PaymentStatus } from "@/types/domain"
import { request } from "./client"

const paymentStatusSchema = z.enum([
  "PENDING", "CONFIRMED", "DECLINED", "EXPIRED", "CANCELLED", "REFUND_PENDING", "REFUNDED",
])
type ApiPaymentStatus = z.infer<typeof paymentStatusSchema>

const paymentStatuses: Record<ApiPaymentStatus, PaymentStatus> = {
  PENDING: "pending",
  CONFIRMED: "confirmed",
  DECLINED: "declined",
  EXPIRED: "expired",
  CANCELLED: "cancelled",
  REFUND_PENDING: "refund_pending",
  REFUNDED: "refunded",
}

const paymentSchema = z.object({
  id: z.string(),
  registrationId: z.string(),
  amountCents: z.number().int().nonnegative(),
  status: paymentStatusSchema,
  createdAt: z.string(),
}).transform(({ amountCents, status, ...payment }) => ({
  ...payment,
  amount: amountCents / 100,
  status: paymentStatuses[status],
}))

export const paymentService: PaymentService = {
  async listAll() {
    const pageSize = 100
    const payments: Payment[] = []
    for (let offset = 0; ; offset += pageSize) {
      const page = z.array(paymentSchema).parse(
        await request(`/payments?limit=${pageSize}&offset=${offset}`),
      )
      payments.push(...page)
      if (page.length < pageSize) return payments
    }
  },
}