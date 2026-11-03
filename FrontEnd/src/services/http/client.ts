import { config } from "@/app/config/env"
import { ServiceError } from "@/services/contracts"

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), config.apiTimeout)
  try {
    const response = await fetch(`${config.apiBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...init?.headers },
      credentials: "include",
    })
    if (!response.ok)
      throw new ServiceError(
        "A integração retornou um erro.",
        `HTTP_${response.status}`,
        response.status,
        response.status >= 500,
      )
    return response.status === 204 ? undefined as T : response.json()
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
