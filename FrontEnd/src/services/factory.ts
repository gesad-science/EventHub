import type { Services } from "@/services/contracts"
import { mockServices } from "@/services/mocks"
import { catalogService } from "@/services/http/catalog"
import { identityService } from "@/services/http/identity"
import { registrationService } from "@/services/http/registration"

export function createServices(): Services {
  return { ...mockServices, identity: identityService, catalog: catalogService, registration: registrationService }
}
