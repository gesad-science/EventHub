// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { identityService } from "./identity"

const setMockUser = vi.hoisted(() => vi.fn())
vi.mock("@/services/mocks", () => ({ setMockUser }))

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })
const user = { id: "user-1", name: "Ana", email: "ana@example.com", roles: ["organizer"], orgId: "org-1" }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  sessionStorage.clear()
})

describe("identidade HTTP", () => {
  it("autentica, consulta o perfil e conecta o usuário às simulações", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ accessToken: "test-token" })).mockResolvedValueOnce(reply(user))
    vi.stubGlobal("fetch", fetch)
    const result = await identityService.login(user.email, "senha-segura")
    expect(result).toMatchObject({ id: user.id, role: "organizer", organizationIds: ["org-1"] })
    expect(sessionStorage.getItem("eventhub:access-token")).toBe("test-token")
    expect((fetch.mock.calls[1][1].headers as Headers).get("Authorization")).toBe(`Bearer test-token`)
    expect(setMockUser).toHaveBeenCalledWith(result)
    await identityService.logout()
    expect(sessionStorage.getItem("eventhub:access-token")).toBeNull()
    expect(setMockUser).toHaveBeenLastCalledWith(null)
  })

  it("remove token expirado e não oculta falhas do gateway", async () => {
    sessionStorage.setItem("eventhub:access-token", "expired")
    const fetch = vi.fn().mockResolvedValueOnce(reply({ detail: "Expirado" }, 401))
      .mockResolvedValueOnce(reply({ detail: "Indisponível" }, 503))
    vi.stubGlobal("fetch", fetch)
    await expect(identityService.getMe()).resolves.toBeNull()
    expect(sessionStorage.getItem("eventhub:access-token")).toBeNull()
    expect(setMockUser).toHaveBeenCalledWith(null)
    sessionStorage.setItem("eventhub:access-token", "another-token")
    await expect(identityService.getMe()).rejects.toMatchObject({ status: 503 })
    expect(sessionStorage.getItem("eventhub:access-token")).toBe("another-token")
  })

  it("cadastra organizador com nova organização e inicia sessão", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(user, 201))
      .mockResolvedValueOnce(reply({ accessToken: "test-token" }))
      .mockResolvedValueOnce(reply(user))
    vi.stubGlobal("fetch", fetch)
    const result = await identityService.register({
      name: user.name, email: user.email, password: "senha-segura",
      role: "organizer", organizationName: "Universidade Nova",
    })
    expect(fetch.mock.calls[0][0]).toBe("/auth/register/organizer")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      name: user.name, email: user.email, password: "senha-segura", organizationName: "Universidade Nova",
    })
    expect(result).toMatchObject({ role: "organizer", organizationIds: ["org-1"] })
  })

  it("mantém o cadastro de participante e indica quando o login posterior falha", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({}, 201))
      .mockResolvedValueOnce(reply({ detail: "Indisponível" }, 503))
    vi.stubGlobal("fetch", fetch)
    await expect(identityService.register({
      name: user.name, email: user.email, password: "senha-segura", role: "participant",
    })).rejects.toMatchObject({ code: "LOGIN_AFTER_REGISTRATION_FAILED" })
    expect(fetch.mock.calls[0][0]).toBe("/auth/register")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("role")
  })
})
