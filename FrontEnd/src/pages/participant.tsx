import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Bell,
  Calendar,
  CheckCircle2,
  Download,
  FileCheck2,
  MapPin,
  TicketCheck,
  UserRound,
  WalletCards,
} from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import { Link, useNavigate, useParams } from "react-router"
import { services } from "@/app/config/services"
import { useSession } from "@/app/providers"
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
  useToast,
} from "@/components/ui"

const date = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(value))
const money = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    value,
  )

export function ParticipantDashboard() {
  const { user } = useSession()
  const registrations = useQuery({
    queryKey: ["registrations", "mine"],
    queryFn: services.registration.listMine,
  })
  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: services.notification.listMine,
  })
  const certificates = useQuery({
    queryKey: ["certificates", "mine"],
    queryFn: services.certificate.listMine,
  })
  const cards = [
    [
      TicketCheck,
      registrations.data?.filter((item) => item.status === "confirmed")
        .length || 0,
      "Inscrições confirmadas",
      "bg-blue-50 text-blue-600",
    ],
    [
      WalletCards,
      registrations.data?.filter((item) => item.status === "pending_payment")
        .length || 0,
      "Pagamentos pendentes",
      "bg-amber-50 text-amber-600",
    ],
    [
      FileCheck2,
      certificates.data?.filter((item) => item.status === "available").length ||
        0,
      "Certificados disponíveis",
      "bg-emerald-50 text-emerald-600",
    ],
    [
      Bell,
      notifications.data?.filter((item) => !item.read).length || 0,
      "Notificações não lidas",
      "bg-violet-50 text-violet-600",
    ],
  ] as const
  return (
    <>
      <PageHeader
        eyebrow="Área do participante"
        title={`Olá, ${user?.name.split(" ")[0] || ""}`}
        description="Acompanhe os próximos passos da sua jornada no EventHub."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([Icon, value, label, color]) => (
          <Card key={label} className="p-5">
            <span
              className={`grid size-10 place-items-center rounded-xl ${color}`}
            >
              <Icon className="size-5" />
            </span>
            <strong className="mt-4 block text-3xl tracking-tight">
              {value}
            </strong>
            <span className="text-xs text-[#738095]">{label}</span>
          </Card>
        ))}
      </div>
      <div className="mt-8 grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Card className="p-6">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="font-display text-xl font-bold">
              Próximos eventos e atividades
            </h2>
            <Link
              to="/app/inscricoes"
              className="text-xs font-semibold text-[#276EF1]"
            >
              Ver todas
            </Link>
          </div>
          {registrations.isLoading ? (
            <LoadingState />
          ) : registrations.data?.length ? (
            <div className="space-y-3">
              {registrations.data.slice(0, 3).map((registration) => (
                <RegistrationRow
                  key={registration.id}
                  registration={registration}
                />
              ))}
            </div>
          ) : (
            <EmptyState title="Você ainda não possui inscrições" />
          )}
        </Card>
        <Card className="p-6">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="font-display text-xl font-bold">Atualizações</h2>
            <Link
              to="/app/notificacoes"
              className="text-xs font-semibold text-[#276EF1]"
            >
              Central
            </Link>
          </div>
          {notifications.error ? (
            <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-700">
              As notificações estão indisponíveis, mas suas inscrições continuam
              válidas.
            </p>
          ) : (
            notifications.data?.slice(0, 3).map((note) => (
              <div
                key={note.id}
                className="border-b border-[#edf0f4] py-3 last:border-0"
              >
                <p className="text-sm font-semibold">{note.title}</p>
                <p className="mt-1 text-xs leading-5 text-[#758196]">
                  {note.message}
                </p>
              </div>
            ))
          )}
        </Card>
      </div>
    </>
  )
}

function RegistrationRow({
  registration,
  actions = false,
}: {
  registration: Awaited<ReturnType<typeof services.registration.listMine>>[number]
  actions?: boolean
}) {
  const activity = useQuery({
    queryKey: ["activity", registration.activityId],
    enabled: !!registration.activityId,
    queryFn: () => services.catalog.getActivity(registration.activityId!),
  })
  const event = useQuery({
    queryKey: ["event", registration.eventId],
    queryFn: () => services.catalog.getEvent(registration.eventId),
  })
  const cache = useQueryClient()
  const toast = useToast()
  const cancel = useMutation({
    mutationFn: () => services.registration.cancel(registration.id),
    onSuccess: () => {
      cache.invalidateQueries()
      toast("Inscrição cancelada e vaga liberada")
    },
    onError: (error) => toast(error.message, "error"),
  })
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-[#e7eaf0] p-4 sm:flex-row sm:items-center">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#edf3ff] text-[#276EF1]">
        <Calendar className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-sm font-semibold">
          {registration.kind === "event" ? (
            <Link
              to={`/eventos/${registration.eventId}`}
              className="text-[#276EF1] underline-offset-4 hover:underline focus-visible:underline"
            >
              {event.data?.name || `Evento ${registration.eventId}`}
            </Link>
          ) : registration.activityId ? (
            <Link
              to={`/atividades/${registration.activityId}`}
              className="text-[#276EF1] underline-offset-4 hover:underline focus-visible:underline"
            >
              {activity.data?.name || `Atividade ${registration.activityId}`}
            </Link>
          ) : "Atividade indisponível"}
        </h3>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-[#788499]">
          <MapPin className="size-3" /> {registration.kind === "event" ? event.data?.location : activity.data?.location}
        </p>
      </div>
      <Badge status={registration.status} />
      {registration.status === "pending_payment" && (
        <Link to={`/app/pagamentos/${registration.id}`}>
          <Button className="w-full sm:w-auto">Ver pendência</Button>
        </Link>
      )}
      {actions &&
        ["confirmed", "pending_payment", "pending_catalog", "waitlisted"].includes(
          registration.status,
        ) && (
          <Button
            variant="danger"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Cancelar
          </Button>
        )}
    </div>
  )
}

export function RegistrationsPage() {
  const [status, setStatus] = useState("")
  const query = useQuery({
    queryKey: ["registrations", "mine"],
    queryFn: services.registration.listMine,
    refetchInterval: 3000,
  })
  const filtered = query.data?.filter(
    (item) => !status || item.status === status,
  )
  return (
    <>
      <PageHeader
        eyebrow="Minha jornada"
        title="Minhas inscrições"
        description="Consulte inscrições em eventos e atividades, reservas pendentes e cancelamentos."
        action={
          <Link to="/eventos">
            <Button>Explorar eventos</Button>
          </Link>
        }
      />
      <div className="mb-5 flex justify-end">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todos os status</option>
          <option value="confirmed">Confirmada</option>
          <option value="pending_payment">Pagamento pendente</option>
          <option value="pending_catalog">Confirmando</option>
          <option value="waitlisted">Lista de espera</option>
          <option value="expired">Expirada</option>
          <option value="cancelled">Cancelada</option>
        </Select>
      </div>
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : filtered?.length ? (
        <Card className="space-y-3 p-5">
          {filtered.map((registration) => (
            <RegistrationRow
              key={registration.id}
              registration={registration}
              actions
            />
          ))}
        </Card>
      ) : (
        <EmptyState />
      )}
    </>
  )
}

export function CheckoutPage() {
  const { registrationId = "" } = useParams()
  const registration = useQuery({
    queryKey: ["registration", registrationId],
    queryFn: () => services.registration.get(registrationId),
    refetchInterval: 3000,
  })
  if (registration.isLoading) return <LoadingState />
  if (registration.error || !registration.data) return <ErrorState error={registration.error} />
  const { status, checkoutUrl, price } = registration.data
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow="Pagamento"
        title={status === "pending_payment" ? "Inscrição aguardando pagamento" : "Situação do pagamento"}
        description="O pagamento é feito na página do provedor. A confirmação chega pelo Payment e atualiza esta tela."
      />
      <Card className="p-6">
        <Badge status={status} />
        <p className="mt-4">Valor desta inscrição: {money(price)}.</p>
        {status === "pending_payment" && (checkoutUrl ? (
          <a href={checkoutUrl}><Button className="mt-5">Pagar agora</Button></a>
        ) : (
          <p className="mt-4 text-sm">{price > 0 ? "Gerando o link de pagamento…" : "Aguardando o pagamento da inscrição no evento."}</p>
        ))}
        {status === "pending_catalog" && <p className="mt-4 text-sm">Pagamento aprovado. Confirmando a inscrição.</p>}
        {status === "declined" && <p className="mt-4 text-sm">Pagamento recusado ou indisponível. A vaga foi liberada.</p>}
        <p className="mt-4 text-sm">A inscrição no evento e nas atividades pagas exige pagamentos separados.
          Uma atividade gratuita também aguarda a confirmação do evento quando ele é pago.</p>
        <p className="mt-4 text-sm">Reservas pendentes expiram após 15 minutos e liberam as vagas.</p>
        <Link to="/app/inscricoes"><Button variant="secondary" className="mt-5">Minhas inscrições</Button></Link>
      </Card>
    </div>
  )
}

export function CertificatesPage() {
  const query = useQuery({
    queryKey: ["certificates", "mine"],
    queryFn: services.certificate.listMine,
  })
  const toast = useToast()
  const download = async (id: string, code?: string) => {
    try {
      const blob = await services.certificate.downloadImage(id)
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `certificado-${code ?? id}.png`
      a.click()
      URL.revokeObjectURL(url)
      toast("Certificado baixado")
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "Certificado indisponível.",
        "error",
      )
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="Conquistas"
        title="Meus certificados"
        description="Certificados são emitidos pela organização com inscrição confirmada e presença registrada, mesmo antes do término."
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {query.data?.map((certificate) => (
            <Card key={certificate.id} className="flex items-start gap-4 p-6">
              <span
                className={`grid size-12 shrink-0 place-items-center rounded-xl ${
                  certificate.status === "available"
                    ? "bg-emerald-50 text-emerald-600"
                    : "bg-slate-100 text-slate-500"
                }`}
              >
                <FileCheck2 />
              </span>
              <div className="flex-1">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-semibold">{certificate.title ?? "Certificado de participação"}</h3>
                  <Badge status={certificate.status} />
                </div>
                <p className="mt-2 text-xs leading-5 text-[#748096]">
                  {certificate.reason ||
                    `Emitido em ${date(certificate.issuedAt!)}`}
                  {certificate.eventTitle && <><br />Evento: {certificate.eventTitle}</>}
                  {certificate.code && <><br />Código de autenticação: <span className="font-mono">{certificate.code}</span></>}
                </p>
                {certificate.status === "available" && (
                  <Button
                    className="mt-4"
                    variant="secondary"
                    onClick={() => download(certificate.id, certificate.code)}
                  >
                    <Download className="size-4" /> Baixar certificado
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}

export function NotificationsPage() {
  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: services.notification.listMine,
  })
  const cache = useQueryClient()
  const toast = useToast()
  const read = useMutation({
    mutationFn: services.notification.markRead,
    onSuccess: () => {
      cache.invalidateQueries({ queryKey: ["notifications"] })
      toast("Notificação marcada como lida")
    },
  })
  return (
    <>
      <PageHeader
        eyebrow="Central de mensagens"
        title="Notificações"
        description="Atualizações de inscrições, pagamentos e eventos em um só lugar."
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : query.data?.length ? (
        <Card className="divide-y divide-[#e8ebf0]">
          {query.data.map((note) => (
            <button
              key={note.id}
              onClick={() => !note.read && read.mutate(note.id)}
              className={`flex w-full gap-4 p-5 text-left hover:bg-[#f9faff] ${
                !note.read ? "bg-blue-50/40" : ""
              }`}
            >
              <span
                className={`mt-2 size-2 shrink-0 rounded-full ${
                  note.read ? "bg-slate-300" : "bg-[#276EF1]"
                }`}
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">{note.title}</h3>
                  <Badge>{note.type}</Badge>
                </div>
                <p className="mt-1 text-sm leading-6 text-[#6d798e]">
                  {note.message}
                </p>
                <p className="mt-2 text-xs text-[#9aa4b5]">
                  {date(note.createdAt)}
                </p>
              </div>
            </button>
          ))}
        </Card>
      ) : (
        <EmptyState />
      )}
    </>
  )
}

export function ProfilePage() {
  const { user, refresh } = useSession()
  const toast = useToast()
  const [loading, setLoading] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    const data = new FormData(event.currentTarget)
    try {
      await services.identity.updateMe({
        name: String(data.get("name")),
        phone: String(data.get("phone")),
        institution: String(data.get("institution")),
      })
      await refresh()
      toast("Perfil atualizado com sucesso")
    } catch (error) {
      toast(error instanceof Error ? error.message : "Erro ao salvar.", "error")
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <PageHeader
        eyebrow="Conta"
        title="Meu perfil"
        description="Mantenha seus dados atualizados para inscrições e certificados."
      />
      <Card className="max-w-3xl p-6 sm:p-8">
        <div className="mb-7 flex items-center gap-4">
          <span className="grid size-16 place-items-center rounded-2xl bg-[#eaf1ff] text-xl font-bold text-[#276EF1]">
            {user?.name
              .split(" ")
              .map((part) => part[0])
              .slice(0, 2)
              .join("")}
          </span>
          <div>
            <h2 className="font-display text-xl font-bold">{user?.name}</h2>
            <p className="text-sm text-[#758196]">{user?.email}</p>
          </div>
        </div>
        <form onSubmit={submit} className="grid gap-5 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Nome completo
            <Input name="name" defaultValue={user?.name} required />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            E-mail
            <Input value={user?.email || ""} disabled />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Telefone
            <Input name="phone" defaultValue={user?.phone} />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Instituição
            <Input name="institution" defaultValue={user?.institution} />
          </label>
          <div className="sm:col-span-2">
            <Button disabled={loading}>
              {loading ? "Salvando…" : "Salvar alterações"}
            </Button>
          </div>
        </form>
      </Card>
    </>
  )
}
