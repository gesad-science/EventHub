// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { registrationService } from "./registration"

const registration = {
  id: "registration-id", participantId: "participant-id", eventId: "event-id",
  activityId: null, kind: "event", status: "confirmed", price: 0,
  createdAt: "2027-01-01T10:00:00Z", expiresAt: null, checkedIn: false,
}
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe("inscrições HTTP", () => {
  it("inscreve em evento com token e chave idempotente sem criar atividade local", async () => {
    sessionStorage.setItem("eventhub:access-token", "token-teste")
    const fetch = vi.fn().mockResolvedValue(reply(registration, 201))
    vi.stubGlobal("fetch", fetch)
    const created = await registrationService.create("event-id", "same-request")
    expect(created).toMatchObject({ eventId: "event-id", activityId: null, kind: "event", status: "confirmed" })
    expect(fetch.mock.calls).toHaveLength(1)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/registrations")
    const init = fetch.mock.calls[0][1]
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({ targetId: "event-id" })
    expect(init.headers.get("Idempotency-Key")).toBe("same-request")
    expect(init.headers.get("Authorization")).toBe(["Bearer", "token-teste"].join(" "))
  })

  it("preserva preço, prazo e checkout de atividade paga pendente", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply({
      ...registration, kind: "activity", activityId: "activity-id",
      status: "pending_payment", price: 5, expiresAt: "2027-01-01T10:15:00Z",
      checkoutUrl: "http://localhost:8080/provider/checkout/chk_1",
    }, 202)))
    expect(await registrationService.create("activity-id", "key")).toMatchObject({
      kind: "activity", eventId: "event-id", price: 5,
      status: "pending_payment", expiresAt: "2027-01-01T10:15:00Z",
      checkoutUrl: "http://localhost:8080/provider/checkout/chk_1",
    })
  })

  it("usa cancelamento real e propaga falta de vagas sem sucesso local", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ ...registration, status: "cancelled" }))
      .mockResolvedValueOnce(reply({ detail: "Sem vagas disponíveis." }, 409))
    vi.stubGlobal("fetch", fetch)
    expect((await registrationService.cancel("registration-id")).status).toBe("cancelled")
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/registrations/registration-id/cancel")
    expect(fetch.mock.calls[0][1].method).toBe("POST")
    await expect(registrationService.create("event-id", "key")).rejects.toMatchObject({
      status: 409, message: "Sem vagas disponíveis.",
    })
  })

  it("configura total ocupado e capacidade pelo Registration", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(reply({})))
    vi.stubGlobal("fetch", fetch)
    await registrationService.configureEventSeats("event-id", 50, 10)
    await registrationService.configureActivityCapacity("activity-id", null)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/registrations/events/event-id/seats")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ capacity: 50, occupied: 10 })
    expect(fetch.mock.calls[1][0]).toBe("/api/v1/registrations/activities/activity-id/capacity")
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ capacity: null })
  })
})
