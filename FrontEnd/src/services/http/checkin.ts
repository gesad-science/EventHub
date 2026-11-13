import { z } from "zod"
import type { CheckinService } from "@/services/contracts"
import { request } from "./client"

const checkinSchema = z.object({
  registrationId: z.string(), participantId: z.string(),
  participantName: z.string(), participantEmail: z.string(),
  eventId: z.string(), targetId: z.string(), kind: z.enum(["event", "activity"]),
  status: z.string(), checkinStatus: z.enum(["none", "pending", "confirmed", "rejected"]),
  reason: z.string().nullish(), checkedInAt: z.string().nullish(),
})

export const checkinService: CheckinService = {
  async list(targetId) {
    return z.array(checkinSchema).parse(await request(`/api/v1/checkins/targets/${targetId}/registrations`))
  },
  async get(registrationId) {
    return checkinSchema.parse(await request(`/api/v1/checkins/registrations/${registrationId}`))
  },
  async register(registrationId) {
    return checkinSchema.parse(await request(`/api/v1/checkins/registrations/${registrationId}`, { method: "POST" }))
  },
}
