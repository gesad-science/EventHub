// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TargetCheckinPage } from "./checkin"
import { ToastProvider } from "@/components/ui"

const { list, register, issue } = vi.hoisted(() => ({ list: vi.fn(), register: vi.fn(), issue: vi.fn() }))
vi.mock("@/app/config/services", () => ({ services: { checkin: { list, register }, certificate: { issue } } }))
const record = {
  registrationId: "registration-1", participantId: "participant-1", participantName: "Ana Souza",
  participantEmail: "ana@example.com", eventId: "event-1", targetId: "activity-1",
  kind: "activity", status: "confirmed", checkinStatus: "none",
}
afterEach(() => { cleanup(); vi.resetAllMocks() })
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ToastProvider><MemoryRouter initialEntries={["/checkin/activity-1"]}>
    <Routes><Route path="/checkin/:targetId" element={<TargetCheckinPage />} /></Routes>
  </MemoryRouter></ToastProvider></QueryClientProvider>)
  return client
}
describe("check-in assíncrono", () => {
  it("mantém ordem alfabética com desempate estável quando a API reordena os inscritos", async () => {
    const records = [
      { ...record, registrationId: "registration-4", participantName: "Bruno", participantEmail: "bruno@example.com" },
      { ...record, registrationId: "registration-3", participantName: "Álvaro", participantEmail: "z@example.com" },
      { ...record, registrationId: "registration-2", participantName: "álvaro", participantEmail: "a@example.com" },
      { ...record, registrationId: "registration-1", participantName: "Álvaro", participantEmail: "a@example.com" },
    ]
    list.mockResolvedValue(records)
    const client = show()
    await screen.findByText("Bruno")
    const names = () => within(screen.getByRole("table")).getAllByRole("row").slice(1)
      .map(row => within(row).getAllByRole("cell")[0].textContent)
    expect(names()).toEqual(["Álvaro", "álvaro", "Álvaro", "Bruno"])
    expect(client.getQueryData(["checkins", "activity-1"])).toEqual(records)

    list.mockResolvedValue([...records].reverse().map(item => ({ ...item, checkinStatus: "pending" })))
    await act(() => client.invalidateQueries({ queryKey: ["checkins", "activity-1"] }))
    expect(await screen.findAllByText("Validando check-in…")).toHaveLength(4)
    expect(names()).toEqual(["Álvaro", "álvaro", "Álvaro", "Bruno"])

    list.mockResolvedValue([records[2], records[0], records[3], records[1]]
      .map(item => ({ ...item, checkinStatus: "confirmed" })))
    await act(() => client.invalidateQueries({ queryKey: ["checkins", "activity-1"] }))
    expect(await screen.findAllByText("Presença registrada")).toHaveLength(4)
    expect(names()).toEqual(["Álvaro", "álvaro", "Álvaro", "Bruno"])

    fireEvent.change(screen.getByPlaceholderText("Buscar por nome ou e-mail…"), { target: { value: "a@example.com" } })
    expect(names()).toEqual(["Álvaro", "álvaro"])
  })

  it("emite certificado pela linha usando IDs retornados e exibe recusa de elegibilidade", async () => {
    list.mockResolvedValue([{ ...record, checkinStatus: "confirmed" }])
    issue.mockRejectedValueOnce(new Error("O participante não tem inscrição confirmada."))
      .mockResolvedValue({ participantName: "Ana Souza", created: true })
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Certificado" }))
    const notification = await screen.findByRole("alert")
    expect(notification.textContent).toContain("O participante não tem inscrição confirmada.")
    expect(notification.closest("td")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(issue).toHaveBeenCalledWith({ participantId: record.participantId, targetId: record.targetId })
    fireEvent.click(screen.getByRole("button", { name: "Certificado" }))
    await screen.findByText("Certificado emitido para Ana Souza.")
  })
  it("notifica quando o certificado já existe sem anunciar uma nova emissão", async () => {
    list.mockResolvedValue([{ ...record, checkinStatus: "confirmed" }])
    issue.mockResolvedValue({ participantName: "Ana Souza", created: false })
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Certificado" }))
    const notification = await screen.findByRole("status")
    expect(notification.textContent).toBe("Já existe um certificado emitido para Ana Souza neste evento ou atividade.")
    expect(notification.closest("td")).toBeNull()
    expect(screen.queryByText("Certificado emitido para Ana Souza.")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }))
    expect(screen.queryByRole("status")).toBeNull()
  })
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
    expect(screen.getByRole("button", { name: "Certificado" }).hasAttribute("disabled")).toBe(true)
    list.mockResolvedValue([record])
    await client.invalidateQueries({ queryKey: ["checkins", "activity-1"] })
    await waitFor(() => expect(screen.getByRole("button", { name: "Check-in" }).hasAttribute("disabled")).toBe(false))
    register.mockRejectedValue(new Error("Serviço indisponível."))
    fireEvent.click(screen.getByRole("button", { name: "Check-in" }))
    expect(await screen.findByText("Serviço indisponível.")).toBeTruthy()
  })
})
