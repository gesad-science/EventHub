import { z } from "zod"

const envSchema = z.object({
  VITE_DATA_SOURCE: z.enum(["mock", "api"]).default("mock"),
  VITE_API_BASE_URL: z.union([z.literal(""), z.string().url()]).default(""),
  VITE_API_TIMEOUT: z.coerce.number().positive().default(10000),
  VITE_ENABLE_DEMO_CONTROLS: z
    .string()
    .default("true")
    .transform((value) => value === "true"),
  VITE_MOCK_LATENCY: z.coerce.number().min(0).default(400),
})

const parsed = envSchema.safeParse(import.meta.env)
if (!parsed.success)
  throw new Error(`Configuração inválida: ${parsed.error.message}`)

export const config = {
  dataSource: parsed.data.VITE_DATA_SOURCE,
  apiBaseUrl: parsed.data.VITE_API_BASE_URL,
  apiTimeout: parsed.data.VITE_API_TIMEOUT,
  enableDemoControls: parsed.data.VITE_ENABLE_DEMO_CONTROLS,
  mockLatency: parsed.data.VITE_MOCK_LATENCY,
} as const
