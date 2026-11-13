import { config } from "@/app/config/env"
import { ServiceError } from "@/services/contracts"

export async function requestResponse(path: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), config.apiTimeout)
  try {
    const headers = new Headers(init?.headers)
    if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json")
    const token = sessionStorage.getItem("eventhub:access-token")
    if (token) headers.set("Authorization", `Bearer ${token}`)
    const response = await fetch(`${config.apiBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers,
    })
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { detail?: unknown; errors?: unknown } | null
      const errors = Array.isArray(problem?.errors)
        ? problem.errors.flatMap((item: unknown) =>
            typeof item === "string" ? [item] :
            item && typeof item === "object" && "msg" in item && typeof item.msg === "string" ? [item.msg] : [],
          )
        : []
      const detail = typeof problem?.detail === "string" ? problem.detail : `A integração retornou HTTP ${response.status}.`
      throw new ServiceError(
        errors.length ? `${detail}: ${errors.join("; ")}` : detail,
        `HTTP_${response.status}`,
        response.status,
        response.status >= 500,
      )
    }
    return response
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(
      error instanceof DOMException && error.name === "AbortError"
        ? "Tempo limite excedido."
        : "Falha de comunicação com o gateway.",
      "NETWORK_ERROR",
      503,
      true,
    )
  } finally {
    window.clearTimeout(timeout)
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await requestResponse(path, init)
  return response.status === 204 ? undefined as T : response.json()
}

export async function requestBlob(path: string, init?: RequestInit): Promise<Blob> {
  return (await requestResponse(path, init)).blob()
}
