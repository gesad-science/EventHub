import { z } from "zod"
import type { PaymentService } from "@/services/contracts"
import { request } from "./client"

const paymentSchema = z.object({
  id: z.string(), registrationId: z.string(), amountCents: z.number().int().positive(),
  currency: z.string(), createdAt: z.string(),
  status: z.enum(["PENDING", "CONFIRMED", "DECLINED", "EXPIRED", "CANCELLED", "REFUND_PENDING", "REFUNDED"]),
}).transform(value => ({
  id: value.id, registrationId: value.registrationId, amount: value.amountCents / 100,
  currency: value.currency, createdAt: value.createdAt,
  status: ({
    PENDING: "pending", CONFIRMED: "approved", DECLINED: "declined", EXPIRED: "expired",
    CANCELLED: "cancelled", REFUND_PENDING: "refund_pending", REFUNDED: "refunded",
  } as const)[value.status],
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
