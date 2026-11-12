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
              Próximas atividades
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
    queryFn: () => services.catalog.getActivity(registration.activityId),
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
          {activity.data?.name || "Carregando atividade…"}
        </h3>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-[#788499]">
          <MapPin className="size-3" /> {activity.data?.location}
        </p>
      </div>
      <Badge status={registration.status} />
      {registration.status === "pending_payment" && (
        <Link to={`/app/pagamentos/${registration.id}`}>
          <Button className="w-full sm:w-auto">Pagar agora</Button>
        </Link>
      )}
      {actions &&
        ["confirmed", "pending_payment", "waitlisted"].includes(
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
  })
  const filtered = query.data?.filter(
    (item) => !status || item.status === status,
  )
  return (
    <>
      <PageHeader
        eyebrow="Minha jornada"
        title="Minhas inscrições"
        description="Consulte reservas, pagamentos, listas de espera e inscrições concluídas."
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
          <option value="waitlisted">Lista de espera</option>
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
  const navigate = useNavigate()
  const toast = useToast()
  const cache = useQueryClient()
  const registration = useQuery({
    queryKey: ["registration", registrationId],
    queryFn: () => services.registration.get(registrationId),
  })
  const activity = useQuery({
    queryKey: ["activity", registration.data?.activityId],
    enabled: !!registration.data,
    queryFn: () => services.catalog.getActivity(registration.data!.activityId),
  })
  const payment = useQuery({
    queryKey: ["payment", registrationId],
    queryFn: async () =>
      (await services.payment.getByRegistration(registrationId)) ||
      services.payment.create(registrationId),
  })
  const [remaining, setRemaining] = useState(15 * 60)
  useEffect(() => {
    const timer = setInterval(
      () => setRemaining((value) => Math.max(0, value - 1)),
      1000,
    )
    return () => clearInterval(timer)
  }, [])
  const resolve = useMutation({
    mutationFn: (status: "approved" | "declined" | "expired" | "pending") =>
      services.payment.resolve(payment.data!.id, status),
    onSuccess: (result) => {
      cache.invalidateQueries()
      toast(
        result.status === "approved"
          ? "Pagamento aprovado. Inscrição confirmada."
          : `Pagamento ${result.status}.`,
      )
      if (result.status !== "pending")
        setTimeout(() => navigate("/app/inscricoes"), 700)
    },
    onError: (error) => toast(error.message, "error"),
  })
  if (registration.isLoading || activity.isLoading || payment.isLoading)
    return <LoadingState />
  if (
    registration.error ||
    activity.error ||
    payment.error ||
    !activity.data ||
    !payment.data
  )
    return (
      <ErrorState
        error={registration.error || activity.error || payment.error}
      />
    )
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow="Pagamento simulado"
        title="Concluir reserva"
        description="Nenhum dado real de cartão será solicitado ou armazenado."
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card className="p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold">
              Ambiente demonstrativo
            </h2>
            <Badge status={payment.data.status} />
          </div>
          <div className="mt-5 rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm leading-6 text-blue-800">
            Escolha abaixo o resultado que o provedor de pagamento retornaria. A
            inscrição só será confirmada depois do estado{" "}
            <strong>aprovado</strong>.
          </div>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <Button
              disabled={resolve.isPending}
              onClick={() => resolve.mutate("approved")}
            >
              <CheckCircle2 className="size-4" /> Simular aprovação
            </Button>
            <Button
              variant="secondary"
              disabled={resolve.isPending}
              onClick={() => resolve.mutate("pending")}
            >
              Em processamento
            </Button>
            <Button
              variant="danger"
              disabled={resolve.isPending}
              onClick={() => resolve.mutate("declined")}
            >
              Simular recusa
            </Button>
            <Button
              variant="secondary"
              disabled={resolve.isPending}
              onClick={() => resolve.mutate("expired")}
            >
              Simular expiração
            </Button>
          </div>
          <button
            onClick={async () => {
              await services.demo.setScenario("service_unavailable")
              resolve.mutate("approved")
              setTimeout(() => services.demo.setScenario("normal"), 800)
            }}
            className="mt-5 text-xs font-semibold text-rose-600 underline"
          >
            Simular erro temporário de comunicação
          </button>
        </Card>
        <Card className="p-6">
          <p className="text-xs font-bold uppercase tracking-widest text-[#276EF1]">
            Resumo
          </p>
          <h3 className="mt-3 font-semibold leading-6">{activity.data.name}</h3>
          <p className="mt-2 text-xs text-[#7a8699]">
            Reserva #{registrationId}
          </p>
          <div className="my-5 h-px bg-[#e5e9f0]" />
          <p className="flex justify-between text-sm">
            <span>Valor</span>
            <strong>{money(activity.data.price)}</strong>
          </p>
          <p className="mt-4 flex justify-between text-sm">
            <span>Tempo restante</span>
            <strong className="text-amber-600">
              {String(Math.floor(remaining / 60)).padStart(2, "0")}:
              {String(remaining % 60).padStart(2, "0")}
            </strong>
          </p>
        </Card>
      </div>
    </div>
  )
}

export function CertificatesPage() {
  const query = useQuery({
    queryKey: ["certificates", "mine"],
    queryFn: services.certificate.listMine,
  })
  const toast = useToast()
  const download = async (id: string) => {
    try {
      const certificate = await services.certificate.get(id)
      const blob = new Blob(
        [
          `EVENTHUB\n\nCertificado demonstrativo\n\nParticipante elegível\nAtividade: ${certificate.activityId}\nEmissão: ${certificate.issuedAt}`,
        ],
        { type: "text/plain" },
      )
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `certificado-${id}.txt`
      a.click()
      URL.revokeObjectURL(url)
      toast("Certificado demonstrativo baixado")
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
        description="Certificados são liberados somente após conclusão e presença mínima."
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
                  <h3 className="font-semibold">Certificado de participação</h3>
                  <Badge status={certificate.status} />
                </div>
                <p className="mt-2 text-xs leading-5 text-[#748096]">
                  {certificate.reason ||
                    `Emitido em ${date(certificate.issuedAt!)}`}
                </p>
                {certificate.status === "available" && (
                  <Button
                    className="mt-4"
                    variant="secondary"
                    onClick={() => download(certificate.id)}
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
