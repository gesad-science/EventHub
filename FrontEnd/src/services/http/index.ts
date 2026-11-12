import type { Services } from "@/services/contracts"
import { request } from "./client"
import { catalogService } from "./catalog"

// Adapters HTTP concentram os contratos propostos. Os comentários detalhados de
// responsabilidade, payload, respostas, erros e efeitos estão nas operações
// equivalentes do adapter mock e em docs/API_CONTRACTS.md.
export const httpServices: Services = {
  identity: {
    login: (email, password) =>
      request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      }),
    register: (input) =>
      request("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    getMe: () => request("/api/users/me"),
    updateMe: (input) =>
      request("/api/users/me", { method: "PUT", body: JSON.stringify(input) }),
    logout: () => request("/api/auth/logout", { method: "POST" }),
  },
  catalog: catalogService,
  registration: {
    create: (activityId, idempotencyKey) =>
      request("/api/registrations", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ activityId, idempotencyKey }),
      }),
    listMine: () => request("/api/registrations/me"),
    listAll: () => request("/api/registrations"),
    get: (id) => request(`/api/registrations/${id}`),
    cancel: (id) =>
      request(`/api/registrations/${id}/cancel`, { method: "POST" }),
  },
  payment: {
    create: (registrationId) =>
      request("/api/payments", {
        method: "POST",
        body: JSON.stringify({ registrationId }),
      }),
    resolve: (id) => request(`/api/payments/${id}`),
    listAll: () => request("/api/payments"),
    getByRegistration: (id) => request(`/api/registrations/${id}/payments`),
  },
  notification: {
    listMine: () => request("/api/notifications/me"),
    markRead: (id) =>
      request(`/api/notifications/${id}/read`, { method: "PATCH" }),
  },
  checkin: {
    register: (registrationId) =>
      request("/api/checkins", {
        method: "POST",
        body: JSON.stringify({ registrationId }),
      }),
  },
  certificate: {
    listMine: () => request("/api/certificates/me"),
    listAll: () => request("/api/certificates"),
    get: (id) => request(`/api/certificates/${id}`),
  },
  report: {
    overview: () => request("/api/reports/overview"),
    trend: () => request("/api/reports/registrations"),
  },
  demo: {
    async setScenario() {},
    getScenario: () => "normal",
    async reset() {},
  },
}
