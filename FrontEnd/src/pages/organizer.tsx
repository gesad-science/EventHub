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
const toLocalDateTime = (value: string) => {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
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
    queryKey: ["managed-events"],
    queryFn: () => services.catalog.listManagedEvents(),
  })
  const cards = metrics.data
    ? [
        [
          CalendarDays,
          metrics.data.totalEvents,
          "Total de eventos",
          "Catálogo real",
          "bg-blue-50 text-blue-600",
        ],
        [
          TicketCheck,
          metrics.data.registrations,
          "Inscrições",
          "Registration real",
          "bg-violet-50 text-violet-600",
        ],
        [
          TrendingUp,
          `${metrics.data.occupancyRate}%`,
          "Taxa de ocupação",
          "Projeção do catálogo",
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
        description="Eventos, inscrições e ocupação reais. Payment e demais serviços ainda não implementados."
        action={
          <div className="flex gap-2">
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
              Série de demonstração, não representa dados reais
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
    queryKey: ["managed-events"],
    queryFn: () => services.catalog.listManagedEvents(),
  })
  const cache = useQueryClient()
  const toast = useToast()
  const [search, setSearch] = useState("")
  const status = useMutation({
    mutationFn: ({ id, status }: { id: string; status: Event["status"] }) =>
      services.catalog.setEventStatus(id, status),
    onSuccess: (event) => {
      cache.invalidateQueries({ queryKey: ["events"] })
      cache.invalidateQueries({ queryKey: ["managed-events"] })
      cache.invalidateQueries({ queryKey: ["managed-event", event.id] })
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
      ) : !filtered?.length ? (
        <EmptyState
          title={search ? "Nenhum evento encontrado" : "Nenhum evento cadastrado"}
          description={search ? "Tente outra busca." : "Use Novo evento para criar o primeiro rascunho."}
        />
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
                      {event.location}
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
                      {event.status === "published" && (
                        <Link to={`/eventos/${event.id}`}>
                          <Button variant="ghost" title="Visualizar">
                            <Eye className="size-4" />
                          </Button>
                        </Link>
                      )}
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
  const cache = useQueryClient()
  const [selectedModality, setSelectedModality] = useState<Event["modality"] | null>(null)
  const query = useQuery({
    queryKey: ["managed-event", eventId],
    enabled: !!eventId,
    queryFn: () => services.catalog.getManagedEvent(eventId!),
  })
  const save = useMutation({
    mutationFn: async (input: Parameters<typeof services.catalog.saveEvent>[0]) => {
      if (input.id && input.capacity !== null && input.capacity !== undefined) {
        await services.registration.configureEventSeats(input.id, input.capacity, input.occupied ?? 0)
        try {
          return await services.catalog.saveEvent(input)
        } catch (error) {
          cache.invalidateQueries()
          throw new Error(`Vagas atualizadas, mas os demais dados do evento não foram salvos: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return services.catalog.saveEvent(input)
    },
    onSuccess: (event) => {
      toast(eventId ? "Evento atualizado" : "Evento criado como rascunho")
      cache.invalidateQueries({ queryKey: ["managed-events"] })
      cache.invalidateQueries({ queryKey: ["managed-event", event.id] })
      cache.invalidateQueries({ queryKey: ["events"] })
      navigate(`/organizador/eventos/${event.id}/atividades`)
    },
    onError: (error) => toast(error.message, "error"),
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const starts = new Date(String(data.get("startDate")))
    const ends = new Date(String(data.get("endDate")))
    const name = String(data.get("name")).trim()
    const description = String(data.get("description")).trim()
    if (name.length < 3 || !description) {
      toast("Informe um nome com pelo menos 3 caracteres e uma descrição.", "error")
      return
    }
    if (!Number.isFinite(starts.getTime()) || !Number.isFinite(ends.getTime()) || ends <= starts) {
      toast("A data final deve ser posterior à data inicial.", "error")
      return
    }
    const modality = String(data.get("modality")) as Event["modality"]
    const venue = String(data.get("venue") || "").trim()
    const onlineUrl = String(data.get("onlineUrl") || "").trim()
    const capacity = Number(data.get("capacity"))
    const occupied = Number(data.get("occupied"))
    if (occupied > capacity) {
      toast("Vagas ocupadas não podem exceder a capacidade.", "error")
      return
    }
    const input = {
      id: eventId,
      name,
      description,
      modality,
      location: modality === "Online" ? onlineUrl : venue,
      venue,
      city: String(data.get("city") || "").trim(),
      onlineUrl,
      startDate: starts.toISOString(),
      endDate: ends.toISOString(),
      capacity, occupied, price: Number(data.get("price")),
      waitlistEnabled: data.has("waitlistEnabled"),
    }
    save.mutate(input)
  }
  if (eventId && query.isLoading) return <LoadingState />
  if (eventId && query.error) return <ErrorState error={query.error} />
  const event = query.data
  const modality = selectedModality ?? event?.modality ?? "Presencial"
  return (
    <>
      <PageHeader
        eyebrow="Gestão de eventos"
        title={eventId ? "Editar evento" : "Novo evento"}
        description={eventId ? "Atualize as informações do evento." : "O evento será salvo como rascunho. Publique-o na gestão para exibi-lo no catálogo."}
      />
      <Card className="max-w-4xl p-6 sm:p-8">
        <form onSubmit={submit} className="grid gap-5 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-semibold sm:col-span-2">
            Nome do evento
            <Input name="name" defaultValue={event?.name} required minLength={3} maxLength={200} pattern=".*\S.*" />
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
            Capacidade total do evento
            <Input type="number" name="capacity" min="1" step="1" required defaultValue={event?.capacity ?? 100} />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Total de vagas ocupadas
            <Input type="number" name="occupied" min="0" step="1" required defaultValue={event?.occupied ?? 0} />
            <span className="text-xs font-normal">Inclua inscrições confirmadas; não pode ser menor que elas.</span>
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Preço da inscrição no evento
            <Input type="number" name="price" min="0" step="0.01" required defaultValue={event?.price ?? 0} />
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" name="waitlistEnabled" defaultChecked={event?.waitlistEnabled ?? false} />
            Habilitar lista de espera no evento
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Modalidade
            <Select
              name="modality"
              value={modality}
              onChange={(e) => setSelectedModality(e.target.value as Event["modality"])}
            >
              <option>Presencial</option>
              <option>Online</option>
              <option>Híbrido</option>
            </Select>
          </label>
          <div className={modality === "Online" ? "hidden" : "grid gap-5 sm:col-span-2"}>
            <label className="grid gap-1.5 text-sm font-semibold">
              Local presencial
              <Input name="venue" defaultValue={event?.venue} required={modality !== "Online"} disabled={modality === "Online"} maxLength={200} pattern=".*\S.*" />
            </label>
            <label className="grid gap-1.5 text-sm font-semibold">
              Cidade
              <Input name="city" defaultValue={event?.city} disabled={modality === "Online"} maxLength={100} />
            </label>
          </div>
          <div className={modality === "Presencial" ? "hidden" : "sm:col-span-2"}>
            <label className="grid gap-1.5 text-sm font-semibold">
              URL online
              <Input name="onlineUrl" type="url" defaultValue={event?.onlineUrl} required={modality !== "Presencial"} disabled={modality === "Presencial"} maxLength={500} />
            </label>
          </div>
          <label className="grid gap-1.5 text-sm font-semibold">
            Data inicial
            <Input
              type="datetime-local"
              name="startDate"
              defaultValue={event ? toLocalDateTime(event.startDate) : ""}
              required
            />
          </label>
          <label className="grid gap-1.5 text-sm font-semibold">
            Data final
            <Input
              type="datetime-local"
              name="endDate"
              defaultValue={event ? toLocalDateTime(event.endDate) : ""}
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
    queryKey: ["managed-event", eventId],
    queryFn: () => services.catalog.getManagedEvent(eventId),
  })
  const query = useQuery({
    queryKey: ["managed-activities", eventId],
    queryFn: () => services.catalog.listManagedActivities(eventId),
  })
  const save = useMutation({
    mutationFn: (input: Parameters<typeof services.catalog.saveActivity>[1]) =>
      services.catalog.saveActivity(eventId, input),
    onSuccess: () => {
      cache.invalidateQueries({ queryKey: ["managed-activities", eventId] })
      cache.invalidateQueries({ queryKey: ["activities", eventId] })
      setOpen(false)
      toast("Atividade cadastrada")
    },
    onError: (error) => toast(error.message, "error"),
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const capacityValue = String(data.get("capacity") || "")
    const capacity = capacityValue ? Number(capacityValue) : null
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
      waitlistEnabled: data.has("waitlistEnabled"),
    })
  }
  return (
    <>
      <PageHeader
        eyebrow="Programação"
        title={event.data?.name || "Atividades"}
        description="Configure horários, responsáveis, capacidade e preço."
        action={
          <Button onClick={() => setOpen(true)} disabled={!event.data || !!query.error}>
            <Plus className="size-4" /> Nova atividade
          </Button>
        }
      />
      {event.data?.status === "draft" && (
        <p className="mb-5 text-sm text-[#667289]">
          Este evento é um rascunho. Após configurar a programação, acesse{" "}
          <Link className="font-semibold text-[#276EF1]" to="/organizador/eventos">gestão de eventos</Link>{" "}
          para publicá-lo no catálogo.
        </p>
      )}
      {event.isLoading || query.isLoading ? (
        <LoadingState />
      ) : event.error ? (
        <ErrorState error={event.error} />
      ) : query.error ? (
        <ErrorState error={query.error} />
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
                    {activity.capacity === null ? "Ilimitada" : `${activity.available}/${activity.capacity}`}
                  </strong>
                  Vagas
                </span>
                <span>
                  <strong className="block text-sm">
                    {activity.price ? money(activity.price) : "Grátis"}
                  </strong>
                  Preço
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
            Capacidade (deixe em branco para ilimitada)
            <Input
              name="capacity"
              type="number"
              min="1"
              defaultValue="30"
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
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" name="waitlistEnabled" />
            Habilitar lista de espera na atividade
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
  const { eventId } = useParams()
  const query = useQuery({
    queryKey: ["registrations", "all"],
    queryFn: services.registration.listAll,
    refetchInterval: 3000,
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
                  <th>Evento ou atividade</th>
                  <th>Status</th>
                  <th>Presença</th>
                  {checkin && <th />}
                </tr>
              </thead>
              <tbody>
                {query.data
                  ?.filter((item) => item.id.includes(search) && (!eventId || item.eventId === eventId))
                  .map((registration) => (
                    <tr
                      key={registration.id}
                      className="border-t border-[#edf0f4]"
                    >
                      <td className="px-6 py-4 font-mono text-xs">
                        {registration.id}
                      </td>
                      <td>
                        {registration.participantId}
                      </td>
                      <td className="font-medium">{registration.kind === "event" ? `Evento ${registration.eventId}` : `Atividade ${registration.activityId}`}</td>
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
  const [issuing, setIssuing] = useState(false)
  const [participantId, setParticipantId] = useState("")
  const [participantName, setParticipantName] = useState("")
  const [targetId, setTargetId] = useState("")
  const client = useQueryClient()
  const toast = useToast()
  const issue = useMutation({
    mutationFn: () => services.certificate.issue({
      participantId: participantId.trim(), participantName: participantName.trim(), targetId: targetId.trim(),
    }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["certificates"] })
      setIssuing(false)
      setParticipantId("")
      setParticipantName("")
      setTargetId("")
      toast("Certificado emitido")
    },
  })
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
        action={<Button onClick={() => { issue.reset(); setIssuing(true) }}><Plus className="size-4" /> Emitir certificado</Button>}
      />
      {issuing && (
        <Modal open={issuing} title="Emitir certificado" onClose={() => setIssuing(false)}>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); issue.mutate() }}>
            <p className="text-sm text-[#748096]">
              Informe o participante e o evento ou atividade da sua organização.
              A emissão exige presença registrada e término do evento ou atividade.
            </p>
            <label className="grid gap-1.5 text-sm font-semibold">
              ID do participante
              <Input value={participantId} onChange={(event) => setParticipantId(event.target.value)} required />
            </label>
            <label className="grid gap-1.5 text-sm font-semibold">
              Nome do participante
              <Input value={participantName} onChange={(event) => setParticipantName(event.target.value)} minLength={2} maxLength={120} required />
            </label>
            <label className="grid gap-1.5 text-sm font-semibold">
              ID do evento ou atividade
              <Input value={targetId} onChange={(event) => setTargetId(event.target.value)} required />
            </label>
            {issue.error && <ErrorState error={issue.error} />}
            <Button type="submit" disabled={issue.isPending}>{issue.isPending ? "Emitindo..." : "Emitir"}</Button>
          </form>
        </Modal>
      )}
      {query.isLoading ? (
        <LoadingState />
      ) : query.error ? (
        <ErrorState error={query.error} />
      ) : !query.data?.length ? (
        <EmptyState title="Nenhum certificado emitido" description="Emita certificados para participantes com presença registrada após o término do evento ou atividade." />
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
                {item.participantName ?? item.participantId}
              </h3>
              <p className="mt-1 text-xs text-[#7a8699]">
                {item.title ? `${item.title}${item.eventTitle ? ` · ${item.eventTitle}` : ""}` : `Atividade: ${item.activityId}`}
              </p>
              {item.code && (
                <p className="mt-1 font-mono text-xs text-[#7a8699]">{item.code}</p>
              )}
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
