// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ToastProvider } from "@/components/ui"
import { ServiceError } from "@/services/contracts"
import { OrganizerCertificatesPage } from "./organizer"
import { CertificatesPage } from "./participant"

const { listAll, listMine, issue, downloadImage } = vi.hoisted(() => ({
  listAll: vi.fn(), listMine: vi.fn(), issue: vi.fn(), downloadImage: vi.fn(),
}))
vi.mock("@/app/config/services", () => ({
  services: { certificate: { listAll, listMine, issue, downloadImage } },
}))

const certificate = {
  id: "certificate-1", participantId: "participant-1", participantName: "Ana Souza",
  activityId: "activity-1", status: "available", code: "EH-ABCD-EFGH-JKM0",
  title: "Oficina acadêmica", issuedAt: "2026-11-12T15:00:00Z",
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
  it("emite pela organização, atualiza a lista e apresenta o certificado", async () => {
    listAll.mockResolvedValueOnce([]).mockResolvedValue([certificate])
    issue.mockResolvedValue(certificate)
    show("organizer")
    await screen.findByText("Nenhum certificado emitido")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    fireEvent.change(screen.getByLabelText("ID do participante"), { target: { value: "participant-1" } })
    fireEvent.change(screen.getByLabelText("Nome do participante"), { target: { value: "Ana Souza" } })
    fireEvent.change(screen.getByLabelText("ID do evento ou atividade"), { target: { value: "activity-1" } })
    fireEvent.click(screen.getByRole("button", { name: "Emitir" }))
    await waitFor(() => expect(issue).toHaveBeenCalledWith({
      participantId: "participant-1", participantName: "Ana Souza", targetId: "activity-1",
    }))
    expect(await screen.findByText("Oficina acadêmica")).toBeTruthy()
    expect(screen.getByText("Ana Souza")).toBeTruthy()
    expect(screen.queryByLabelText("Nome do participante")).toBeNull()
  })

  it("mostra a recusa de presença/conclusão e mantém o formulário para correção", async () => {
    listAll.mockResolvedValue([])
    issue.mockRejectedValue(new ServiceError(
      "A atividade ainda não terminou. O participante não tem presença registrada.", "HTTP_409", 409,
    ))
    show("organizer")
    fireEvent.click(screen.getByRole("button", { name: "Emitir certificado" }))
    fireEvent.change(screen.getByLabelText("ID do participante"), { target: { value: "participant-1" } })
    fireEvent.change(screen.getByLabelText("Nome do participante"), { target: { value: "Ana Souza" } })
    fireEvent.change(screen.getByLabelText("ID do evento ou atividade"), { target: { value: "activity-1" } })
    fireEvent.click(screen.getByRole("button", { name: "Emitir" }))
    expect(await screen.findByText("A atividade ainda não terminou. O participante não tem presença registrada.")).toBeTruthy()
    expect((screen.getByLabelText("Nome do participante") as HTMLInputElement).value).toBe("Ana Souza")
    expect(screen.queryByText("Certificado emitido")).toBeNull()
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
