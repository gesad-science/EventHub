import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link, useParams } from "react-router"
import { services } from "@/app/config/services"
import { CertificateButton } from "@/components/certificate-button"
import { Badge, Button, Card, EmptyState, ErrorState, LoadingState, PageHeader, SearchInput } from "@/components/ui"

export function TargetCheckinPage() {
  const { targetId = "" } = useParams()
  const [search, setSearch] = useState("")
  const cache = useQueryClient()
  const key = ["checkins", targetId]
  const query = useQuery({
    queryKey: key, queryFn: () => services.checkin.list(targetId), refetchInterval: 1000,
  })
  const checkin = useMutation({
    mutationFn: services.checkin.register,
    onSuccess: () => { void cache.invalidateQueries({ queryKey: key }) },
  })
  const rows = query.data?.filter(item =>
    `${item.participantName} ${item.participantEmail}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    .sort((left, right) =>
      left.participantName.localeCompare(right.participantName, "pt-BR", { sensitivity: "base" }) ||
      left.participantEmail.localeCompare(right.participantEmail, "pt-BR") ||
      left.registrationId.localeCompare(right.registrationId))
  return (
    <>
      <PageHeader eyebrow="Participantes inscritos" title="Inscritos e check-in"
        description="Presenças de evento e atividade são independentes. O catálogo valida o período e o cancelamento antes de confirmar." />
      <Link to="/organizador/eventos" className="mb-4 inline-block text-sm text-[#276EF1]">Voltar aos eventos</Link>
      <SearchInput className="mb-5 max-w-md" placeholder="Buscar por nome ou e-mail…" value={search} onChange={event => setSearch(event.target.value)} />
      {checkin.error && <ErrorState error={checkin.error} />}
      {query.isLoading ? <LoadingState /> : query.error ? <ErrorState error={query.error} /> :
        !rows?.length ? <EmptyState title="Nenhum participante encontrado" description="As inscrições e os perfis são sincronizados pelo broker. Aguarde a confirmação das inscrições." /> : (
          <Card className="overflow-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-[#f7f9fc] text-xs text-[#748096]">
                <tr><th className="p-4">Nome</th><th>E-mail</th><th>Inscrição</th><th>Presença</th><th>Ações</th></tr>
              </thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.registrationId} className="border-t border-[#edf0f4]">
                    <td className="p-4 font-semibold">{item.participantName}</td>
                    <td>{item.participantEmail}</td>
                    <td><Badge status={item.status} /></td>
                    <td>
                      {item.checkinStatus === "confirmed" ? "Presença registrada" :
                        item.checkinStatus === "pending" ? "Validando check-in…" :
                          item.checkinStatus === "rejected" ? <span role="alert" className="text-rose-700">{item.reason || "Check-in recusado pelo catálogo."}</span> : "Não registrada"}
                    </td>
                    <td className="p-3">
                      <div className="flex items-start gap-3">
                        <Button className="shrink-0 whitespace-nowrap"
                          disabled={checkin.isPending || item.status !== "confirmed" || ["confirmed", "pending"].includes(item.checkinStatus)}
                          onClick={() => checkin.mutate(item.registrationId)}>
                          {item.checkinStatus === "confirmed" ? "Já registrado" : item.checkinStatus === "pending" ? "Validando…" : "Check-in"}
                        </Button>
                        <CertificateButton participantId={item.participantId} targetId={item.targetId}
                          enabled={item.status === "confirmed" && item.checkinStatus === "confirmed"} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
    </>
  )
}
