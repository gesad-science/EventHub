// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { paymentService } from "./payment"
import { createServices } from "@/services/factory"

const payment = {
  id: "payment-1", registrationId: "registration-1", amountCents: 8990,
  currency: "BRL", status: "CONFIRMED", createdAt: "2026-11-17T10:00:00Z",
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

describe("Payment HTTP", () => {
  it("usa o serviço real na aplicação e converte centavos", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify([payment])))
    vi.stubGlobal("fetch", fetch)
    expect(createServices().payment).toBe(paymentService)
    expect(await paymentService.listAll()).toEqual([{
      id: "payment-1", registrationId: "registration-1", amount: 89.9,
      currency: "BRL", status: "approved", createdAt: payment.createdAt,
    }])
    expect(fetch.mock.calls[0][0]).toBe("/payments?limit=100&offset=0")
  })

  it("carrega todas as páginas e representa todos os estados", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(Array.from({ length: 100 }, (_, index) => ({ ...payment, id: `payment-${index}` })))))
      .mockResolvedValueOnce(new Response(JSON.stringify(
        ["PENDING", "DECLINED", "EXPIRED", "CANCELLED", "REFUND_PENDING", "REFUNDED"]
          .map(status => ({ ...payment, status })),
      )))
    vi.stubGlobal("fetch", fetch)
    const result = await paymentService.listAll()
    expect(result).toHaveLength(106)
    expect(result.slice(100).map(row => row.status)).toEqual([
      "pending", "declined", "expired", "cancelled", "refund_pending", "refunded",
    ])
    expect(fetch.mock.calls[1][0]).toBe("/payments?limit=100&offset=100")
  })

  it("não transforma erros ou contratos inválidos em uma lista vazia", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      detail: "Banco indisponível",
    }), { status: 503, headers: { "content-type": "application/problem+json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ ...payment, status: "UNKNOWN" }]))))
    await expect(paymentService.listAll()).rejects.toThrow("Banco indisponível")
    await expect(paymentService.listAll()).rejects.toThrow()
  })
})
