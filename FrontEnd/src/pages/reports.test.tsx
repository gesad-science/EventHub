// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PropsWithChildren } from "react"
import { OrganizerDashboard, ReportsPage } from "./organizer"
import { reportService } from "@/services/http/report"

const { dashboard } = vi.hoisted(() => ({ dashboard: vi.fn() }))
vi.mock("@/app/config/services", () => ({ services: { report: { dashboard } } }))
vi.mock("recharts", () => {
  const Container = ({ children }: PropsWithChildren) => <div>{children}</div>
  const Empty = () => null
  return {
    ResponsiveContainer: Container, AreaChart: Container, BarChart: Container, PieChart: Container,
    Pie: Container, Area: Empty, Bar: Empty, CartesianGrid: Empty, Cell: Empty, Tooltip: Empty,
    XAxis: Empty, YAxis: Empty,
  }
})

const data = {
  overview: {
    totalEvents: 1, publishedEvents: 1, registrations: 3, confirmedRegistrations: 2,
    registeredUsers: 2, activityRegistrations: 1, occupancyRate: 40, capacity: 5,
    occupiedSeats: 2, reservedSeats: 1, availableSeats: 2, unlimitedEvents: 0,
    approvedPayments: 1, revenue: 25.5, grossRevenue: 25.5, refunds: 0, checkins: 1, attendanceRate: 50,
  },
  trend: [{ date: "2026-11-13", label: "13/11", registrations: 3, checkins: 1 }],
  targets: [{
    id: "event-1", eventId: "event-1", kind: "event", title: "Evento real", status: "PUBLISHED",
    startsAt: "2026-11-13T10:00:00Z", endsAt: "2026-11-14T10:00:00Z", active: true,
    capacity: 5, occupied: 2, reserved: 1, available: 2, registrations: 3,
    confirmedRegistrations: 2, waitlisted: 0, checkins: 1, occupancyRate: 40, attendanceRate: 50,
  }],
  payments: { confirmed: 1, pending: 0, declined: 0, refunded: 0 },
  generatedAt: "2026-11-13T10:00:00Z", lastProjectedAt: "2026-11-13T10:00:00Z",
  streamConnected: true, registrationsWithoutDate: 0, timezone: "UTC", periodDays: 30,
}

function show(page: "dashboard" | "reports") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter>
    {page === "dashboard" ? <OrganizerDashboard /> : <ReportsPage />}
  </MemoryRouter></QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks() })

describe("Reports real", () => {
  it("consulta contrato HTTP autenticado e valida o DTO", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(data)))
    vi.stubGlobal("fetch", fetch)
    expect(await reportService.dashboard()).toEqual(data)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/reports/dashboard")
  })

  it("dashboard mostra receita líquida, eventos reais e não usa mocks", async () => {
    dashboard.mockResolvedValue(data)
    show("dashboard")
    await screen.findByText("Receita líquida")
    expect(screen.getByText("Evento real")).toBeTruthy()
    expect(screen.getByText("40%")).toBeTruthy()
    expect(screen.queryByText("Receita simulada")).toBeNull()
    expect(screen.getByText("1 pagamentos confirmados")).toBeTruthy()
  })

  it("relatórios mostram vagas, presença, pagamentos reais e aviso de desconexão", async () => {
    dashboard.mockResolvedValue({ ...data, streamConnected: false })
    show("reports")
    await screen.findByText("Evento real (Evento)")
    expect(screen.getByText("2 ocupadas · 1 reservadas · 2 disponíveis")).toBeTruthy()
    expect(screen.getByText("1 presenças / 2 inscrições confirmadas · 0 na espera")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toContain("broker indisponível")
    expect(screen.queryByText("Arquiteturas distribuídas")).toBeNull()
    expect(screen.queryByText("62%")).toBeNull()
  })

  it("mostra erro da API explicitamente", async () => {
    dashboard.mockRejectedValue(new Error("Relatórios indisponíveis."))
    show("reports")
    await screen.findByText("Relatórios indisponíveis.")
  })

  it("atualiza a consulta a cada cinco segundos", async () => {
    vi.useFakeTimers()
    dashboard.mockResolvedValueOnce(data).mockResolvedValue({ ...data, overview: { ...data.overview, occupancyRate: 60 } })
    show("dashboard")
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByText("40%")).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(dashboard).toHaveBeenCalledTimes(2)
    expect(screen.getByText("60%")).toBeTruthy()
  })
})
