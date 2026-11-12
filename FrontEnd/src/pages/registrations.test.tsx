// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ToastProvider } from "@/components/ui"
import { RegistrationsPage } from "./participant"

const { listMine, getEvent, getActivity, cancel } = vi.hoisted(() => ({
  listMine: vi.fn(), getEvent: vi.fn(), getActivity: vi.fn(), cancel: vi.fn(),
}))
vi.mock("@/app/config/services", () => ({
  services: {
    registration: { listMine, cancel },
    catalog: { getEvent, getActivity },
  },
}))

const registration = {
  id: "registration-1", participantId: "participant-1", eventId: "event-1",
  activityId: null, kind: "event", status: "confirmed", price: 0,
  createdAt: "2027-01-01T10:00:00Z",
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function renderRegistrations(kind: "event" | "activity" = "event", status = "confirmed") {
  listMine.mockResolvedValue([{ ...registration, kind, status, activityId: kind === "activity" ? "activity-1" : null }])
  getEvent.mockResolvedValue({ id: "event-1", name: "Congresso acadêmico", location: "Auditório" })
  getActivity.mockResolvedValue({ id: "activity-1", name: "Oficina acadêmica", location: "Sala 1" })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/app/inscricoes"]}>
        <ToastProvider>
          <Routes>
            <Route path="/app/inscricoes" element={<RegistrationsPage />} />
            <Route path="/eventos/event-1" element={<h1>Programação do congresso</h1>} />
            <Route path="/atividades/activity-1" element={<h1>Detalhes da oficina</h1>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("navegação das inscrições", () => {
  it.each([
    ["pending_catalog", "Confirmando"],
    ["waitlisted", "Lista de espera"],
  ])("mostra %s e permite cancelar sem perder a navegação", async (status, label) => {
    cancel.mockResolvedValue({ ...registration, status: "cancelled" })
    renderRegistrations("event", status)
    await screen.findByRole("link", { name: "Congresso acadêmico" })
    expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }))
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("registration-1"))
  })

  it("abre a página da atividade ao clicar no nome da inscrição", async () => {
    renderRegistrations("activity")
    const link = await screen.findByRole("link", { name: "Oficina acadêmica" })
    expect(link.getAttribute("href")).toBe("/atividades/activity-1")
    fireEvent.click(link)
    expect(await screen.findByRole("heading", { name: "Detalhes da oficina" })).toBeTruthy()
    expect(cancel).not.toHaveBeenCalled()
  })

  it("cancela a atividade sem navegar para seus detalhes", async () => {
    cancel.mockResolvedValue({ ...registration, kind: "activity", activityId: "activity-1", status: "cancelled" })
    renderRegistrations("activity")
    await screen.findByRole("link", { name: "Oficina acadêmica" })
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }))
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("registration-1"))
    expect(screen.getByRole("heading", { name: "Minhas inscrições" })).toBeTruthy()
    expect(screen.queryByRole("heading", { name: "Detalhes da oficina" })).toBeNull()
  })

  it("abre a página do evento ao clicar no nome da inscrição", async () => {
    renderRegistrations()
    const link = await screen.findByRole("link", { name: "Congresso acadêmico" })
    expect(link.getAttribute("href")).toBe("/eventos/event-1")
    fireEvent.click(link)
    expect(await screen.findByRole("heading", { name: "Programação do congresso" })).toBeTruthy()
    expect(cancel).not.toHaveBeenCalled()
  })

  it("mantém o cancelamento separado da navegação para o evento", async () => {
    cancel.mockResolvedValue({ ...registration, status: "cancelled" })
    renderRegistrations()
    await screen.findByRole("link", { name: "Congresso acadêmico" })
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }))
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("registration-1"))
    expect(screen.getByRole("heading", { name: "Minhas inscrições" })).toBeTruthy()
    expect(screen.queryByRole("heading", { name: "Programação do congresso" })).toBeNull()
  })
})
