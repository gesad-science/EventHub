import { z } from "zod"
import type { IdentityService } from "@/services/contracts"
import { ServiceError } from "@/services/contracts"
import type { User } from "@/types/domain"
import { request } from "./client"
import { setMockUser } from "@/services/mocks"

const userSchema = z.object({
  id: z.string(), name: z.string(), email: z.string(),
  roles: z.array(z.string()), orgId: z.string().nullable(),
})

function mapUser(raw: unknown): User {
  const user = userSchema.parse(raw)
  return {
    id: user.id, name: user.name, email: user.email,
    role: user.roles.some((role) => role === "organizer" || role === "staff") ? "organizer" : "participant",
    organizationIds: user.orgId ? [user.orgId] : [],
  }
}

async function me(): Promise<User> {
  const user = mapUser(await request("/auth/me"))
  setMockUser(user)
  return user
}

export const identityService: IdentityService = {
  async login(email, password) {
    const response = z.object({ accessToken: z.string() }).parse(await request("/auth/login", {
      method: "POST", body: JSON.stringify({ email, password }),
    }))
    sessionStorage.setItem("eventhub:access-token", response.accessToken)
    try { return await me() } catch (error) {
      sessionStorage.removeItem("eventhub:access-token")
      throw error
    }
  },
  async register(input) {
    const { role, ...account } = input
    await request(role === "organizer" ? "/auth/register/organizer" : "/auth/register", {
      method: "POST", body: JSON.stringify(account),
    })
    try {
      return await this.login(input.email, input.password)
    } catch (error) {
      throw new ServiceError(
        `Conta criada, mas não foi possível entrar automaticamente. Tente fazer login. ${error instanceof Error ? error.message : ""}`,
        "LOGIN_AFTER_REGISTRATION_FAILED", 503, true,
      )
    }
  },
  async getMe() {
    if (!sessionStorage.getItem("eventhub:access-token")) return null
    try { return await me() } catch (error) {
      if (error instanceof ServiceError && error.status === 401) {
        sessionStorage.removeItem("eventhub:access-token")
        setMockUser(null)
        return null
      }
      throw error
    }
  },
  async logout() {
    sessionStorage.removeItem("eventhub:access-token")
    setMockUser(null)
  },
  async updateMe() {
    throw new ServiceError("A edição de perfil ainda não está disponível no Identity.", "NOT_IMPLEMENTED", 501)
  },
}
