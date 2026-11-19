// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ToastProvider } from "@/components/ui"
import { OrganizerRegistrationsPage } from "./organizer"

const { listAll, listManagedEvents, listManagedActivities, list } = vi.hoisted(() => ({
  listAll: vi.fn(), listManagedEvents: vi.fn(), listManagedActivities: vi.fn(), list: vi.fn(),
}))
vi.mock("@/app/config/services", () => ({
  services: {
    registration: { listAll },
    catalog: { listManagedEvents, listManagedActivities },
    checkin: { list },
  },
}))

const registration = {
  id: "registration-1", participantId: "participant-uuid", eventId: "event-uuid",
  activityId: null, kind: "event", status: "confirmed", price: 0,
  createdAt: "2027-01-01T10:00:00Z", checkedIn: false,
}

beforeEach(() => {
  listAll.mockResolvedValue([
    registration,
    { ...registration, id: "registration-2", activityId: "activity-uuid", kind: "activity" },
  ])
  listManagedEvents.mockResolvedValue([{ id: "event-uuid", name: "Congresso acadêmico" }])
  listManagedActivities.mockResolvedValue([{ id: "activity-uuid", name: "Oficina de arquitetura" }])
  list.mockResolvedValue([{ participantId: "participant-uuid", participantName: "Ana Souza" }])
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

function show(path = "/organizador/inscricoes") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/organizador/inscricoes" element={<OrganizerRegistrationsPage />} />
            <Route path="/organizador/eventos/:eventId/inscricoes" element={<OrganizerRegistrationsPage />} />
            <Route path="/eventos/event-uuid" element={<h1>Detalhes do congresso</h1>} />
            <Route path="/atividades/activity-uuid" element={<h1>Detalhes da oficina</h1>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return client
}

describe("inscrições do organizador", () => {
  it("mostra nomes reais no lugar dos IDs e consulta cada destino uma vez", async () => {
    show()
    expect(await screen.findAllByText("Ana Souza")).toHaveLength(2)
    expect(screen.getAllByRole("link", { name: "Congresso acadêmico" })).toHaveLength(2)
    expect(screen.getByRole("link", { name: "Oficina de arquitetura" }).getAttribute("href")).toBe("/atividades/activity-uuid")
    expect(screen.queryByText("participant-uuid")).toBeNull()
    expect(screen.queryByText("event-uuid")).toBeNull()
    expect(screen.queryByText("activity-uuid")).toBeNull()
    expect(listManagedEvents).toHaveBeenCalledTimes(1)
    expect(listManagedActivities).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenCalledWith("event-uuid")
    expect(list).toHaveBeenCalledWith("activity-uuid")
  })

  it.each([
    ["Congresso acadêmico", "Detalhes do congresso"],
    ["Oficina de arquitetura", "Detalhes da oficina"],
  ])("abre os detalhes ao clicar em %s", async (name, heading) => {
    show()
    fireEvent.click((await screen.findAllByRole("link", { name }))[0])
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy()
  })

  it("busca por participante, evento e atividade sem diferenciar maiúsculas", async () => {
    show()
    await screen.findAllByText("Ana Souza")
    const search = screen.getByPlaceholderText("Buscar por participante, evento ou atividade…")
    fireEvent.change(search, { target: { value: "ANA" } })
    expect(screen.getAllByText("Ana Souza")).toHaveLength(2)
    fireEvent.change(search, { target: { value: "CONGRESSO" } })
    expect(screen.getAllByText("Ana Souza")).toHaveLength(2)
    fireEvent.change(search, { target: { value: "oficina" } })
    const rows = within(screen.getByRole("table")).getAllByRole("row")
    expect(rows).toHaveLength(2)
    expect(rows[1].textContent).toContain("Oficina de arquitetura")
  })

  it("mantém o filtro de evento da rota", async () => {
    listAll.mockResolvedValue([registration, { ...registration, id: "other-registration", eventId: "other-event" }])
    show("/organizador/eventos/event-uuid/inscricoes")
    await screen.findByText("Ana Souza")
    expect(screen.queryByText("other-registration")).toBeNull()
  })

  it("reutiliza nomes em cache ao atualizar o status das inscrições", async () => {
    const client = show()
    await screen.findAllByText("Ana Souza")
    listAll.mockResolvedValue([{ ...registration, status: "cancelled" }])

    await act(() => client.refetchQueries({ queryKey: ["registrations", "all"] }))

    expect(await screen.findByText("Cancelada")).toBeTruthy()
    expect(listAll).toHaveBeenCalledTimes(2)
    expect(listManagedEvents).toHaveBeenCalledTimes(1)
    expect(listManagedActivities).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it("limita consultas simultâneas de participantes a quatro destinos", async () => {
    listAll.mockResolvedValue(Array.from({ length: 5 }, (_, index) => ({
      ...registration, id: `registration-${index}`, eventId: `event-${index}`,
    })))
    const releases: Array<() => void> = []
    list.mockImplementation(() => new Promise(resolve => {
      releases.push(() => resolve([{ participantId: "participant-uuid", participantName: "Ana Souza" }]))
    }))
    show()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(4))
    await act(async () => { releases.slice(0, 4).forEach(release => release()) })
    await waitFor(() => expect(list).toHaveBeenCalledTimes(5))
    await act(async () => { releases[4]() })
    expect(await screen.findAllByText("Ana Souza")).toHaveLength(5)
  })

  it("mostra sincronização pendente sem expor o UUID do participante", async () => {
    list.mockResolvedValue([])
    show()
    expect(await screen.findAllByText("Nome aguardando sincronização")).toHaveLength(2)
    expect(screen.queryByText("participant-uuid")).toBeNull()
  })

  it.each([
    [listManagedEvents, "Catálogo indisponível"],
    [list, "Check-in indisponível"],
  ])("exibe erros de consulta dos nomes em vez de mostrar IDs como sucesso (%#)", async (request, message) => {
    request.mockRejectedValue(new Error(message))
    show()
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.queryByRole("table")).toBeNull()
  })
})
