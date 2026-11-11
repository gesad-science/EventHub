import { config } from "@/app/config/env"
import { initialState } from "@/mocks/seed"
import type { Services } from "@/services/contracts"
import { ServiceError } from "@/services/contracts"
import type { DemoScenario, PaymentStatus, User } from "@/types/domain"

type State = typeof initialState
const STORAGE_KEY = "eventhub:mock:v1"
const cloneSeed = (): State => structuredClone(initialState)
let state: State = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "") as State
  } catch {
    return cloneSeed()
  }
})()
let currentUserId: string | null = localStorage.getItem("eventhub:user") || null
let scenario: DemoScenario = "normal"

const persist = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
const pause = async () => {
  if (scenario === "timeout") {
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(config.apiTimeout + 100, 1200)),
    )
    throw new ServiceError(
      "A solicitação excedeu o tempo limite. Tente novamente.",
      "TIMEOUT",
      504,
      true,
    )
  } else await new Promise((resolve) => setTimeout(resolve, config.mockLatency))
  if (scenario === "service_unavailable")
    throw new ServiceError(
      "Serviço temporariamente indisponível. Tente novamente.",
      "SERVICE_UNAVAILABLE",
      503,
      true,
    )
}
const user = () => state.users.find((item) => item.id === currentUserId)
const requireUser = () => {
  const found = user()
  if (!found)
    throw new ServiceError("Faça login para continuar.", "UNAUTHORIZED", 401)
  return found
}
const requireOrganizer = () => {
  const found = requireUser()
  if (found.role !== "organizer")
    throw new ServiceError("Acesso restrito a organizadores.", "FORBIDDEN", 403)
  return found
}
const id = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

const addNotification = (
  targetUserId: string,
  title: string,
  message: string,
  type: "registration" | "payment" | "event",
) => {
  if (scenario === "notification_failure") return
  state.notifications.unshift({
    id: id("note"),
    userId: targetUserId,
    title,
    message,
    type,
    read: false,
    createdAt: new Date().toISOString(),
  })
}

/**
 * MICROSSERVIÇO: Registration Service (RF05/RF06)
 * ENDPOINT: POST /api/registrations
 * Envia activityId e idempotencyKey; espera inscrição com status e possível expiração.
 * Pode retornar 401, 404, 409, 422 ou 503. O backend deve garantir atomicidade,
 * idempotência e capacidade sob concorrência. Uma reserva paga inicia integração
 * assíncrona com Payment/Notification, sem confirmação antecipada pelo frontend.
 */
const createRegistration: Services["registration"]["create"] = async (
  activityId,
  idempotencyKey,
) => {
  await pause()
  const participant = requireUser()
  const activity = state.activities.find((item) => item.id === activityId)
  if (!activity)
    throw new ServiceError("Atividade não encontrada.", "NOT_FOUND", 404)
  const existing = state.registrations.find(
    (item) =>
      item.participantId === participant.id &&
      item.activityId === activityId &&
      !["cancelled", "expired", "declined"].includes(item.status),
  )
  if (existing) return existing
  const waitlisted = activity.available <= 0
  if (waitlisted && !activity.waitlistEnabled)
    throw new ServiceError(
      "Não há vagas disponíveis.",
      "CAPACITY_CONFLICT",
      409,
    )
  const status = waitlisted
    ? "waitlisted"
    : activity.price > 0
      ? "pending_payment"
      : "confirmed"
  const registration = {
    id: id("reg"),
    participantId: participant.id,
    activityId,
    status,
    createdAt: new Date().toISOString(),
    expiresAt:
      status === "pending_payment"
        ? new Date(Date.now() + 15 * 60000).toISOString()
        : undefined,
  } as const
  state.registrations.unshift(registration)
  if (!waitlisted) activity.available -= 1
  addNotification(
    participant.id,
    status === "confirmed"
      ? "Inscrição confirmada"
      : status === "waitlisted"
        ? "Você entrou na lista de espera"
        : "Reserva criada",
    `Situação atual: ${status}.`,
    "registration",
  )
  void idempotencyKey
  persist()
  return registration
}

export const mockServices: Services = {
  identity: {
    /** Identity Service · POST /api/auth/login · envia credenciais e espera usuário + token; 401/429/503. Autorização final pertence ao backend. */
    async login(email) {
      await pause()
      const found =
        state.users.find((item) => item.email === email) ||
        state.users.find(
          (item) =>
            item.role ===
            (email.includes("organizador") ? "organizer" : "participant"),
        )
      if (!found)
        throw new ServiceError(
          "Credenciais inválidas.",
          "INVALID_CREDENTIALS",
          401,
        )
      currentUserId = found.id
      localStorage.setItem("eventhub:user", found.id)
      return found
    },
    /** Identity Service · POST /api/auth/register · cria participante; espera perfil, podendo retornar 409/422. O backend valida unicidade e senha. */
    async register(input) {
      await pause()
      if (state.users.some((item) => item.email === input.email))
        throw new ServiceError("E-mail já cadastrado.", "EMAIL_CONFLICT", 409)
      const created: User = {
        id: id("user"),
        name: input.name,
        email: input.email,
        role: "participant",
      }
      state.users.push(created)
      currentUserId = created.id
      localStorage.setItem("eventhub:user", created.id)
      persist()
      return created
    },
    /** Identity Service · GET /api/users/me · espera perfil autenticado; 401/503. */
    async getMe() {
      await pause()
      return user() || null
    },
    /** Identity Service · PUT /api/users/me · envia campos editáveis; espera perfil atualizado; 401/422/503. */
    async updateMe(input) {
      await pause()
      const found = requireUser()
      Object.assign(found, input, { id: found.id, role: found.role })
      persist()
      return found
    },
    /** Identity Service · POST /api/auth/logout · invalida sessão; falha não altera dados de domínio. */
    async logout() {
      currentUserId = null
      localStorage.removeItem("eventhub:user")
    },
  },
  catalog: {
    /** Catalog Service · GET /api/events · envia filtros e espera eventos publicados; 503/timeout. */
    async listEvents(query = "") {
      await pause()
      return state.events.filter((item) =>
        item.name.toLowerCase().includes(query.toLowerCase()),
      )
    },
    /** Catalog Service · GET /api/events/{id} · espera detalhes públicos; 404/503. */
    async getEvent(eventId) {
      await pause()
      const found = state.events.find((item) => item.id === eventId)
      if (!found)
        throw new ServiceError("Evento não encontrado.", "NOT_FOUND", 404)
      return found
    },
    /** Catalog Service · GET /api/activities/{id} · espera atividade e disponibilidade projetada; 404/503. A capacidade oficial é do Registration Service. */
    async getActivity(activityId) {
      await pause()
      const found = state.activities.find((item) => item.id === activityId)
      if (!found)
        throw new ServiceError("Atividade não encontrada.", "NOT_FOUND", 404)
      return found
    },
    /** Catalog Service · GET /api/events/{id}/activities · espera programação; 404/503. */
    async listActivities(eventId) {
      await pause()
      return state.activities.filter((item) => item.eventId === eventId)
    },
    /** Catalog Service · POST|PUT /api/events · envia dados do evento e espera recurso salvo; 401/403/422. Backend valida organização. */
    async saveEvent(input) {
      await pause()
      const organizer = requireOrganizer()
      const existing = input.id
        ? state.events.find((item) => item.id === input.id)
        : undefined
      if (
        existing &&
        !organizer.organizationIds?.includes(existing.organizationId)
      )
        throw new ServiceError("Evento de outra organização.", "FORBIDDEN", 403)
      const saved = existing || {
        id: id("event"),
        organizationId: organizer.organizationIds![0],
        status: "draft",
        cover: state.events[0].cover,
        description: "",
        category: "Tecnologia",
        modality: "Presencial",
        location: "",
        startDate: new Date().toISOString(),
        endDate: new Date().toISOString(),
        name: input.name,
      }
      Object.assign(saved, input)
      if (!existing) state.events.unshift(saved)
      persist()
      return saved
    },
    /** Catalog Service · POST /api/events/{id}/publish|cancel · espera evento atualizado; 403/409/422. Eventos emitidos podem notificar participantes. */
    async setEventStatus(eventId, status) {
      await pause()
      const organizer = requireOrganizer()
      const found = state.events.find((item) => item.id === eventId)
      if (!found)
        throw new ServiceError("Evento não encontrado.", "NOT_FOUND", 404)
      if (!organizer.organizationIds?.includes(found.organizationId))
        throw new ServiceError(
          "Sem permissão para este evento.",
          "FORBIDDEN",
          403,
        )
      found.status = status
      persist()
      return found
    },
    /** Catalog Service · POST|PUT /api/events/{id}/activities · envia programação/capacidade e espera atividade; 403/422. Registration mantém reservas. */
    async saveActivity(eventId, input) {
      await pause()
      requireOrganizer()
      const existing = input.id
        ? state.activities.find((item) => item.id === input.id)
        : undefined
      const saved = existing || {
        id: id("activity"),
        eventId,
        description: "",
        speaker: "",
        location: "",
        startsAt: new Date().toISOString(),
        endsAt: new Date().toISOString(),
        price: 0,
        capacity: 30,
        available: 30,
        waitlistEnabled: true,
        rules: [],
        name: input.name,
      }
      Object.assign(saved, input)
      if (!existing) state.activities.unshift(saved)
      persist()
      return saved
    },
  },
  registration: {
    create: createRegistration,
    /** Registration Service · GET /api/registrations/me · espera inscrições do token; 401/503. */
    async listMine() {
      await pause()
      const found = requireUser()
      return state.registrations.filter(
        (item) => item.participantId === found.id,
      )
    },
    /** Registration Service · GET /api/events/{id}/registrations · espera registros autorizados; 401/403/503. */
    async listAll() {
      await pause()
      requireOrganizer()
      return state.registrations
    },
    /** Registration Service · GET /api/registrations/{id} · espera registro próprio/autorizado; 401/403/404. */
    async get(registrationId) {
      await pause()
      const found = state.registrations.find(
        (item) => item.id === registrationId,
      )
      if (!found)
        throw new ServiceError("Inscrição não encontrada.", "NOT_FOUND", 404)
      return found
    },
    /** Registration Service · POST /api/registrations/{id}/cancel · espera estado cancelado; 409/422. Backend libera vaga e promove espera atomicamente. */
    async cancel(registrationId) {
      await pause()
      const participant = requireUser()
      const found = state.registrations.find(
        (item) =>
          item.id === registrationId && item.participantId === participant.id,
      )
      if (!found)
        throw new ServiceError("Inscrição não encontrada.", "NOT_FOUND", 404)
      if (found.status === "cancelled") return found
      if (["confirmed", "pending_payment"].includes(found.status)) {
        const activity = state.activities.find(
          (item) => item.id === found.activityId,
        )
        if (activity) activity.available += 1
      }
      found.status = "cancelled"
      addNotification(
        participant.id,
        "Inscrição cancelada",
        "Sua inscrição foi cancelada e a vaga foi liberada.",
        "registration",
      )
      persist()
      return found
    },
  },
  payment: {
    /** Payment Service · POST /api/payments · envia registrationId e espera pagamento pendente; 409/422/503. Não confirma inscrição por si só. */
    async create(registrationId) {
      await pause()
      requireUser()
      const existing = state.payments.find(
        (item) => item.registrationId === registrationId,
      )
      if (existing) return existing
      const registration = state.registrations.find(
        (item) => item.id === registrationId,
      )
      if (!registration)
        throw new ServiceError("Reserva não encontrada.", "NOT_FOUND", 404)
      const activity = state.activities.find(
        (item) => item.id === registration.activityId,
      )!
      const payment = {
        id: id("pay"),
        registrationId,
        amount: activity.price,
        status: "pending" as const,
        createdAt: new Date().toISOString(),
      }
      state.payments.unshift(payment)
      persist()
      return payment
    },
    /** Payment Service · GET /api/payments/{id} (demo simula webhook) · espera estado final; 409/503. Backend publica evento e Registration confirma ou libera reserva. */
    async resolve(paymentId, status: PaymentStatus) {
      await pause()
      const payment = state.payments.find((item) => item.id === paymentId)
      if (!payment)
        throw new ServiceError("Pagamento não encontrado.", "NOT_FOUND", 404)
      payment.status = status
      const registration = state.registrations.find(
        (item) => item.id === payment.registrationId,
      )!
      if (status === "approved") registration.status = "confirmed"
      if (status === "declined" || status === "expired") {
        registration.status = status
        const activity = state.activities.find(
          (item) => item.id === registration.activityId,
        )
        if (activity) activity.available += 1
      }
      addNotification(
        registration.participantId,
        status === "approved" ? "Pagamento aprovado" : "Pagamento atualizado",
        `O pagamento está ${status}.`,
        "payment",
      )
      persist()
      return payment
    },
    /** Payment Service · GET /api/payments · espera pagamentos autorizados; 403/503. */
    async listAll() {
      await pause()
      requireOrganizer()
      return state.payments
    },
    /** Payment Service · GET /api/registrations/{id}/payments · espera pagamento associado; 401/404/503. */
    async getByRegistration(registrationId) {
      await pause()
      return state.payments.find(
        (item) => item.registrationId === registrationId,
      )
    },
  },
  notification: {
    /** Notification Service · GET /api/notifications/me · espera comunicações do usuário; sua falha não reverte operações principais. */
    async listMine() {
      await pause()
      const found = requireUser()
      if (scenario === "notification_failure")
        throw new ServiceError(
          "Notificações indisponíveis. Suas operações continuam válidas.",
          "NOTIFICATION_UNAVAILABLE",
          503,
          true,
        )
      return state.notifications.filter((item) => item.userId === found.id)
    },
    /** Notification Service · PATCH /api/notifications/{id}/read · espera notificação atualizada; 404/503. */
    async markRead(notificationId) {
      await pause()
      const found = state.notifications.find(
        (item) => item.id === notificationId,
      )
      if (!found)
        throw new ServiceError("Notificação não encontrada.", "NOT_FOUND", 404)
      found.read = true
      persist()
      return found
    },
  },
  checkin: {
    /** Check-in Service · POST /api/checkins · envia registrationId e espera presença; 403/409/422. Backend impede duplicidade e valida elegibilidade. */
    async register(registrationId) {
      await pause()
      requireOrganizer()
      const found = state.registrations.find(
        (item) => item.id === registrationId,
      )
      if (!found)
        throw new ServiceError("Inscrição não encontrada.", "NOT_FOUND", 404)
      if (found.checkedIn)
        throw new ServiceError(
          "Check-in já registrado.",
          "DUPLICATE_CHECKIN",
          409,
        )
      if (found.status !== "confirmed")
        throw new ServiceError("Inscrição não elegível.", "NOT_ELIGIBLE", 422)
      found.checkedIn = true
      persist()
      return found
    },
  },
  certificate: {
    /** Certificates Service · GET /api/certificates/me · espera elegibilidade calculada; 401/503. Regras finais são do backend. */
    async listMine() {
      await pause()
      const found = requireUser()
      return state.certificates.filter(
        (item) => item.participantId === found.id,
      )
    },
    /** Certificates Service · GET /api/certificates · espera certificados autorizados; 403/503. */
    async listAll() {
      await pause()
      requireOrganizer()
      return state.certificates
    },
    /** Certificates Service · GET /api/certificates/{id} · espera documento elegível; 403/404/422. */
    async get(certificateId) {
      await pause()
      const found = state.certificates.find((item) => item.id === certificateId)
      if (!found)
        throw new ServiceError("Certificado não encontrado.", "NOT_FOUND", 404)
      if (found.status !== "available")
        throw new ServiceError(
          found.reason || "Certificado indisponível.",
          "NOT_ELIGIBLE",
          422,
        )
      return found
    },
  },
  report: {
    /** Reports Service · GET /api/reports/overview · espera indicadores agregados; 403/503. Sua falha não bloqueia operações. */
    async overview() {
      await pause()
      requireOrganizer()
      const confirmed = state.registrations.filter(
        (item) => item.status === "confirmed",
      )
      const approved = state.payments.filter(
        (item) => item.status === "approved",
      )
      const checkins = state.registrations.filter(
        (item) => item.checkedIn,
      ).length
      return {
        totalEvents: state.events.length,
        publishedEvents: state.events.filter(
          (item) => item.status === "published",
        ).length,
        registrations: state.registrations.length,
        occupancyRate: 76,
        approvedPayments: approved.length,
        revenue: approved.reduce((sum, item) => sum + item.amount, 0),
        checkins,
        attendanceRate: confirmed.length
          ? Math.round((checkins / confirmed.length) * 100)
          : 0,
      }
    },
    /** Reports Service · GET /api/reports/registrations · espera série temporal agregada; 403/503. */
    async trend() {
      await pause()
      requireOrganizer()
      return ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun"].map((label, index) => ({
        label,
        registrations: 42 + index * 18 + (index % 2) * 14,
        checkins: 28 + index * 13,
      }))
    },
  },
  demo: {
    async setScenario(value) {
      scenario = value
    },
    getScenario() {
      return scenario
    },
    async reset() {
      state = cloneSeed()
      scenario = "normal"
      persist()
    },
  },
}
