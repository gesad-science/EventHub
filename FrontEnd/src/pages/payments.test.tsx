// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PaymentsPage } from "./organizer"

const { listAll } = vi.hoisted(() => ({ listAll: vi.fn() }))
vi.mock("@/app/config/services", () => ({ services: { payment: { listAll } } }))
const payment = { id: "real-payment", registrationId: "real-registration", amount: 25.5,
  currency: "BRL", status: "pending", createdAt: "2026-11-17T10:00:00Z" }
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><PaymentsPage /></MemoryRouter></QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })
describe("pagamentos reais", () => {
  it("mostra as cobranças retornadas pelo Payment", async () => {
    listAll.mockResolvedValue([payment])
    show()
    expect(await screen.findByText("real-payment")).toBeTruthy()
    expect(screen.getByText("real-registration")).toBeTruthy()
    expect(screen.getByText(/25,50/)).toBeTruthy()
    expect(screen.getByText("Pendente")).toBeTruthy()
    expect(screen.queryByText(/Transações fictícias/)).toBeNull()
  })
  it("atualiza o estado a cada cinco segundos", async () => {
    vi.useFakeTimers()
    listAll.mockResolvedValueOnce([payment]).mockResolvedValue([{ ...payment, status: "refunded" }])
    show()
    await act(() => vi.advanceTimersByTimeAsync(50))
    expect(screen.getByText("Pendente")).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(listAll).toHaveBeenCalledTimes(2)
    expect(screen.getByText("Estornado")).toBeTruthy()
  })
  it("mostra lista vazia e erros sem dados simulados", async () => {
    listAll.mockResolvedValue([])
    show()
    expect(await screen.findByText("Nenhum pagamento encontrado")).toBeTruthy()
    cleanup()
    listAll.mockRejectedValue(new Error("Payment indisponível"))
    show()
    expect(await screen.findByText("Payment indisponível")).toBeTruthy()
    expect(screen.queryByRole("table")).toBeNull()
  })
})
