import { z } from "zod"
import type { CatalogService } from "@/services/contracts"
import { ServiceError } from "@/services/contracts"
import type { Activity, Event } from "@/types/domain"
import { request } from "./client"

const eventSchema = z.object({
  id: z.string(), organization_id: z.string(), title: z.string(),
  description: z.string().nullable(), modality: z.enum(["PRESENCIAL", "ONLINE", "HIBRIDO"]),
  venue: z.string().nullable(), city: z.string().nullable(), online_url: z.string().nullable(),
  banner_url: z.string().nullable(), starts_at: z.string(), ends_at: z.string(),
  status: z.enum(["DRAFT", "PUBLISHED", "CANCELLED"]).optional(),
})
const activitySchema = z.object({
  id: z.string(), event_id: z.string(), title: z.string(), description: z.string().nullable(),
  location: z.string().nullable(), starts_at: z.string(), ends_at: z.string(),
  responsibles: z.array(z.object({ name: z.string() })), price: z.union([z.string(), z.number()]),
  capacity: z.number().nullable(), seats_available: z.number().nullable(),
  registration_status: z.string(),
})

function eventFromApi(value: unknown): Event {
  const event = eventSchema.parse(value)
  return {
    id: event.id, organizationId: event.organization_id, name: event.title,
    description: event.description ?? "", category: "",
    modality: { PRESENCIAL: "Presencial", ONLINE: "Online", HIBRIDO: "Híbrido" }[event.modality] as Event["modality"],
    location: event.modality === "ONLINE" ? event.online_url ?? "Online" : [event.venue, event.city].filter(Boolean).join(", "),
    venue: event.venue ?? "", city: event.city ?? "",
    onlineUrl: event.online_url ?? "",
    startDate: event.starts_at, endDate: event.ends_at,
    status: (event.status ?? "PUBLISHED").toLowerCase() as Event["status"],
    cover: event.banner_url ?? "",
  }
}

function activityFromApi(value: unknown): Activity {
  const activity = activitySchema.parse(value)
  return {
    id: activity.id, eventId: activity.event_id, name: activity.title,
    description: activity.description ?? "", location: activity.location ?? "",
    speaker: activity.responsibles.map((item) => item.name).join(", "),
    startsAt: activity.starts_at, endsAt: activity.ends_at, price: Number(activity.price),
    capacity: activity.capacity, available: activity.seats_available,
    registrationStatus: activity.registration_status, waitlistEnabled: false, rules: [],
  }
}

function eventBody(input: Partial<Event> & Pick<Event, "name">) {
  const modality = input.modality ?? "Presencial"
  return {
    title: input.name, description: input.description,
    modality: { Presencial: "PRESENCIAL", Online: "ONLINE", Híbrido: "HIBRIDO" }[modality],
    ...(modality === "Online" ? { online_url: input.location } : { venue: input.venue ?? input.location, city: input.city || null }),
    ...(modality === "Híbrido" ? { online_url: input.onlineUrl } : {}),
    starts_at: input.startDate, ends_at: input.endDate,
  }
}

export const catalogService: CatalogService = {
  async listEvents(query = "") {
    const result: Event[] = []
    let page = 1
    const filter = query.trim()
    do {
      const params = new URLSearchParams({ page: String(page), size: "100" })
      if (filter.length >= 2) params.set("q", filter)
      const response = z.object({ items: z.array(eventSchema), total: z.number() }).parse(
        await request(`/api/v1/public/events?${params}`),
      )
      result.push(...response.items.map(eventFromApi))
      if (result.length >= response.total || !response.items.length) break
      page++
    } while (true)
    return filter.length === 1 ? result.filter((item) => item.name.toLowerCase().includes(filter.toLowerCase())) : result
  },
  async listManagedEvents() {
    return z.array(eventSchema).parse(await request("/api/v1/events")).map(eventFromApi)
  },
  async getEvent(id) { return eventFromApi(await request(`/api/v1/public/events/${encodeURIComponent(id)}`)) },
  async getManagedEvent(id) { return eventFromApi(await request(`/api/v1/events/${encodeURIComponent(id)}`)) },
  async getActivity(id) { return activityFromApi(await request(`/api/v1/public/activities/${encodeURIComponent(id)}`)) },
  async listActivities(id) {
    return z.array(activitySchema).parse(await request(`/api/v1/public/events/${encodeURIComponent(id)}/activities`)).map(activityFromApi)
  },
  async listManagedActivities(id) {
    return z.array(activitySchema).parse(await request(`/api/v1/events/${encodeURIComponent(id)}/activities`)).map(activityFromApi)
  },
  async saveEvent(input) {
    return eventFromApi(await request(input.id ? `/api/v1/events/${input.id}` : "/api/v1/events", {
      method: input.id ? "PATCH" : "POST", body: JSON.stringify(eventBody(input)),
    }))
  },
  async setEventStatus(id, status) {
    if (status === "draft") throw new ServiceError("Não é possível retornar um evento a rascunho.", "INVALID_STATUS", 422)
    return eventFromApi(await request(`/api/v1/events/${id}/${status === "published" ? "publish" : "cancel"}`, {
      method: "POST", ...(status === "cancelled" ? { body: JSON.stringify({ reason: "Cancelado pela organização" }) } : {}),
    }))
  },
  async saveActivity(eventId, input) {
    return activityFromApi(await request(input.id ? `/api/v1/activities/${input.id}` : `/api/v1/events/${eventId}/activities`, {
      method: input.id ? "PATCH" : "POST",
      body: JSON.stringify({
        title: input.name, description: input.description, location: input.location,
        starts_at: input.startsAt, ends_at: input.endsAt, price: input.price,
        capacity: input.capacity, ...(input.speaker ? { responsibles: [{ name: input.speaker }] } : {}),
      }),
    }))
  },
}
