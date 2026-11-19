import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { writeFileSync } from "node:fs"
import { test as base, expect, type APIRequestContext } from "@playwright/test"

const context = process.env.E2E_KUBE_CONTEXT ?? "eventhub"
const namespace = "eventhub"
const gateway = process.env.E2E_GATEWAY_URL ?? "http://127.0.0.1:8080"
const breakerSettings = ["PAYMENT_BREAKER_VOLUME", "PAYMENT_BREAKER_RESET_MS"]
type Env = { name: string; value?: string; valueFrom?: object }
type Deployment = {
  spec: { replicas: number; template: { spec: { containers: { name: string; env: Env[] }[] } } }
}

function kubectl(...args: string[]) {
  return execFileSync("kubectl", ["--context", context, "-n", namespace, ...args], {
    encoding: "utf8", timeout: 190_000, stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

function deployment(name: string): Deployment {
  return JSON.parse(kubectl("get", "deployment", name, "-o", "json"))
}

function scale(name: string, replicas: number) {
  kubectl("scale", `deployment/${name}`, `--replicas=${replicas}`)
  if (replicas > 0) kubectl("rollout", "status", `deployment/${name}`, "--timeout=180s")
  else kubectl("wait", "--for=delete", "pod", "-l", `app=${name}`, "--timeout=120s")
}

function configureRegistration(replicas: number, container: string, env: object[]) {
  kubectl("patch", "deployment", "registration", "--type=strategic", "-p", JSON.stringify({
    spec: { replicas, template: { spec: { containers: [{ name: container, env }] } } },
  }))
  kubectl("rollout", "status", "deployment/registration", "--timeout=180s")
}

function seats(eventId: string): { reserved: number; occupied: number } {
  // Query parameters, not string interpolation, select only this run's event.
  return JSON.parse(kubectl("exec", "deploy/registration", "--", "node", "-e", `
    const { PrismaClient } = require('@prisma/client');
    const db = new PrismaClient();
    db.$queryRawUnsafe('SELECT reserved, occupied FROM snapshots WHERE id = $1::uuid', process.argv[1])
      .then(rows => { if (rows.length !== 1) throw Error('Snapshot ausente'); console.log(JSON.stringify(rows[0])); })
      .catch(error => { console.error(error); process.exitCode = 1; })
      .finally(() => db.$disconnect());
  `, eventId))
}

const test = base.extend<{ cluster: { paymentReplicas: number } }>({
  cluster: [async ({}, use, testInfo) => {
    const registration = deployment("registration")
    const payment = deployment("payment")
    expect(registration.spec.replicas, "Registration precisa estar ativo").toBeGreaterThan(0)
    expect(payment.spec.replicas, "Payment precisa estar ativo").toBeGreaterThan(0)
    const container = registration.spec.template.spec.containers[0]
    const originalEnv = breakerSettings.map(name =>
      container.env.find(entry => entry.name === name) ?? { name, $patch: "delete" })
    writeFileSync(testInfo.outputPath("cluster-recovery.json"), JSON.stringify({
      context, namespace, registrationReplicas: registration.spec.replicas,
      paymentReplicas: payment.spec.replicas, container: container.name, env: originalEnv,
    }, null, 2))
    try {
      configureRegistration(1, container.name, [
        { name: "PAYMENT_BREAKER_VOLUME", value: "5" },
        { name: "PAYMENT_BREAKER_RESET_MS", value: "60000" },
      ])
      await use({ paymentReplicas: payment.spec.replicas })
    } finally {
      const failures = []
      // Try both restorations even when one fails.
      try { scale("payment", payment.spec.replicas) } catch (error) { failures.push(error) }
      try {
        configureRegistration(registration.spec.replicas, container.name, originalEnv)
      } catch (error) { failures.push(error) }
      if (failures.length) throw new Error(
        `Falha ao restaurar cluster; consulte cluster-recovery.json: ${failures.map(String).join("; ")}`)
    }
  }, { timeout: 420_000 }],
})

async function json(api: APIRequestContext, method: string, path: string, status: number, data?: object, token?: string) {
  const response = await api.fetch(gateway + path, {
    method, data, headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  expect(response.status(), `${method} ${path}`).toBe(status)
  return response.json()
}

test("circuit breaker real: falha na UI, compensacao, bloqueio e recuperacao com pagamento", async ({
  page, request, cluster,
}, testInfo) => {
  test.setTimeout(300_000)
  const run = randomUUID()
  const password = "e2e-breaker-password"
  const email = `e2e-breaker-${run}@example.com`
  let eventId: string | undefined
  let organizer: string | undefined
  const breakerState = async () => (await json(request, "GET", "/health/registration", 200)).paymentBreaker
  try {
    await test.step("Preparar evento pago e entrar como participante pela UI", async () => {
      await expect.poll(breakerState).toBe("closed")
      await json(request, "GET", "/health/fake-provider", 200)
      organizer = (await json(request, "POST", "/auth/login", 200, {
        email: "organizer@eventhub.local", password: "eventhub-demo",
      })).accessToken
      await json(request, "POST", "/auth/register", 201, { email, password, name: "E2E Circuit Breaker" })
      const event = await json(request, "POST", "/api/v1/events", 201, {
        title: `Circuit breaker E2E ${run}`, description: "Teste automatizado de resiliencia",
        modality: "ONLINE", online_url: "https://example.com", capacity: 1, seats_taken: 0, price: 12.5,
        starts_at: new Date(Date.now() + 86400000).toISOString(),
        ends_at: new Date(Date.now() + 172800000).toISOString(),
      }, organizer)
      eventId = event.id
      await json(request, "POST", `/api/v1/events/${eventId}/publish`, 200, undefined, organizer)
      await expect.poll(async () => {
        const response = await request.patch(`${gateway}/api/v1/registrations/events/${eventId}/seats`, {
          headers: { Authorization: `Bearer ${organizer}` }, data: { capacity: 1, occupied: 0 },
        })
        return response.status()
      }).toBe(200)
      await page.goto(`/login?redirect=/eventos/${eventId}`)
      await page.getByRole("textbox", { name: "E-mail", exact: true }).fill(email)
      await page.getByRole("textbox", { name: "Senha", exact: true }).fill(password)
      await page.getByRole("main").getByRole("button", { name: "Entrar", exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`))
      await expect(page.getByRole("button", { name: "Inscrever-se no evento", exact: true })).toBeEnabled()
    })

    const token = await page.evaluate(() => sessionStorage.getItem("eventhub:access-token"))
    expect(token).toBeTruthy()
    const mine = async (): Promise<{ id: string; status: string; eventId: string }[]> =>
      json(request, "GET", "/api/v1/registrations/me", 200, undefined, token!)
    const attempt = async () => {
      const responsePromise = page.waitForResponse(response =>
        response.request().method() === "POST" && response.url().endsWith("/api/v1/registrations"))
      await page.getByRole("button", { name: "Inscrever-se no evento", exact: true }).click()
      const response = await responsePromise
      expect(response.status()).toBe(503)
      expect(response.headers()["content-type"]).toContain("application/problem+json")
      expect((await response.json()).detail).toContain("A vaga foi liberada")
      await expect(page.getByText("Pagamentos indisponíveis no momento. A vaga foi liberada; tente novamente.", {
        exact: true,
      }).first()).toBeVisible()
      expect(seats(eventId!)).toEqual({ reserved: 0, occupied: 0 })
    }

    await test.step("Parar Payment: cinco inscricoes retornam 503 sem vazar a unica vaga", async () => {
      scale("payment", 0)
      for (let i = 0; i < 5; i++) {
        await attempt()
        expect(await breakerState()).toBe(i < 4 ? "closed" : "open")
      }
      const failed = (await mine()).filter(row => row.eventId === eventId)
      expect(failed).toHaveLength(5)
      expect(failed.every(row => row.status === "declined")).toBe(true)
    })

    await test.step("Restaurar Payment: circuito aberto ainda rejeita sem chamar o servico", async () => {
      scale("payment", cluster.paymentReplicas)
      await expect.poll(async () => (await request.get(`${gateway}/health/payment`)).status()).toBe(200)
      expect(await breakerState()).toBe("open")
      await attempt()
      expect(await breakerState()).toBe("open")
      const failed = (await mine()).filter(row => row.eventId === eventId)
      expect(failed).toHaveLength(6)
      expect(failed.every(row => row.status === "declined")).toBe(true)
      const logs = kubectl("logs", "deploy/registration", "--since=3m")
      expect(failed.some(row =>
        logs.includes(`Cobrança da inscrição ${row.id} não criada: Breaker is open`))).toBe(true)
      expect(await json(request, "GET", "/payments", 200, undefined, token!)).toEqual([])
    })

    await test.step("Aguardar half_open e reservar a vaga com uma sondagem real bem-sucedida", async () => {
      await expect.poll(breakerState, { timeout: 75_000, intervals: [500] }).toBe("half_open")
      const responsePromise = page.waitForResponse(response =>
        response.request().method() === "POST" && response.url().endsWith("/api/v1/registrations"))
      await page.getByRole("button", { name: "Inscrever-se no evento", exact: true }).click()
      const response = await responsePromise
      expect(response.status()).toBe(202)
      const registration = await response.json()
      expect(registration.checkoutUrl).toBeTruthy()
      expect(await breakerState()).toBe("closed")
      expect(seats(eventId!)).toEqual({ reserved: 1, occupied: 0 })
      await expect(page).toHaveURL(new RegExp(`/app/pagamentos/${registration.id}$`))
    })

    await test.step("Pagar no Fake Provider e confirmar inscricao via webhook e RabbitMQ", async () => {
      await page.getByRole("button", { name: "Pagar agora", exact: true }).click()
      await page.getByRole("textbox", { name: "Número do cartão" }).fill("4242 4242 4242 4242")
      await page.getByRole("button", { name: "Pagar", exact: true }).click()
      await page.getByRole("link", { name: "Voltar para o EventHub" }).click()
      await expect(page.getByRole("heading", { name: "Minhas inscrições", exact: true })).toBeVisible()
      await expect.poll(async () => (await mine()).filter(row =>
        row.eventId === eventId && row.status === "confirmed").length).toBe(1)
      await expect(page.locator("span").filter({ hasText: /^Confirmada$/ })).toBeVisible()
      expect(seats(eventId!)).toEqual({ reserved: 0, occupied: 1 })
      const payments = await json(request, "GET", "/payments", 200, undefined, token!)
      expect(payments).toHaveLength(1)
      expect(payments[0].status).toBe("CONFIRMED")
      expect(payments[0].amountCents).toBe(1250)
      await testInfo.attach("resultado", {
        body: JSON.stringify({ eventId, failedAttempts: 6, confirmed: 1,
          transitions: ["closed", "open", "half_open", "closed"], amountCents: 1250 }),
        contentType: "application/json",
      })
    })
  } finally {
    if (eventId && organizer) {
      await json(request, "POST", `/api/v1/events/${eventId}/cancel`, 200,
        { reason: "Fim do E2E circuit breaker" }, organizer)
    }
  }
})

test.skip(process.env.EVENTHUB_E2E_ALLOW_DISRUPTION !== "1",
  "Interrompe pagamentos reais: execute pela tarefa dedicada do VS Code ou defina EVENTHUB_E2E_ALLOW_DISRUPTION=1")
