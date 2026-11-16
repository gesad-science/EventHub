// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ToastProvider } from "@/components/ui"
import { ServiceError } from "@/services/contracts"
import { OrganizerCertificatesPage } from "./organizer"
import { CertificatesPage } from "./participant"

const { listAll, listMine, issue, downloadImage, targets, participants, remove } = vi.hoisted(() => ({
  listAll: vi.fn(), listMine: vi.fn(), issue: vi.fn(), downloadImage: vi.fn(), targets: vi.fn(), participants: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("@/app/config/services", () => ({
  services: { certificate: { listAll, listMine, issue, downloadImage, targets, participants, remove } },
}))

const certificate = {
  id: "certificate-1", participantId: "participant-1", participantName: "Ana Souza",
  activityId: "activity-1", status: "available", code: "EH-ABCD-EFGH-JKM0",
  title: "Oficina acadêmica", issuedAt: "2026-11-12T15:00:00Z", created: true,
}
beforeEach(() => {
  targets.mockResolvedValue([
    { id: "event-1", eventId: "event-1", kind: "event", title: "Congresso" },
    { id: "activity-1", eventId: "event-1", kind: "activity", title: "Oficina" },
    { id: "event-2", eventId: "event-2", kind: "event", title: "Outro congresso" },
  ])
  participants.mockResolvedValue([{ id: "participant-1", name: "Ana Souza", email: "ana@example.com" }])
})
async function selectParticipant(activity = true) {
  await screen.findByRole("option", { name: "Congresso" })
  fireEvent.change(screen.getByLabelText("Evento"), { target: { value: "event-1" } })
  if (activity) fireEvent.change(screen.getByLabelText("Atividade (opcional)"), { target: { value: "activity-1" } })
  await screen.findByRole("option", { name: "Ana Souza — ana@example.com" })
  fireEvent.change(screen.getByLabelText("Participante"), { target: { value: "participant-1" } })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function show(page: "organizer" | "participant") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        {page === "organizer" ? <OrganizerCertificatesPage /> : <CertificatesPage />}
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe("certificados nas telas", () => {
  it("confirma remoção, atualiza a lista e permite emitir novamente", async () => {
    listAll.mockResolvedValueOnce([certificate]).mockResolvedValue([])
    remove.mockResolvedValue(undefined)
    issue.mockResolvedValue({ ...certificate, id: "certificate-2" })
    show("organizer")
    fireEvent.click(await screen.findByRole("button", { name: "Remover certificado" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Remover certificado" }))
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith("certificate-1", expect.anything()))
    await screen.findByText("Nenhum certificado emitido")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    await selectParticipant()
    fireEvent.click(screen.getByRole("button", { name: "Emitir" }))
    await waitFor(() => expect(issue).toHaveBeenCalledWith({ participantId: "participant-1", targetId: "activity-1" }))
  })

  it("mostra falha de remoção sem remover o cartão", async () => {
    listAll.mockResolvedValue([certificate])
    remove.mockRejectedValue(new Error("Não foi possível remover o certificado."))
    show("organizer")
    fireEvent.click(await screen.findByRole("button", { name: "Remover certificado" }))
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remoção" }))
    await screen.findByRole("alert")
    expect(screen.getByText("Oficina acadêmica")).toBeTruthy()
  })

  it("emite pela organização, atualiza a lista e apresenta o certificado", async () => {
    listAll.mockResolvedValueOnce([]).mockResolvedValue([certificate])
    issue.mockResolvedValue(certificate)
    show("organizer")
    await screen.findByText("Nenhum certificado emitido")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    await selectParticipant()
    expect(screen.queryAllByRole("textbox")).toHaveLength(0)
    fireEvent.click(screen.getByRole("button", { name: "Emitir" }))
    await waitFor(() => expect(issue).toHaveBeenCalledWith({
      participantId: "participant-1", targetId: "activity-1",
    }))
    expect(await screen.findByText("Oficina acadêmica")).toBeTruthy()
    expect(screen.getByText("Ana Souza")).toBeTruthy()
    expect(screen.queryByLabelText("Nome do participante")).toBeNull()
  })

  it("mostra a recusa de presença e mantém o formulário para correção", async () => {
    listAll.mockResolvedValue([])
    issue.mockRejectedValue(new ServiceError(
      "O participante não tem presença registrada.", "HTTP_409", 409,
    ))
    show("organizer")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    await selectParticipant()
    fireEvent.click(screen.getByRole("button", { name: "Emitir" }))
    expect(await screen.findByText("O participante não tem presença registrada.")).toBeTruthy()
    expect((screen.getByLabelText("Participante") as HTMLSelectElement).value).toBe("participant-1")
    expect(screen.queryByText("Certificado emitido")).toBeNull()
  })

  it("limpa participante ao trocar evento e informa ausência de usuários elegíveis", async () => {
    listAll.mockResolvedValue([])
    show("organizer")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    await selectParticipant(false)
    participants.mockResolvedValue([])
    fireEvent.change(screen.getByLabelText("Evento"), { target: { value: "event-2" } })
    await screen.findByText("Nenhum participante com inscrição confirmada e check-in neste destino.")
    expect((screen.getByLabelText("Participante") as HTMLSelectElement).value).toBe("")
    expect(screen.getByRole("button", { name: "Emitir" }).hasAttribute("disabled")).toBe(true)
    expect(participants).toHaveBeenLastCalledWith("event-2")
  })

  it("baixa o PNG emitido para o participante", async () => {
    listMine.mockResolvedValue([certificate])
    downloadImage.mockResolvedValue(new Blob(["PNG"], { type: "image/png" }))
    const createObjectURL = vi.fn().mockReturnValue("blob:certificate")
    const revokeObjectURL = vi.fn()
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    try {
      show("participant")
      fireEvent.click(await screen.findByRole("button", { name: "Baixar certificado" }))
      await waitFor(() => expect(downloadImage).toHaveBeenCalledWith("certificate-1"))
      await waitFor(() => expect(click).toHaveBeenCalledOnce())
      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:certificate")
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
