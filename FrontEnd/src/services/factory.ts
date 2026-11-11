import type { Services } from "@/services/contracts"
import { httpServices } from "@/services/http"
import { mockServices } from "@/services/mocks"

export function createServices(options: {
  mode: "mock" | "api"
  baseUrl: string
}): Services {
  void options.baseUrl
  return options.mode === "api" ? httpServices : mockServices
}
