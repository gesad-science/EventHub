// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TargetCheckinPage } from "./checkin"

const { list, register } = vi.hoisted(() => ({ list: vi.fn(), register: vi.fn() }))
vi.mock("@/app/config/services", () => ({ services: { checkin: { list, register } } }))
const record = {
  registrationId: "registration-1", participantId: "participant-1", participantName: "Ana Souza",
  participantEmail: "ana@example.com", eventId: "event-1", targetId: "activity-1",
  kind: "activity", status: "confirmed", checkinStatus: "none",
}
afterEach(() => { cleanup(); vi.resetAllMocks() })
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/checkin/activity-1"]}>
    <Routes><Route path="/checkin/:targetId" element={<TargetCheckinPage />} /></Routes>
  </MemoryRouter></QueryClientProvider>)
  return client
}
describe("check-in assíncrono", () => {
  it("consulta inscritos do destino, mostra perfis reais e aguarda validação sem sucesso prematuro", async () => {
    list.mockResolvedValueOnce([record]).mockResolvedValue([{ ...record, checkinStatus: "pending" }])
    register.mockResolvedValue({ ...record, checkinStatus: "pending" })
    const client = show()
    expect(await screen.findByText("Ana Souza")).toBeTruthy()
    expect(screen.getByText("ana@example.com")).toBeTruthy()
    expect(list).toHaveBeenCalledWith("activity-1")
    fireEvent.click(screen.getByRole("button", { name: "Check-in" }))
    await screen.findByText("Validando check-in…")
    expect(register).toHaveBeenCalledWith("registration-1", expect.anything())
    expect(screen.queryByText("Presença registrada")).toBeNull()
    list.mockResolvedValue([{ ...record, checkinStatus: "confirmed" }])
    await client.invalidateQueries({ queryKey: ["checkins", "activity-1"] })
    await screen.findByText("Presença registrada")
    expect(screen.getByRole("button", { name: "Já registrado" }).hasAttribute("disabled")).toBe(true)
  })

  it("mostra o motivo da recusa e permite nova tentativa", async () => {
    list.mockResolvedValue([{ ...record, checkinStatus: "rejected", reason: "Atividade fora do período." }])
    show()
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Atividade fora do período.")
    expect(screen.getByRole("button", { name: "Check-in" }).hasAttribute("disabled")).toBe(false)
  })

  it("inscrição cancelada não permite check-in e erros da API aparecem", async () => {
    list.mockResolvedValue([{ ...record, status: "cancelled" }])
    const client = show()
    expect(await screen.findByText("Ana Souza")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Check-in" }).hasAttribute("disabled")).toBe(true)
    list.mockResolvedValue([record])
    await client.invalidateQueries({ queryKey: ["checkins", "activity-1"] })
    await waitFor(() => expect(screen.getByRole("button", { name: "Check-in" }).hasAttribute("disabled")).toBe(false))
    register.mockRejectedValue(new Error("Serviço indisponível."))
    fireEvent.click(screen.getByRole("button", { name: "Check-in" }))
    expect(await screen.findByText("Serviço indisponível.")).toBeTruthy()
  })
})
