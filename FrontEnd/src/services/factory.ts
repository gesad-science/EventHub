import type { Services } from "@/services/contracts"
import { mockServices } from "@/services/mocks"
import { catalogService } from "@/services/http/catalog"
import { identityService } from "@/services/http/identity"
import { registrationService } from "@/services/http/registration"
import { paymentService } from "@/services/http/payment"
import { certificateService } from "@/services/http/certificate"
import { checkinService } from "@/services/http/checkin"
import { reportService } from "@/services/http/report"
import { paymentService } from "@/services/http/payment"

export function createServices(): Services {
  return { ...mockServices, identity: identityService, catalog: catalogService, registration: registrationService, payment: paymentService, certificate: certificateService, checkin: checkinService, report: reportService }
}
