import { z } from "zod"
import type { CertificateService } from "@/services/contracts"
import { request, requestBlob, requestResponse } from "./client"

const certificateSchema = z.object({
  id: z.string(), code: z.string(), status: z.literal("available"),
  participantId: z.string(), participantName: z.string(),
  kind: z.enum(["event", "activity"]), targetId: z.string(), eventId: z.string(),
  activityId: z.string().nullable(), title: z.string(), eventTitle: z.string().nullable(),
  issuedAt: z.string(), imageUrl: z.string(),
}).transform(value => ({
  id: value.id, code: value.code, status: value.status,
  participantId: value.participantId, participantName: value.participantName,
  // Certificados de evento usam o próprio evento como alvo.
  activityId: value.activityId ?? value.targetId,
  title: value.title, eventTitle: value.eventTitle ?? undefined, issuedAt: value.issuedAt,
}))

export const certificateService: CertificateService = {
  async remove(id) {
    await request(`/api/v1/certificates/${id}`, { method: "DELETE" })
  },
  async targets() {
    return z.array(z.object({
      id: z.string(), eventId: z.string(), kind: z.enum(["event", "activity"]),
      title: z.string(), endsAt: z.string(), status: z.string(),
    })).parse(await request("/api/v1/certificates/targets"))
  },
  async participants(targetId) {
    return z.array(z.object({ id: z.string(), name: z.string(), email: z.string() }))
      .parse(await request(`/api/v1/certificates/targets/${targetId}/participants`))
  },
  async issue(input) {
    const response = await requestResponse("/api/v1/certificates", {
      method: "POST", body: JSON.stringify(input),
    })
    return { ...certificateSchema.parse(await response.json()), created: response.status === 201 }
  },
  async listMine() { return z.array(certificateSchema).parse(await request("/api/v1/certificates/me")) },
  async listAll() { return z.array(certificateSchema).parse(await request("/api/v1/certificates/managed")) },
  async get(id) { return certificateSchema.parse(await request(`/api/v1/certificates/${id}`)) },
  async downloadImage(id) { return requestBlob(`/api/v1/certificates/${id}/image`) },
}
