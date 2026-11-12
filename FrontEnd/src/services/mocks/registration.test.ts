// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest"
import { catalogService } from "@/services/http/catalog"
import { mockServices, setMockUser } from "./index"

afterEach(async () => {
  await mockServices.demo.reset()
  setMockUser(null)
  vi.restoreAllMocks()
  localStorage.clear()
})

it("simula inscrição usando atividade real sem alterar suas vagas no catálogo", async () => {
  setMockUser({ id: "user-1", name: "Ana", email: "ana@example.com", role: "participant" })
  const activity = {
    id: "activity-1", eventId: "event-1", name: "Oficina", description: "", speaker: "",
    location: "", startsAt: "2027-01-01T10:00:00Z", endsAt: "2027-01-01T11:00:00Z",
    price: 0, capacity: null, available: null, waitlistEnabled: false, rules: [], registrationStatus: "OPEN",
  }
  const getActivity = vi.spyOn(catalogService, "getActivity").mockResolvedValue(activity)
  const registration = await mockServices.registration.create(activity.id, "key-1")
  expect(registration.status).toBe("confirmed")
  expect(await mockServices.registration.listMine()).toHaveLength(1)
  expect(getActivity).toHaveBeenCalledOnce()
  expect(activity.available).toBeNull()
  await mockServices.demo.reset()
  expect(await mockServices.registration.listMine()).toHaveLength(0)
})

it("restringe listagens e check-in simulados aos eventos da organização", async () => {
  setMockUser({ id: "participant", name: "Ana", email: "ana@example.com", role: "participant" })
  const activity = {
    id: "activity-1", eventId: "event-1", name: "Oficina", description: "", speaker: "",
    location: "", startsAt: "2027-01-01T10:00:00Z", endsAt: "2027-01-01T11:00:00Z",
    price: 0, capacity: null, available: null, waitlistEnabled: false, rules: [], registrationStatus: "OPEN",
  }
  vi.spyOn(catalogService, "getActivity").mockResolvedValue(activity)
  const registration = await mockServices.registration.create(activity.id, "key-1")
  setMockUser({ id: "organizer-2", name: "Bia", email: "bia@example.com", role: "organizer", organizationIds: ["org-2"] })
  const list = vi.spyOn(catalogService, "listManagedEvents").mockResolvedValue([])
  expect(await mockServices.registration.listAll()).toHaveLength(0)
  expect((await mockServices.report.overview()).registrations).toBe(0)
  await expect(mockServices.checkin.register(registration.id)).rejects.toMatchObject({ status: 404 })
  list.mockResolvedValue([{
    id: "event-1", organizationId: "org-1", name: "Evento", description: "", category: "",
    modality: "Online", location: "", startDate: activity.startsAt, endDate: activity.endsAt,
    status: "published", cover: "",
  }])
  expect(await mockServices.registration.listAll()).toHaveLength(1)
  expect((await mockServices.report.overview()).registrations).toBe(1)
  expect((await mockServices.checkin.register(registration.id)).checkedIn).toBe(true)
})
