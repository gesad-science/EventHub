import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import {
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  Edit3,
  Eye,
  Plus,
  Search,
  TicketCheck,
  TrendingUp,
  UserCheck,
  Users,
} from "lucide-react"
import { useState, type FormEvent } from "react"
import { Link, useNavigate, useParams } from "react-router"
import { services } from "@/app/config/services"
import type { Event } from "@/types/domain"
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  PageHeader,
  SearchInput,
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
const chartTooltip = {
  contentStyle: {
    borderRadius: 12,
    border: "1px solid #e1e6ef",
    fontSize: 12,
    boxShadow: "0 8px 24px rgba(24,39,75,.08)",
  },
}

export function OrganizerDashboard() {
  const metrics = useQuery({
    queryKey: ["reports", "overview"],
    queryFn: services.report.overview,
  })
  const trend = useQuery({
    queryKey: ["reports", "trend"],
    queryFn: services.report.trend,
  })
  const events = useQuery({
    queryKey: ["events"],
    queryFn: () => services.catalog.listEvents(),
  })
  const cards = metrics.data
    ? [
        [
          CalendarDays,
          metrics.data.totalEvents,
          "Total de eventos",
          "+2 neste semestre",
          "bg-blue-50 text-blue-600",
        ],
        [
          TicketCheck,
          metrics.data.registrations,
          "Inscrições",
          "+18% no período",
          "bg-violet-50 text-violet-600",
        ],
        [
          TrendingUp,
          `${metrics.data.occupancyRate}%`,
          "Taxa de ocupação",
          "+4,2 p.p.",
          "bg-emerald-50 text-emerald-600",
        ],
        [
          CircleDollarSign,
          money(metrics.data.revenue),
          "Receita simulada",
          `${metrics.data.approvedPayments} pagamentos`,
          "bg-amber-50 text-amber-600",
        ],
      ] as const
    : []
  if (metrics.isLoading) return <LoadingState />
  if (metrics.error) return <ErrorState error={metrics.error} />
  return (
    <>
      <PageHeader
        eyebrow="Visão operacional"
        title="Dashboard"
        description="Indicadores consolidados da organização e dos eventos publicados."
        action={
          <div className="flex gap-2">
            <Select>
              <option>Últimos 6 meses</option>
              <option>Este mês</option>
            </Select>
            <Link to="/organizador/eventos/novo">
              <Button>
                <Plus className="size-4" /> Novo evento
              </Button>
            </Link>
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([Icon, value, label, helper, color]) => (
          <Card key={label} className="p-5">
            <div className="flex items-start justify-between">
              <span
                className={`grid size-10 place-items-center rounded-xl ${color}`}
              >
                <Icon className="size-5" />
              </span>
              <span className="text-[10px] font-semibold text-emerald-600">
                {helper}
              </span>
            </div>
            <strong className="mt-4 block text-2xl tracking-tight">
              {value}
            </strong>
            <span className="text-xs text-[#748096]">{label}</span>
          </Card>
        ))}
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card className="p-6">
          <div className="mb-5">
            <h2 className="font-display text-lg font-bold">
              Inscrições e comparecimento
            </h2>
            <p className="text-xs text-[#8190a4]">
              Evolução no período selecionado
            </p>
          </div>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend.data}>
                <defs>
                  <linearGradient id="blue" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#276EF1" stopOpacity=".3" />
                    <stop offset="100%" stopColor="#276EF1" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#edf0f5" vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                />
                <YAxis tickLine={false} axisLine={false} fontSize={11} />
                <Tooltip {...chartTooltip} />
                <Area
                  type="monotone"
                  dataKey="registrations"
                  stroke="#276EF1"
                  strokeWidth={2.5}
                  fill="url(#blue)"
                />
                <Area
                  type="monotone"
                  dataKey="checkins"
                  stroke="#13a477"
                  strokeWidth={2}
                  fill="transparent"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-6">
          <h2 className="font-display text-lg font-bold">Operação atual</h2>
          <div className="mt-5 space-y-5">
            {[
              [
                "Eventos publicados",
                metrics.data?.publishedEvents,
                metrics.data?.totalEvents,
              ],
              [
                "Presença confirmada",
                metrics.data?.checkins,
                metrics.data?.registrations,
              ],
              ["Comparecimento", metrics.data?.attendanceRate, 100],
            ].map(([label, value, total]) => (
              <div key={String(label)}>
                <div className="mb-2 flex justify-between text-xs">
                  <span className="text-[#6e7a8f]">{label}</span>
                  <strong>
                    {value}
                    {label === "Comparecimento" ? "%" : ` / ${total}`}
                  </strong>
                </div>
                <div className="h-2 rounded-full bg-[#edf0f5]">
                  <div
                    className="h-2 rounded-full bg-[#276EF1]"
                    style={{
                      width: `${Math.min(100, (Number(value) / Number(total)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
      <Card className="mt-6 overflow-hidden">
        <div className="flex items-center justify-between p-6">
          <h2 className="font-display text-lg font-bold">Eventos recentes</h2>
          <Link
            className="text-xs font-semibold text-[#276EF1]"
            to="/organizador/eventos"
          >
            Ver gestão completa
          </Link>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[650px] text-left text-sm">
            <thead className="bg-[#f7f9fc] text-xs text-[#748096]">
              <tr>
                <th className="px-6 py-3">Evento</th>
                <th>Período</th>
                <th>Status</th>
                <th>Modalidade</th>
              </tr>
            </thead>
            <tbody>
              {events.data?.slice(0, 4).map((event) => (
                <tr className="border-t border-[#edf0f4]" key={event.id}>
                  <td className="px-6 py-4 font-semibold">{event.name}</td>
                  <td>{date(event.startDate)}</td>
                  <td>
                    <Badge status={event.status} />
                  </td>
                  <td>{event.modality}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}

export function ManageEventsPage() {
  const query = useQuery({
    queryKey: ["events"],
    queryFn: () => services.catalog.listEvents(),
  })
  const cache = useQueryClient()
  const toast = useToast()
  const [search, setSearch] = useState("")
  const status = useMutation({
    mutationFn: ({ id, status }: { id: string; status: Event["status"] }) =>
      services.catalog.setEventStatus(id, status),
    onSuccess: () => {
      cache.invalidateQueries({ queryKey: ["events"] })
      toast("Status do evento atualizado")
    },
    onError: (error) => toast(error.message, "error"),
  })
  const filtered = query.data?.filter((item) =>
    item.name.toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <>
      <PageHeader
        eyebrow="Catálogo administrativo"
        title="Gerenciar eventos"
        description="Crie, edite, publique e acompanhe os eventos da sua organização."
        action={
          <Link to="/organizador/eventos/novo">
            <Button>
              <Plus className="size-4" /> Novo evento
            </Button>
          </Link>
        }
      />
      <Card className="mb-5 p-4">
        <SearchInput
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar evento…"
        />
      </Card>
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        <Card className="overflow-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="bg-[#f7f9fc] text-xs text-[#748096]">
              <tr>
                <th className="px-6 py-3">Evento</th>
                <th>Período</th>
                <th>Status</th>
                <th>Modalidade</th>
                <th className="text-right pr-6">Ações</th>
              </tr>
            </thead>
            <tbody>
              {filtered?.map((event) => (
                <tr key={event.id} className="border-t border-[#edf0f4]">
                  <td className="px-6 py-4">
                    <strong className="block">{event.name}</strong>
                    <small className="text-[#8290a4]">
                      {event.category} · {event.location}
                    </small>
                  </td>
                  <td>
                    {date(event.startDate)} — {date(event.endDate)}
                  </td>
                  <td>
                    <Badge status={event.status} />
                  </td>
                  <td>{event.modality}</td>
                  <td>
                    <div className="flex justify-end gap-1 pr-5">
                      <Link to={`/eventos/${event.id}`}>
                        <Button variant="ghost" title="Visualizar">
                          <Eye className="size-4" />
                        </Button>
                      </Link>
                      <Link to={`/organizador/eventos/${event.id}/editar`}>
                        <Button variant="ghost" title="Editar">
                          <Edit3 className="size-4" />
                        </Button>
                      </Link>
                      <Link to={`/organizador/eventos/${event.id}/atividades`}>
                        <Button variant="ghost" title="Atividades">
                          <CalendarDays className="size-4" />
                        </Button>
                      </Link>
                      {event.status === "draft" ? (
                        <Button
                          disabled={status.isPending}
                          onClick={() =>
                            status.mutate({ id: event.id, status: "published" })
                          }
                        >
                          Publicar
                        </Button>
                      ) : event.status === "published" ? (
                        <Button
                          variant="danger"
                          disabled={status.isPending}
                          onClick={() =>
                            status.mutate({ id: event.id, status: "cancelled" })
                          }
                        >
                          Cancelar
                        </Button>
                      ) : null}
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

export function EventFormPage() {
  const { eventId } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const query = useQuery({
    queryKey: ["event", eventId],
    enabled: !!eventId,
    queryFn: () => services.catalog.getEvent(eventId!),
  })
  const save = useMutation({
    mutationFn: services.catalog.saveEvent,
    onSuccess: (event) => {
      toast(eventId ? "Evento atualizado" : "Evento criado como rascunho")
      navigate(`/organizador/eventos/${event.id}/atividades`)
    },
    onError: (error) => toast(error.message, "error"),
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    save.mutate({
      id: eventId,
      name: String(data.get("name")),
      description: String(data.get("description")),
      category: String(data.get("category")),
      modality: String(data.get("modality")) as Event["modality"],
      location: String(data.get("location")),
      startDate: new Date(String(data.get("startDate"))).toISOString(),
      endDate: new Date(String(data.get("endDate"))).toISOString(),
    })
  }
  if (eventId && query.isLoading) return <LoadingState />
  const event = query.data
  return (
    <>
      <PageHeader
        eyebrow="Gestão de eventos"
        title={eventId ? "Editar evento" : "Novo evento"}
        description="Informações públicas e configurações gerais do evento."
      />
      <Card className="max-w-4xl p-6 sm:p-8">
        <form onSubmit={submit} className="grid gap-5 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Nome do evento
            <Input name="name" defaultValue={event?.name} required />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Descrição
            <textarea
              name="description"
              defaultValue={event?.description}
              required
              className="min-h-28 rounded-xl border border-[#d8deea] p-3 text-sm outline-none focus:border-[#276EF1]"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Categoria
            <Select
              name="category"
              defaultValue={event?.category || "Tecnologia"}
            >
              <option>Tecnologia</option>
              <option>Pesquisa</option>
              <option>Design</option>
              <option>Negócios</option>
            </Select>
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Modalidade
            <Select
              name="modality"
              defaultValue={event?.modality || "Presencial"}
            >
              <option>Presencial</option>
              <option>Online</option>
              <option>Híbrido</option>
            </Select>
          </label>
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Local
            <Input name="location" defaultValue={event?.location} required />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Data inicial
            <Input
              type="date"
              name="startDate"
              defaultValue={event?.startDate.slice(0, 10) || "2026-06-12"}
              required
            />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Data final
            <Input
              type="date"
              name="endDate"
              defaultValue={event?.endDate.slice(0, 10) || "2026-06-14"}
              required
            />
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <Button disabled={save.isPending}>
              {save.isPending ? "Salvando…" : "Salvar evento"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => navigate(-1)}
            >
              Cancelar
            </Button>
          </div>
        </form>
      </Card>
    </>
  )
}

export function ManageActivitiesPage() {
  const { eventId = "" } = useParams()
  const [open, setOpen] = useState(false)
  const cache = useQueryClient()
  const toast = useToast()
  const event = useQuery({
    queryKey: ["event", eventId],
    queryFn: () => services.catalog.getEvent(eventId),
  })
  const query = useQuery({
    queryKey: ["activities", eventId],
    queryFn: () => services.catalog.listActivities(eventId),
  })
  const save = useMutation({
    mutationFn: (input: Parameters<typeof services.catalog.saveActivity>[1]) =>
      services.catalog.saveActivity(eventId, input),
    onSuccess: () => {
      cache.invalidateQueries({ queryKey: ["activities", eventId] })
      setOpen(false)
      toast("Atividade cadastrada")
    },
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const capacity = Number(data.get("capacity"))
    save.mutate({
      name: String(data.get("name")),
      speaker: String(data.get("speaker")),
      location: String(data.get("location")),
      description: String(data.get("description")),
      startsAt: new Date(String(data.get("startsAt"))).toISOString(),
      endsAt: new Date(String(data.get("endsAt"))).toISOString(),
      price: Number(data.get("price")),
      capacity,
      available: capacity,
      waitlistEnabled: data.get("waitlist") === "on",
      rules: ["Inscrição individual", "Documento com foto"],
    })
  }
  return (
    <>
      <PageHeader
        eyebrow="Programação"
        title={event.data?.name || "Atividades"}
        description="Configure horários, responsáveis, capacidade, preço e lista de espera."
        action={
          <Button onClick={() => setOpen(true)}>
            <Plus className="size-4" /> Nova atividade
          </Button>
        }
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.data?.length ? (
        <div className="grid gap-4">
          {query.data.map((activity) => (
            <Card
              key={activity.id}
              className="flex flex-col gap-5 p-5 md:flex-row md:items-center"
            >
              <span className="grid size-12 place-items-center rounded-xl bg-blue-50 text-blue-600">
                <CalendarDays />
              </span>
              <div className="flex-1">
                <h3 className="font-semibold">{activity.name}</h3>
                <p className="mt-1 text-xs text-[#768297]">
                  {activity.speaker} · {date(activity.startsAt)} ·{" "}
                  {activity.location}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-6 text-center text-xs">
                <span>
                  <strong className="block text-sm">
                    {activity.available}/{activity.capacity}
                  </strong>
                  Vagas
                </span>
                <span>
                  <strong className="block text-sm">
                    {activity.price ? money(activity.price) : "Grátis"}
                  </strong>
                  Preço
                </span>
                <span>
                  <strong className="block text-sm">
                    {activity.waitlistEnabled ? "Ativa" : "Não"}
                  </strong>
                  Espera
                </span>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <EmptyState />
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Nova atividade">
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
            Nome
            <Input name="name" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
            Descrição
            <Input name="description" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Responsável
            <Input name="speaker" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Local
            <Input name="location" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Início
            <Input name="startsAt" type="datetime-local" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Fim
            <Input name="endsAt" type="datetime-local" required />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Capacidade
            <Input
              name="capacity"
              type="number"
              min="1"
              defaultValue="30"
              required
            />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            Preço
            <Input
              name="price"
              type="number"
              min="0"
              step=".01"
              defaultValue="0"
              required
            />
          </label>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input name="waitlist" type="checkbox" defaultChecked /> Habilitar
            lista de espera
          </label>
          <Button className="sm:col-span-2" disabled={save.isPending}>
            Salvar atividade
          </Button>
        </form>
      </Modal>
    </>
  )
}

function RegistrationTable({ checkin = false }: { checkin?: boolean }) {
  const query = useQuery({
    queryKey: ["registrations", "all"],
    queryFn: services.registration.listAll,
  })
  const cache = useQueryClient()
  const toast = useToast()
  const [search, setSearch] = useState("")
  const check = useMutation({
    mutationFn: services.checkin.register,
    onSuccess: () => {
      cache.invalidateQueries()
      toast("Check-in registrado com sucesso")
    },
    onError: (error) => toast(error.message, "error"),
  })
  return (
    <>
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        <>
          <SearchInput
            className="mb-5 max-w-md"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por inscrição…"
          />
          <Card className="overflow-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="bg-[#f7f9fc] text-xs text-[#748096]">
                <tr>
                  <th className="px-6 py-3">Inscrição</th>
                  <th>Participante</th>
                  <th>Atividade</th>
                  <th>Status</th>
                  <th>Presença</th>
                  {checkin && <th />}
                </tr>
              </thead>
              <tbody>
                {query.data
                  ?.filter((item) => item.id.includes(search))
                  .map((registration) => (
                    <tr
                      key={registration.id}
                      className="border-t border-[#edf0f4]"
                    >
                      <td className="px-6 py-4 font-mono text-xs">
                        {registration.id}
                      </td>
                      <td>
                        {registration.participantId === "user-participant"
                          ? "Marina Alves"
                          : "João Mendes"}
                      </td>
                      <td className="font-medium">{registration.activityId}</td>
                      <td>
                        <Badge status={registration.status} />
                      </td>
                      <td>
                        {registration.checkedIn ? (
                          <span className="flex items-center gap-1 text-xs font-semibold text-emerald-600">
                            <CheckCircle2 className="size-4" /> Registrada
                          </span>
                        ) : (
                          <span className="text-xs text-[#8490a4]">
                            Pendente
                          </span>
                        )}
                      </td>
                      {checkin && (
                        <td className="pr-5 text-right">
                          <Button
                            disabled={
                              check.isPending ||
                              registration.checkedIn ||
                              registration.status !== "confirmed"
                            }
                            onClick={() => check.mutate(registration.id)}
                          >
                            {registration.checkedIn
                              ? "Já registrado"
                              : "Registrar"}
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  )
}

export function OrganizerRegistrationsPage() {
  return (
    <>
      <PageHeader
        eyebrow="Participantes"
        title="Inscrições"
        description="Consulte status, pagamento e presença das inscrições."
      />
      <RegistrationTable />
    </>
  )
}
export function CheckinPage() {
  return (
    <>
      <PageHeader
        eyebrow="Controle de presença"
        title="Check-in"
        description="Pesquise uma inscrição confirmada e registre a presença. Duplicidades são bloqueadas."
      />
      <RegistrationTable checkin />
    </>
  )
}

export function PaymentsPage() {
  const query = useQuery({
    queryKey: ["payments", "all"],
    queryFn: services.payment.listAll,
  })
  return (
    <>
      <PageHeader
        eyebrow="Financeiro demonstrativo"
        title="Pagamentos"
        description="Transações fictícias vinculadas às reservas de atividades pagas."
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : (
        <Card className="overflow-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-[#f7f9fc] text-xs text-[#748096]">
              <tr>
                <th className="px-6 py-3">Pagamento</th>
                <th>Inscrição</th>
                <th>Valor</th>
                <th>Status</th>
                <th>Data</th>
              </tr>
            </thead>
            <tbody>
              {query.data?.map((payment) => (
                <tr key={payment.id} className="border-t border-[#edf0f4]">
                  <td className="px-6 py-4 font-mono text-xs">{payment.id}</td>
                  <td>{payment.registrationId}</td>
                  <td className="font-semibold">{money(payment.amount)}</td>
                  <td>
                    <Badge status={payment.status} />
                  </td>
                  <td>{date(payment.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  )
}

export function OrganizerCertificatesPage() {
  const query = useQuery({
    queryKey: ["certificates", "all"],
    queryFn: services.certificate.listAll,
  })
  return (
    <>
      <PageHeader
        eyebrow="Elegibilidade"
        title="Certificados"
        description="Acompanhe emissão e impedimentos conforme presença e conclusão."
      />
      {query.isLoading ? (
        <LoadingState />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {query.data?.map((item) => (
            <Card key={item.id} className="p-5">
              <div className="flex items-center justify-between">
                <span className="grid size-10 place-items-center rounded-xl bg-blue-50 text-blue-600">
                  <UserCheck className="size-5" />
                </span>
                <Badge status={item.status} />
              </div>
              <h3 className="mt-4 text-sm font-semibold">
                {item.participantId}
              </h3>
              <p className="mt-1 text-xs text-[#7a8699]">
                Atividade: {item.activityId}
              </p>
              {item.reason && (
                <p className="mt-3 rounded-lg bg-slate-50 p-2 text-xs text-[#677389]">
                  {item.reason}
                </p>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  )
}

export function ReportsPage() {
  const trend = useQuery({
    queryKey: ["reports", "trend"],
    queryFn: services.report.trend,
  })
  const pie = [
    { name: "Aprovados", value: 62, color: "#276EF1" },
    { name: "Pendentes", value: 24, color: "#f5a524" },
    { name: "Recusados", value: 14, color: "#e85265" },
  ]
  return (
    <>
      <PageHeader
        eyebrow="Análises"
        title="Relatórios"
        description="Indicadores operacionais simulados para apoiar decisões da organização."
      />
      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="p-6">
          <h2 className="font-display text-lg font-bold">
            Inscrições por período
          </h2>
          <div className="mt-5 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trend.data}>
                <CartesianGrid stroke="#edf0f5" vertical={false} />
                <XAxis dataKey="label" axisLine={false} tickLine={false} />
                <YAxis axisLine={false} tickLine={false} />
                <Tooltip {...chartTooltip} />
                <Bar
                  dataKey="registrations"
                  fill="#276EF1"
                  radius={[7, 7, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card className="p-6">
          <h2 className="font-display text-lg font-bold">
            Pagamentos por status
          </h2>
          <div className="mt-5 flex h-72 items-center">
            <ResponsiveContainer width="60%" height="100%">
              <PieChart>
                <Pie
                  data={pie}
                  dataKey="value"
                  innerRadius={62}
                  outerRadius={92}
                  paddingAngle={4}
                >
                  {pie.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip {...chartTooltip} />
              </PieChart>
            </ResponsiveContainer>
            <div className="space-y-3">
              {pie.map((item) => (
                <div
                  key={item.name}
                  className="flex items-center gap-2 text-sm"
                >
                  <span
                    className="size-2.5 rounded-full"
                    style={{ background: item.color }}
                  />
                  <span className="text-[#6f7b8f]">{item.name}</span>
                  <strong>{item.value}%</strong>
                </div>
              ))}
            </div>
          </div>
        </Card>
        <Card className="p-6 xl:col-span-2">
          <h2 className="font-display text-lg font-bold">
            Ocupação por atividade
          </h2>
          <div className="mt-6 grid gap-5 md:grid-cols-3">
            {[
              ["Arquiteturas distribuídas", 86],
              ["Minicurso de Tecnologia", 74],
              ["Palestra de abertura", 93],
            ].map(([name, value]) => (
              <div key={String(name)}>
                <div className="mb-2 flex justify-between text-xs">
                  <span>{name}</span>
                  <strong>{value}%</strong>
                </div>
                <div className="h-2 rounded-full bg-[#edf0f5]">
                  <div
                    className="h-full rounded-full bg-[#276EF1]"
                    style={{ width: `${value}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  )
}
