// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { certificateService } from "./certificate"

const certificate = {
  id: "cert-id", code: "EH-ABCD-EFGH-JKM0", status: "available",
  participantId: "participant-id", participantName: "Ana Souza",
  kind: "activity", targetId: "activity-id", eventId: "event-id", activityId: "activity-id",
  organizationId: "org-id", title: "Oficina", eventTitle: "Congresso",
  issuedAt: "2026-11-12T15:00:00Z", imageUrl: "/api/v1/certificates/cert-id/image",
  validationUrl: "/api/v1/public/certificates/validate/EH-ABCD-EFGH-JKM0", imageSha256: "abc",
}
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe("certificados HTTP", () => {
  it("distingue emissão nova de certificado já existente pelo status HTTP", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(certificate, 201))
      .mockResolvedValueOnce(reply(certificate, 200))
    vi.stubGlobal("fetch", fetch)
    const input = { participantId: "participant-id", targetId: "activity-id" }
    expect((await certificateService.issue(input)).created).toBe(true)
    expect((await certificateService.issue(input)).created).toBe(false)
  })
  it("remove pela API real e propaga recusa de autorização", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(reply({ detail: "Certificado não encontrado." }, 404))
    vi.stubGlobal("fetch", fetch)
    await certificateService.remove("cert-id")
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/certificates/cert-id")
    expect(fetch.mock.calls[0][1].method).toBe("DELETE")
    await expect(certificateService.remove("missing")).rejects.toMatchObject({ status: 404 })
  })

  it("emite pela API real e apresenta os motivos de inelegibilidade", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply(certificate, 201))
      .mockResolvedValueOnce(reply({
        detail: "Participante não elegível para o certificado.",
        errors: ["A atividade ainda não terminou.", "O participante não tem presença registrada."],
      }, 409))
    vi.stubGlobal("fetch", fetch)
    const input = { participantId: "participant-id", targetId: "activity-id" }
    expect((await certificateService.issue(input)).code).toBe(certificate.code)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/certificates")
    expect(fetch.mock.calls[0][1].method).toBe("POST")
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(input)
    await expect(certificateService.issue(input)).rejects.toMatchObject({
      status: 409,
      message: "Participante não elegível para o certificado.: A atividade ainda não terminou.; O participante não tem presença registrada.",
    })

  })

  it("consulta eventos e usuários inscritos com presença para os dropdowns", async () => {
    const target = { id: "event-1", eventId: "event-1", kind: "event", title: "Congresso", endsAt: "2026-11-12T15:00:00Z", status: "PUBLISHED" }
    const person = { id: "participant-1", name: "Ana", email: "ana@example.com" }
    const fetch = vi.fn().mockResolvedValueOnce(reply([target])).mockResolvedValueOnce(reply([person]))
    vi.stubGlobal("fetch", fetch)
    expect(await certificateService.targets()).toEqual([target])
    expect(await certificateService.participants("event-1")).toEqual([person])
    expect(fetch.mock.calls.map(call => call[0])).toEqual([
      "/api/v1/certificates/targets", "/api/v1/certificates/targets/event-1/participants",
    ])
  })

  it("lista os certificados do participante com token e converte o DTO", async () => {
    sessionStorage.setItem("eventhub:access-token", "token-teste")
    const fetch = vi.fn().mockResolvedValue(reply([certificate]))
    vi.stubGlobal("fetch", fetch)
    const [item] = await certificateService.listMine()
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/certificates/me")
    expect(fetch.mock.calls[0][1].headers.get("Authorization")).toBe(["Bearer", "token-teste"].join(" "))
    expect(item).toEqual({
      id: "cert-id", code: "EH-ABCD-EFGH-JKM0", status: "available", participantId: "participant-id",
      participantName: "Ana Souza", activityId: "activity-id", title: "Oficina",
      eventTitle: "Congresso", issuedAt: "2026-11-12T15:00:00Z",
    })
  })

  it("usa o evento como alvo em certificados de evento e lista os da organização", async () => {
    const fetch = vi.fn().mockResolvedValue(reply([{
      ...certificate, kind: "event", targetId: "event-id", activityId: null, eventTitle: null,
    }]))
    vi.stubGlobal("fetch", fetch)
    const [item] = await certificateService.listAll()
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/certificates/managed")
    expect(item.activityId).toBe("event-id")
    expect(item.eventTitle).toBeUndefined()
  })

  it("baixa a imagem PNG e propaga erros problem+json", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(png, { status: 200, headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(reply({ detail: "Certificado não encontrado." }, 404))
    vi.stubGlobal("fetch", fetch)
    const blob = await certificateService.downloadImage("cert-id")
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/certificates/cert-id/image")
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png)
    await expect(certificateService.get("missing")).rejects.toMatchObject({
      message: "Certificado não encontrado.", status: 404,
    })
  })
})
