// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { mockServices } from "."

describe("adapter mock do EventHub", () => {
  beforeEach(async () => {
    await mockServices.demo.reset()
    await mockServices.identity.login("joao@exemplo.com", "demo123")
  })

  it("confirma imediatamente uma atividade gratuita e reduz disponibilidade", async () => {
    const before = await mockServices.catalog.getActivity("activity-4")
    const available = before.available
    const registration = await mockServices.registration.create(
      "activity-4",
      "free-test",
    )
    const after = await mockServices.catalog.getActivity("activity-4")
    expect(registration.status).toBe("confirmed")
    expect(after.available).toBe(available - 1)
  })

  it("mantém atividade paga pendente até aprovação do pagamento", async () => {
    const registration = await mockServices.registration.create(
      "activity-6",
      "paid-test",
    )
    expect(registration.status).toBe("pending_payment")
    const payment = await mockServices.payment.create(registration.id)
    expect((await mockServices.registration.get(registration.id)).status).toBe(
      "pending_payment",
    )
    await mockServices.payment.resolve(payment.id, "approved")
    expect((await mockServices.registration.get(registration.id)).status).toBe(
      "confirmed",
    )
  })

  it("libera a vaga quando o pagamento é recusado", async () => {
    const activity = await mockServices.catalog.getActivity("activity-6")
    const before = activity.available
    const registration = await mockServices.registration.create(
      "activity-6",
      "decline-test",
    )
    const payment = await mockServices.payment.create(registration.id)
    await mockServices.payment.resolve(payment.id, "declined")
    expect(
      (await mockServices.catalog.getActivity("activity-6")).available,
    ).toBe(before)
    expect((await mockServices.registration.get(registration.id)).status).toBe(
      "declined",
    )
  })

  it("impede check-in duplicado", async () => {
    await mockServices.identity.login("organizador@eventhub.com", "demo123")
    await mockServices.checkin.register("reg-4")
    await expect(mockServices.checkin.register("reg-4")).rejects.toMatchObject({
      code: "DUPLICATE_CHECKIN",
    })
  })

  it("coloca o participante na lista de espera quando a atividade está lotada", async () => {
    const registration = await mockServices.registration.create(
      "activity-7",
      "waitlist-test",
    )
    expect(registration.status).toBe("waitlisted")
    expect(
      (await mockServices.catalog.getActivity("activity-7")).available,
    ).toBe(0)
  })

  it("cancela a inscrição e devolve a vaga", async () => {
    const activity = await mockServices.catalog.getActivity("activity-4")
    const before = activity.available
    const registration = await mockServices.registration.create(
      "activity-4",
      "cancel-test",
    )
    await mockServices.registration.cancel(registration.id)
    expect(
      (await mockServices.catalog.getActivity("activity-4")).available,
    ).toBe(before)
    expect((await mockServices.registration.get(registration.id)).status).toBe(
      "cancelled",
    )
  })

  it("preserva uma inscrição quando notificações falham", async () => {
    await mockServices.demo.setScenario("notification_failure")
    const registration = await mockServices.registration.create(
      "activity-4",
      "notification-test",
    )
    expect(registration.status).toBe("confirmed")
    await expect(mockServices.notification.listMine()).rejects.toMatchObject({
      code: "NOTIFICATION_UNAVAILABLE",
    })
  })

  it("bloqueia certificado não elegível", async () => {
    await mockServices.identity.login("participante@eventhub.com", "demo123")
    await expect(mockServices.certificate.get("cert-3")).rejects.toMatchObject({
      code: "NOT_ELIGIBLE",
    })
  })

  it("bloqueia edição de evento de outra organização", async () => {
    await mockServices.identity.login("organizador@eventhub.com", "demo123")
    await expect(
      mockServices.catalog.saveEvent({
        id: "event-2",
        name: "Evento indevido",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("representa timeout como falha transitória", async () => {
    await mockServices.demo.setScenario("timeout")
    await expect(mockServices.catalog.listEvents()).rejects.toMatchObject({
      code: "TIMEOUT",
      retryable: true,
    })
  })
})
