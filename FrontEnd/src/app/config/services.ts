import { config } from "./env"
import { createServices } from "@/services/factory"

export const services = createServices({
  mode: config.dataSource,
  baseUrl: config.apiBaseUrl,
})
