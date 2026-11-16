// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest"
import { checkinService } from "./checkin"

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear() })
it("usa gateway e JWT para lista, pedido assíncrono e consulta, preservando a recusa", async () => {
  const item = {
    registrationId: "r1", participantId: "u1", participantName: "Ana", participantEmail: "ana@example.com",
    eventId: "e1", targetId: "a1", kind: "activity", status: "confirmed", checkinStatus: "pending",
  }
  const reply = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
  const fetch = vi.fn().mockResolvedValueOnce(reply([item]))
    .mockResolvedValueOnce(reply(item, 202))
    .mockResolvedValueOnce(reply({ ...item, checkinStatus: "rejected", reason: "Evento cancelado." }))
    .mockResolvedValueOnce(reply({ detail: "Outra organização." }, 403))
  vi.stubGlobal("fetch", fetch)
  sessionStorage.setItem("eventhub:access-token", "token-teste")
  expect((await checkinService.list("a1"))[0].participantName).toBe("Ana")
  expect((await checkinService.register("r1")).checkinStatus).toBe("pending")
  expect((await checkinService.get("r1")).reason).toBe("Evento cancelado.")
  expect(fetch.mock.calls.map(call => call[0])).toEqual([
    "/api/v1/checkins/targets/a1/registrations", "/api/v1/checkins/registrations/r1",
    "/api/v1/checkins/registrations/r1",
  ])
  expect(fetch.mock.calls[0][1].headers.get("Authorization")).toBe(["Bearer", "token-teste"].join(" "))
  expect(fetch.mock.calls[1][1].method).toBe("POST")
  await expect(checkinService.list("other")).rejects.toMatchObject({ status: 403, message: "Outra organização." })
})
