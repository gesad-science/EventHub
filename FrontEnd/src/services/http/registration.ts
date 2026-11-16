import { z } from "zod"
import type { RegistrationService } from "@/services/contracts"
import { request } from "./client"

const registrationSchema = z.object({
  id: z.string(), participantId: z.string(), eventId: z.string(),
  activityId: z.string().nullable(), kind: z.enum(["event", "activity"]),
  status: z.enum(["confirmed", "pending_payment", "pending_catalog", "waitlisted", "cancelled", "expired", "declined"]),
  price: z.number(), createdAt: z.string(), expiresAt: z.string().nullable(),
  checkedIn: z.boolean(), checkoutUrl: z.string().nullable().optional(),
}).transform(value => ({ ...value, expiresAt: value.expiresAt ?? undefined, checkoutUrl: value.checkoutUrl ?? undefined }))

export const registrationService: RegistrationService = {
  async create(targetId, key) {
    return registrationSchema.parse(await request("/api/v1/registrations", {
      method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ targetId }),
    }))
  },
  async listMine() { return z.array(registrationSchema).parse(await request("/api/v1/registrations/me")) },
  async listAll() { return z.array(registrationSchema).parse(await request("/api/v1/registrations/managed")) },
  async get(id) { return registrationSchema.parse(await request(`/api/v1/registrations/${id}`)) },
  async cancel(id) { return registrationSchema.parse(await request(`/api/v1/registrations/${id}/cancel`, { method: "POST" })) },
  async configureEventSeats(id, capacity, occupied) {
    await request(`/api/v1/registrations/events/${id}/seats`, { method: "PATCH", body: JSON.stringify({ capacity, occupied }) })
  },
  async configureActivityCapacity(id, capacity) {
    await request(`/api/v1/registrations/activities/${id}/capacity`, { method: "PATCH", body: JSON.stringify({ capacity }) })
  },
}
