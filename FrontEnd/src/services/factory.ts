import type { Services } from "@/services/contracts"
import { httpServices } from "@/services/http"
import { mockServices } from "@/services/mocks"
import { catalogService } from "@/services/http/catalog"
import { identityService } from "@/services/http/identity"

export function createServices(options: {
  mode: "mock" | "api"
  baseUrl: string
}): Services {
  void options.baseUrl
  const otherServices = options.mode === "api" ? httpServices : mockServices
  return { ...otherServices, identity: identityService, catalog: catalogService }
}
