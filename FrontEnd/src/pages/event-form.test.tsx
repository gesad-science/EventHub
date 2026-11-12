// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ToastProvider } from "@/components/ui"
import { EventFormPage } from "./organizer"

const saveEvent = vi.hoisted(() => vi.fn())
vi.mock("@/app/config/services", () => ({
  services: { catalog: { saveEvent, getManagedEvent: vi.fn() } },
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function renderForm() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/organizador/eventos/novo"]}>
        <ToastProvider>
          <Routes>
            <Route path="/organizador/eventos/novo" element={<EventFormPage />} />
            <Route path="/organizador/eventos/:eventId/atividades" element={<p>Programação de teste</p>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("criação de eventos", () => {
  it("envia rascunho híbrido e segue para a programação", async () => {
    saveEvent.mockResolvedValue({ id: "event-1" })
    renderForm()
    fireEvent.change(screen.getByLabelText("Nome do evento"), { target: { value: "Evento híbrido" } })
    fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "Descrição" } })
    fireEvent.change(screen.getByLabelText("Modalidade"), { target: { value: "Híbrido" } })
    fireEvent.change(screen.getByLabelText("Local presencial"), { target: { value: "Auditório" } })
    fireEvent.change(screen.getByLabelText("Cidade"), { target: { value: "Fortaleza" } })
    fireEvent.change(screen.getByLabelText("URL online"), { target: { value: "https://example.com" } })
    fireEvent.change(screen.getByLabelText("Data inicial"), { target: { value: "2027-05-01T10:00" } })
    fireEvent.change(screen.getByLabelText("Data final"), { target: { value: "2027-05-02T10:00" } })
    fireEvent.click(screen.getByRole("button", { name: "Salvar evento" }))
    await waitFor(() => expect(saveEvent).toHaveBeenCalledOnce())
    expect(saveEvent.mock.calls[0][0]).toMatchObject({
      name: "Evento híbrido", modality: "Híbrido", venue: "Auditório", city: "Fortaleza",
      capacity: 100, occupied: 0, price: 0,
      onlineUrl: "https://example.com",
      startDate: new Date("2027-05-01T10:00").toISOString(),
      endDate: new Date("2027-05-02T10:00").toISOString(),
    })
    expect(await screen.findByText("Programação de teste")).toBeTruthy()
  })

  it("não envia período invertido", async () => {
    renderForm()
    fireEvent.change(screen.getByLabelText("Nome do evento"), { target: { value: "Evento teste" } })
    fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "Descrição" } })
    fireEvent.change(screen.getByLabelText("Local presencial"), { target: { value: "Auditório" } })
    fireEvent.change(screen.getByLabelText("Data inicial"), { target: { value: "2027-05-02T10:00" } })
    fireEvent.change(screen.getByLabelText("Data final"), { target: { value: "2027-05-01T10:00" } })
    fireEvent.click(screen.getByRole("button", { name: "Salvar evento" }))
    expect(await screen.findByText("A data final deve ser posterior à data inicial.")).toBeTruthy()
    expect(saveEvent).not.toHaveBeenCalled()
  })
})
