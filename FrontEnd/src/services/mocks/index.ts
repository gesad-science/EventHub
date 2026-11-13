import { config } from "@/app/config/env"
import type { Services } from "@/services/contracts"
import { ServiceError } from "@/services/contracts"
import type { DemoScenario, User } from "@/types/domain"

let currentUser: User | null = null
let scenario: DemoScenario = "normal"
export function setMockUser(user: User | null) { currentUser = user }
const organizer = () => {
  if (currentUser?.role !== "organizer") throw new ServiceError("Acesso restrito a organizadores.", "FORBIDDEN", 403)
}
const pause = async () => {
  await new Promise(resolve => setTimeout(resolve, config.mockLatency))
  if (scenario === "service_unavailable" || scenario === "timeout")
    throw new ServiceError("Simulação de indisponibilidade.", "DEMO_UNAVAILABLE", 503)
}
const unavailable = async (): Promise<never> => {
  throw new ServiceError("Funcionalidade ainda não implementada no backend.", "NOT_IMPLEMENTED", 501)
}

export const mockServices: Pick<Services, "payment" | "notification" | "certificate" | "demo"> = {
  payment: { async listAll() { organizer(); return [] } },
  notification: {
    async listMine() {
      await pause()
      if (scenario === "notification_failure") throw new ServiceError("Notificações indisponíveis.", "DEMO_UNAVAILABLE", 503)
      return []
    },
    markRead: unavailable,
  },
  certificate: { remove: unavailable, issue: unavailable, targets: unavailable, participants: unavailable, async listMine() { return [] }, async listAll() { organizer(); return [] }, get: unavailable, downloadImage: unavailable },
  demo: {
    async setScenario(value) { scenario = value },
    getScenario() { return scenario },
    async reset() { scenario = "normal" },
  },
}
