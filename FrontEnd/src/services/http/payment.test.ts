// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { createServices } from "@/services/factory"

const reply = (data: unknown) =>
  new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } })

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe("pagamentos HTTP", () => {
  it("a fábrica usa a API real e adapta centavos e status para a tela do organizador", async () => {
    sessionStorage.setItem("eventhub:access-token", "token-organizador")
    const fetch = vi.fn().mockResolvedValue(reply([{
      id: "payment-id",
      registrationId: "registration-id",
      amountCents: 8990,
      status: "CONFIRMED",
      createdAt: "2026-11-17T12:00:00Z",
    }]))
    vi.stubGlobal("fetch", fetch)

    const payments = await createServices().payment.listAll()

    expect(payments).toEqual([{
      id: "payment-id",
      registrationId: "registration-id",
      amount: 89.9,
      status: "confirmed",
      createdAt: "2026-11-17T12:00:00Z",
    }])
    expect(fetch.mock.calls[0][0]).toBe("/payments?limit=100&offset=0")
    expect((fetch.mock.calls[0][1].headers as Headers).get("Authorization")).toBe("Bearer token-organizador")
  })
})
