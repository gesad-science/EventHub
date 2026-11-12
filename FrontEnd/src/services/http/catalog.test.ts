// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { catalogService } from "./catalog"

const event = {
  id: "event-id", organization_id: "org-id", title: "Evento real", description: null,
  modality: "ONLINE", venue: null, city: null, online_url: "https://example.com",
  banner_url: null, starts_at: "2027-01-01T10:00:00Z", ends_at: "2027-01-02T10:00:00Z",
  capacity: 100, seats_taken: 0, seats_reserved: 0, seats_available: 100, price: "0",
}
const activity = {
  id: "activity-id", event_id: "event-id", title: "Atividade real", description: null,
  location: null, starts_at: event.starts_at, ends_at: event.ends_at,
  responsibles: [{ name: "Ana" }], price: "12.50", capacity: null,
  seats_available: null, registration_status: "OPEN",
}
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe("catálogo HTTP", () => {
  it("edita capacidade de atividade no Registration e metadados no Catalog", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ capacity: 7 }))
      .mockResolvedValueOnce(reply({ ...activity, capacity: 7, seats_available: 7 }))
    vi.stubGlobal("fetch", fetch)
    await catalogService.saveActivity("event-id", { id: "activity-id", name: "Atividade editada", capacity: 7 })
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/registrations/activities/activity-id/capacity")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ capacity: 7 })
    expect(fetch.mock.calls[1][0]).toBe("/api/v1/activities/activity-id")
    expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty("capacity")
  })

  it("informa falha parcial após salvar capacidade", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({ capacity: 7 }))
      .mockResolvedValueOnce(reply({ detail: "Serviço indisponível" }, 503)))
    await expect(catalogService.saveActivity("event-id", { id: "activity-id", name: "Atividade editada", capacity: 7 }))
      .rejects.toMatchObject({ code: "PARTIAL_UPDATE", message: expect.stringContaining("Capacidade atualizada") })
  })

  it("consulta todas as páginas públicas e adapta modalidade e valores", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ items: [event], total: 2 }))
      .mockResolvedValueOnce(reply({ items: [{ ...event, id: "second" }], total: 2 }))
    vi.stubGlobal("fetch", fetch)
    const events = await catalogService.listEvents("Evento")
    expect(events.map((item) => item.id)).toEqual(["event-id", "second"])
    expect(events[0]).toMatchObject({ name: "Evento real", status: "published", modality: "Online", location: "https://example.com" })
    expect(fetch.mock.calls[0][0]).toContain("/api/v1/public/events?")
    expect(fetch.mock.calls[1][0]).toContain("page=2")
  })

  it("preserva capacidade ilimitada e envia token ao consultar gestão", async () => {
    sessionStorage.setItem("eventhub:access-token", "token-teste")
    const fetch = vi.fn().mockResolvedValue(reply([activity]))
    vi.stubGlobal("fetch", fetch)
    const activities = await catalogService.listManagedActivities("event-id")
    expect(activities[0]).toMatchObject({ capacity: null, available: null, price: 12.5, speaker: "Ana" })
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/events/event-id/activities")
    expect((fetch.mock.calls[0][1].headers as Headers).get("Authorization")).toBe("Bearer token-teste")
  })

  it("envia PATCH com DTO do catálogo e retorna falhas do gateway", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ ...event, status: "DRAFT" }))
      .mockResolvedValueOnce(reply({ detail: "Sem permissão" }, 403))
    vi.stubGlobal("fetch", fetch)
    await catalogService.saveEvent({
      id: "event-id", name: "Novo título", modality: "Online", location: "https://example.com",
      startDate: event.starts_at, endDate: event.ends_at,
    })
    expect(fetch.mock.calls[0][1].method).toBe("PATCH")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      title: "Novo título", modality: "ONLINE", online_url: "https://example.com",
    })
    await expect(catalogService.listManagedEvents()).rejects.toMatchObject({ status: 403, message: "Sem permissão" })
  })

  it("mantém local e cidade separados ao editar um evento presencial", async () => {
    const physical = { ...event, modality: "PRESENCIAL", venue: "Auditório", city: "Fortaleza", online_url: null, status: "DRAFT" }
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(reply(physical)))
    vi.stubGlobal("fetch", fetch)
    const existing = await catalogService.getManagedEvent("event-id")
    expect(existing).toMatchObject({ location: "Auditório, Fortaleza", venue: "Auditório", city: "Fortaleza" })
    await catalogService.saveEvent(existing)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ venue: "Auditório", city: "Fortaleza" })
  })

  it("cria rascunho híbrido autenticado e mostra problemas de publicação", async () => {
    sessionStorage.setItem("eventhub:access-token", "token-teste")
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ ...event, modality: "HIBRIDO", venue: "Auditório", city: "Fortaleza", status: "DRAFT" }, 201))
      .mockResolvedValueOnce(reply({ detail: "Evento não pode ser publicado", errors: ["o período do evento já terminou"] }, 422))
    vi.stubGlobal("fetch", fetch)
    const created = await catalogService.saveEvent({
      name: "Evento real", description: "Descrição", modality: "Híbrido", location: "Auditório",
      venue: "Auditório", city: "Fortaleza", onlineUrl: "https://example.com",
      startDate: event.starts_at, endDate: event.ends_at,
    })
    expect(created.status).toBe("draft")
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/events")
    expect(fetch.mock.calls[0][1].method).toBe("POST")
    expect((fetch.mock.calls[0][1].headers as Headers).get("Authorization")).toBe(["Bearer", "token-teste"].join(" "))
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      modality: "HIBRIDO", venue: "Auditório", city: "Fortaleza", online_url: "https://example.com",
    })
    await expect(catalogService.setEventStatus(created.id, "published")).rejects.toMatchObject({
      status: 422, message: "Evento não pode ser publicado: o período do evento já terminou",
    })
  })
})
