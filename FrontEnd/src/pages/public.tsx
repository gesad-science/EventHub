import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock3,
  GraduationCap,
  MapPin,
  Search,
  Sparkles,
  Ticket,
  Users,
} from "lucide-react"
import { useMemo, useState, type FormEvent } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router"
import { services } from "@/app/config/services"
import { useSession } from "@/app/providers"
import type { Event } from "@/types/domain"
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  SearchInput,
  Select,
  useToast,
} from "@/components/ui"

const date = (value: string, options?: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(
    "pt-BR",
    options || { day: "2-digit", month: "short", year: "numeric" },
  ).format(new Date(value))
const money = (value: number) =>
  value
    ? new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency: "BRL",
      }).format(value)
    : "Gratuito"

export function EventCard({ event }: { event: Event }) {
  return (
    <Card className="group overflow-hidden transition duration-300 hover:-translate-y-1 hover:shadow-[0_16px_35px_rgba(30,56,94,.12)]">
      <Link to={`/eventos/${event.id}`}>
        <div className="relative h-44 overflow-hidden">
          <img
            src={event.cover}
            alt=""
            className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0c172b]/60 to-transparent" />
          <Badge status="published">
            <span className="size-1.5 rounded-full bg-emerald-500" /> Inscrições
            abertas
          </Badge>
          <span className="absolute bottom-3 left-3 rounded-lg bg-white/95 px-2.5 py-1 text-xs font-bold text-[#276EF1]">
            {event.category}
          </span>
        </div>
        <div className="p-5">
          <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-[#276EF1]">
            <Calendar className="size-3.5" /> {date(event.startDate)}
          </p>
          <h3 className="min-h-12 font-display text-lg font-bold leading-6 tracking-[-.02em] text-[#17233d]">
            {event.name}
          </h3>
          <p className="mt-3 flex items-center gap-2 truncate text-xs text-[#748096]">
            <MapPin className="size-3.5 shrink-0" /> {event.location}
          </p>
        </div>
      </Link>
    </Card>
  )
}

export function HomePage() {
  const navigate = useNavigate()
  const [query, setQuery] = useState("")
  const eventsQuery = useQuery({
    queryKey: ["events"],
    queryFn: () => services.catalog.listEvents(),
  })
  const featured = eventsQuery.data?.filter((item) => item.featured).slice(0, 3)
  return (
    <>
      <section className="relative overflow-hidden bg-[#10192c] text-white">
        <div className="absolute inset-0 opacity-25">
          <img
            src="https://images.unsplash.com/photo-1672866908355-6345a2019401?auto=format&fit=crop&w=1800&q=85"
            alt=""
            className="h-full w-full object-cover"
          />
        </div>
        <div className="absolute inset-0 bg-gradient-to-r from-[#10192c] via-[#10192c]/95 to-[#10192c]/45" />
        <div className="relative mx-auto grid min-h-[590px] max-w-7xl items-center gap-10 px-5 py-20 lg:grid-cols-[1.1fr_.9fr] lg:px-8">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-blue-100">
              <Sparkles className="size-3.5" /> Conhecimento que conecta pessoas
            </span>
            <h1 className="mt-6 max-w-3xl font-display text-5xl font-extrabold leading-[1.02] tracking-[-.055em] sm:text-6xl lg:text-7xl">
              Eventos que movem{" "}
              <span className="text-[#6ea2ff]">ideias adiante.</span>
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-300">
              Descubra congressos, seminários, workshops e minicursos.
              Inscreva-se, acompanhe sua jornada e conquiste certificados em um
              só lugar.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                navigate(`/eventos?q=${encodeURIComponent(query)}`)
              }}
              className="mt-8 flex max-w-xl flex-col gap-2 rounded-2xl bg-white p-2 shadow-2xl sm:flex-row"
            >
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 size-5 -translate-y-1/2 text-[#8490a5]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="h-12 w-full rounded-xl pl-11 pr-3 text-sm text-[#17233d] outline-none"
                  placeholder="Qual evento você procura?"
                />
              </div>
              <Button className="h-12 px-6">Encontrar eventos</Button>
            </form>
            <div className="mt-8 flex flex-wrap gap-8 text-sm text-slate-300">
              <span>
                <strong className="block text-2xl text-white">10+</strong>{" "}
                eventos ativos
              </span>
              <span>
                <strong className="block text-2xl text-white">20+</strong>{" "}
                atividades
              </span>
              <span>
                <strong className="block text-2xl text-white">3</strong>{" "}
                organizações
              </span>
            </div>
          </div>
          <div className="hidden lg:block">
            <Card className="relative ml-auto w-[410px] overflow-hidden border-white/10 bg-white/10 p-3 backdrop-blur-xl">
              <img
                src="https://images.unsplash.com/photo-1672866832881-a7c570dd545d?auto=format&fit=crop&w=900&q=85"
                alt="Palestrantes em conferência acadêmica"
                className="h-72 w-full rounded-xl object-cover"
              />
              <div className="p-4 text-white">
                <p className="text-xs font-semibold text-[#8db4ff]">
                  EM DESTAQUE
                </p>
                <p className="mt-1 font-display text-xl font-bold">
                  Congresso Cearense de Tecnologia 2026
                </p>
                <p className="mt-3 flex items-center gap-2 text-sm text-slate-300">
                  <MapPin className="size-4" /> Centro de Eventos do Ceará
                </p>
              </div>
            </Card>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8">
        <PageHeader
          eyebrow="Em destaque"
          title="Encontros para aprender e evoluir"
          description="Uma curadoria de eventos acadêmicos e profissionais com inscrições abertas."
          action={
            <Link to="/eventos">
              <Button variant="secondary">
                Ver todos <ArrowRight className="size-4" />
              </Button>
            </Link>
          }
        />
        {eventsQuery.isLoading ? (
          <LoadingState />
        ) : eventsQuery.error ? (
          <ErrorState error={eventsQuery.error} />
        ) : (
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {featured?.map((event) => (
              <EventCard event={event} key={event.id} />
            ))}
          </div>
        )}
      </section>
      <section className="bg-[#eef3fd]">
        <div className="mx-auto max-w-7xl px-5 py-18 lg:px-8">
          <PageHeader
            eyebrow="Explore por área"
            title="Conhecimento para cada interesse"
          />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Tecnologia", "Código, cloud e dados", GraduationCap],
              ["Pesquisa", "Ciência e inovação", Search],
              ["Design", "Produtos e serviços", Sparkles],
              ["Negócios", "Ideias que geram impacto", Users],
            ].map(([name, text, Icon]) => (
              <Link key={String(name)} to={`/eventos?categoria=${name}`}>
                <Card className="flex items-center gap-4 p-5 hover:border-[#9dbbfa]">
                  <span className="grid size-11 place-items-center rounded-xl bg-[#e7efff] text-[#276EF1]">
                    <Icon className="size-5" />
                  </span>
                  <span>
                    <strong className="block text-sm text-[#26334b]">
                      {String(name)}
                    </strong>
                    <small className="text-[#7c8799]">{String(text)}</small>
                  </span>
                </Card>
              </Link>
            ))}
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-7xl px-5 py-20 lg:px-8">
        <div className="overflow-hidden rounded-3xl bg-[#276EF1] px-7 py-12 text-center text-white sm:px-16">
          <Ticket className="mx-auto mb-4 size-9 opacity-80" />
          <h2 className="font-display text-3xl font-bold tracking-tight">
            Seu próximo evento começa aqui
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-blue-100">
            Crie sua conta, escolha uma atividade e acompanhe inscrição,
            pagamento e certificado sem complicação.
          </p>
          <Link to="/cadastro">
            <Button className="mt-7 bg-white text-[#276EF1] hover:bg-blue-50">
              Criar conta gratuita <ArrowRight className="size-4" />
            </Button>
          </Link>
        </div>
      </section>
    </>
  )
}

export function EventsPage() {
  const [params] = useSearchParams()
  const [query, setQuery] = useState(params.get("q") || "")
  const [category, setCategory] = useState(params.get("categoria") || "")
  const [modality, setModality] = useState("")
  const eventsQuery = useQuery({
    queryKey: ["events", query],
    queryFn: () => services.catalog.listEvents(query),
  })
  const filtered = eventsQuery.data?.filter(
    (event) =>
      (!category || event.category === category) &&
      (!modality || event.modality === modality) &&
      event.status === "published",
  )
  return (
    <div className="mx-auto max-w-7xl px-5 py-12 lg:px-8">
      <PageHeader
        eyebrow="Catálogo"
        title="Explore eventos"
        description="Encontre experiências para desenvolver habilidades, trocar ideias e ampliar sua rede."
      />
      <Card className="mb-8 grid gap-3 p-4 md:grid-cols-[1fr_190px_190px_150px]">
        <SearchInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por nome…"
        />
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Todas as categorias</option>
          <option>Tecnologia</option>
          <option>Pesquisa</option>
          <option>Design</option>
          <option>Negócios</option>
        </Select>
        <Select value={modality} onChange={(e) => setModality(e.target.value)}>
          <option value="">Todas modalidades</option>
          <option>Presencial</option>
          <option>Online</option>
          <option>Híbrido</option>
        </Select>
        <Select>
          <option>Mais próximos</option>
          <option>Mais recentes</option>
        </Select>
      </Card>
      <div className="mb-5 flex items-center justify-between text-sm text-[#6f7b90]">
        <span>
          <strong className="text-[#26334b]">{filtered?.length || 0}</strong>{" "}
          eventos encontrados
        </span>
      </div>
      {eventsQuery.isLoading ? (
        <LoadingState />
      ) : eventsQuery.error ? (
        <ErrorState error={eventsQuery.error} />
      ) : filtered?.length ? (
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((event) => (
            <EventCard event={event} key={event.id} />
          ))}
        </div>
      ) : (
        <EmptyState />
      )}
    </div>
  )
}

export function EventDetailPage() {
  const { eventId = "" } = useParams()
  const eventQuery = useQuery({
    queryKey: ["event", eventId],
    queryFn: () => services.catalog.getEvent(eventId),
  })
  const activitiesQuery = useQuery({
    queryKey: ["activities", eventId],
    queryFn: () => services.catalog.listActivities(eventId),
  })
  if (eventQuery.isLoading) return <LoadingState />
  if (eventQuery.error || !eventQuery.data)
    return (
      <div className="mx-auto max-w-5xl p-8">
        <ErrorState error={eventQuery.error} />
      </div>
    )
  const event = eventQuery.data
  return (
    <>
      <section className="relative h-[390px] overflow-hidden bg-[#111b30]">
        <img
          src={event.cover}
          alt=""
          className="h-full w-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0e1729] via-[#0e1729]/35 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 mx-auto max-w-7xl px-5 pb-10 text-white lg:px-8">
          <Badge>{event.category}</Badge>
          <h1 className="mt-4 max-w-4xl font-display text-4xl font-extrabold tracking-[-.045em] sm:text-5xl">
            {event.name}
          </h1>
          <div className="mt-5 flex flex-wrap gap-5 text-sm text-slate-200">
            <span className="flex items-center gap-2">
              <Calendar className="size-4" /> {date(event.startDate)} —{" "}
              {date(event.endDate)}
            </span>
            <span className="flex items-center gap-2">
              <MapPin className="size-4" /> {event.location}
            </span>
          </div>
        </div>
      </section>
      <div className="mx-auto grid max-w-7xl gap-8 px-5 py-12 lg:grid-cols-[1fr_330px] lg:px-8">
        <main>
          <h2 className="font-display text-2xl font-bold">Sobre o evento</h2>
          <p className="mt-4 leading-7 text-[#657188]">{event.description}</p>
          <div className="mt-10 flex items-center justify-between">
            <h2 className="font-display text-2xl font-bold">Programação</h2>
            <span className="text-sm text-[#7b879b]">
              {activitiesQuery.data?.length || 0} atividades
            </span>
          </div>
          <div className="mt-5 grid gap-4">
            {activitiesQuery.isLoading ? (
              <LoadingState />
            ) : (
              activitiesQuery.data?.map((activity) => (
                <Link key={activity.id} to={`/atividades/${activity.id}`}>
                  <Card className="group flex flex-col gap-4 p-5 transition hover:border-[#9bb8f5] sm:flex-row sm:items-center">
                    <div className="min-w-24 border-b pb-3 sm:border-b-0 sm:border-r sm:pb-0 sm:pr-5">
                      <strong className="block text-sm text-[#276EF1]">
                        {date(activity.startsAt, {
                          day: "2-digit",
                          month: "short",
                        })}
                      </strong>
                      <span className="text-xs text-[#7d889b]">
                        {date(activity.startsAt, {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <div className="flex-1">
                      <h3 className="font-semibold text-[#26334b] group-hover:text-[#276EF1]">
                        {activity.name}
                      </h3>
                      <p className="mt-1 text-xs text-[#7d889b]">
                        {activity.speaker} · {activity.location}
                      </p>
                    </div>
                    <div className="text-right">
                      <strong className="block text-sm text-[#26334b]">
                        {money(activity.price)}
                      </strong>
                      <span className="text-xs text-[#7d889b]">
                        {activity.available > 0
                          ? `${activity.available} vagas`
                          : "Lotada"}
                      </span>
                    </div>
                    <ArrowRight className="size-4 text-[#9aa5b7]" />
                  </Card>
                </Link>
              ))
            )}
          </div>
        </main>
        <aside>
          <Card className="sticky top-24 p-6">
            <p className="text-xs font-bold uppercase tracking-widest text-[#276EF1]">
              Inscrições abertas
            </p>
            <h3 className="mt-3 font-display text-xl font-bold">
              Garanta sua participação
            </h3>
            <p className="mt-2 text-sm leading-6 text-[#6e7a90]">
              Escolha uma atividade na programação e conclua sua inscrição em
              poucos passos.
            </p>
            <div className="my-5 h-px bg-[#e7eaf0]" />
            <div className="space-y-3 text-sm">
              <p className="flex justify-between">
                <span className="text-[#7a8699]">Modalidade</span>
                <strong>{event.modality}</strong>
              </p>
              <p className="flex justify-between">
                <span className="text-[#7a8699]">Organização</span>
                <strong>UECE</strong>
              </p>
            </div>
            <Button
              className="mt-6 w-full"
              onClick={() =>
                document
                  .querySelector("main")
                  ?.scrollIntoView({ behavior: "smooth" })
              }
            >
              Ver programação
            </Button>
          </Card>
        </aside>
      </div>
    </>
  )
}

export function ActivityDetailPage() {
  const { activityId = "" } = useParams()
  const { user } = useSession()
  const navigate = useNavigate()
  const toast = useToast()
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ["activity", activityId],
    queryFn: () => services.catalog.getActivity(activityId),
  })
  const registration = useMutation({
    mutationFn: () =>
      services.registration.create(activityId, crypto.randomUUID()),
    onSuccess: (result) => {
      cache.invalidateQueries()
      toast(
        result.status === "confirmed"
          ? "Inscrição confirmada"
          : result.status === "waitlisted"
            ? "Você entrou na lista de espera"
            : "Reserva criada. Conclua o pagamento.",
      )
      navigate(
        result.status === "pending_payment"
          ? `/app/pagamentos/${result.id}`
          : "/app/inscricoes",
      )
    },
    onError: (error) => toast(error.message, "error"),
  })
  if (query.isLoading) return <LoadingState />
  if (query.error || !query.data) return <ErrorState error={query.error} />
  const activity = query.data
  const soldOut = activity.available <= 0
  return (
    <div className="mx-auto max-w-6xl px-5 py-10 lg:px-8">
      <Link
        to={`/eventos/${activity.eventId}`}
        className="text-sm font-semibold text-[#276EF1]"
      >
        ← Voltar ao evento
      </Link>
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_360px]">
        <main>
          <Badge>
            {activity.price ? "Atividade paga" : "Atividade gratuita"}
          </Badge>
          <h1 className="mt-4 font-display text-4xl font-extrabold tracking-[-.04em] text-[#17233d]">
            {activity.name}
          </h1>
          <p className="mt-5 leading-7 text-[#657188]">
            {activity.description}
          </p>
          <Card className="mt-8 grid gap-5 p-6 sm:grid-cols-2">
            <div className="flex gap-3">
              <Calendar className="size-5 text-[#276EF1]" />
              <span>
                <small className="block text-[#8390a3]">Data e horário</small>
                <strong className="text-sm">
                  {date(activity.startsAt)} ·{" "}
                  {date(activity.startsAt, {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </strong>
              </span>
            </div>
            <div className="flex gap-3">
              <MapPin className="size-5 text-[#276EF1]" />
              <span>
                <small className="block text-[#8390a3]">Local</small>
                <strong className="text-sm">{activity.location}</strong>
              </span>
            </div>
            <div className="flex gap-3">
              <Users className="size-5 text-[#276EF1]" />
              <span>
                <small className="block text-[#8390a3]">Responsável</small>
                <strong className="text-sm">{activity.speaker}</strong>
              </span>
            </div>
            <div className="flex gap-3">
              <Clock3 className="size-5 text-[#276EF1]" />
              <span>
                <small className="block text-[#8390a3]">Duração</small>
                <strong className="text-sm">2 horas</strong>
              </span>
            </div>
          </Card>
          <h2 className="mt-9 font-display text-xl font-bold">
            Regras de inscrição
          </h2>
          <ul className="mt-4 space-y-3">
            {activity.rules.map((rule) => (
              <li className="flex gap-2 text-sm text-[#5f6c82]" key={rule}>
                <CheckCircle2 className="mt-0.5 size-4 text-emerald-500" />{" "}
                {rule}
              </li>
            ))}
          </ul>
        </main>
        <aside>
          <Card className="sticky top-24 p-6">
            <p className="text-3xl font-extrabold text-[#17233d]">
              {money(activity.price)}
            </p>
            <p className="mt-1 text-xs text-[#8490a3]">
              {activity.price
                ? "Pagamento fictício para demonstração"
                : "Sem cobrança"}
            </p>
            <div className="my-5 h-px bg-[#e5e9f0]" />
            <div className="flex justify-between text-sm">
              <span className="text-[#758196]">Disponibilidade</span>
              <strong
                className={soldOut ? "text-rose-600" : "text-emerald-600"}
              >
                {soldOut
                  ? "Lotada"
                  : `${activity.available} de ${activity.capacity} vagas`}
              </strong>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#edf0f5]">
              <div
                className="h-full rounded-full bg-[#276EF1]"
                style={{
                  width: `${Math.min(100, ((activity.capacity - activity.available) / activity.capacity) * 100)}%`,
                }}
              />
            </div>
            {soldOut && activity.waitlistEnabled && (
              <p className="mt-4 rounded-xl bg-violet-50 p-3 text-xs leading-5 text-violet-700">
                A lista de espera está habilitada. Você será avisado se uma vaga
                surgir.
              </p>
            )}
            <Button
              disabled={registration.isPending}
              className="mt-6 w-full"
              onClick={() =>
                user
                  ? registration.mutate()
                  : navigate(`/login?redirect=/atividades/${activity.id}`)
              }
            >
              {registration.isPending
                ? "Processando…"
                : soldOut
                  ? "Entrar na lista de espera"
                  : activity.price
                    ? "Reservar vaga"
                    : "Inscrever-se gratuitamente"}
            </Button>
            <p className="mt-3 text-center text-[11px] leading-4 text-[#8a95a7]">
              A capacidade final é validada pelo serviço de inscrições.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  )
}

function AuthCard({ mode }: { mode: "login" | "register" }) {
  const { login, register } = useSession()
  const navigate = useNavigate()
  const toast = useToast()
  const [loading, setLoading] = useState(false)
  const [params] = useSearchParams()
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    const data = new FormData(event.currentTarget)
    try {
      const found =
        mode === "login"
          ? await login(String(data.get("email")), String(data.get("password")))
          : await register(
              String(data.get("name")),
              String(data.get("email")),
              String(data.get("password")),
            )
      toast(
        mode === "login" ? "Bem-vindo de volta" : "Conta criada com sucesso",
      )
      navigate(
        params.get("redirect") ||
          (found.role === "organizer" ? "/organizador" : "/app"),
      )
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "Não foi possível entrar.",
        "error",
      )
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="grid min-h-[calc(100vh-68px)] bg-white lg:grid-cols-2">
      <div className="hidden bg-[#10192c] lg:block">
        <div className="relative h-full">
          <img
            src="https://images.unsplash.com/photo-1672866832881-a7c570dd545d?auto=format&fit=crop&w=1200&q=85"
            alt=""
            className="h-full w-full object-cover opacity-40"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#10192c] via-transparent" />
          <div className="absolute bottom-14 left-14 max-w-lg text-white">
            <p className="text-sm font-bold text-[#78a9ff]">EVENTHUB</p>
            <h2 className="mt-3 font-display text-4xl font-bold leading-tight">
              Conhecimento compartilhado transforma comunidades.
            </h2>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-md">
          <p className="text-xs font-bold uppercase tracking-[.15em] text-[#276EF1]">
            {mode === "login" ? "Acesse sua conta" : "Comece agora"}
          </p>
          <h1 className="mt-3 font-display text-3xl font-bold tracking-tight">
            {mode === "login" ? "Bem-vindo de volta" : "Crie sua conta"}
          </h1>
          <p className="mt-2 text-sm text-[#748096]">
            {mode === "login"
              ? "Acompanhe inscrições, pagamentos e certificados."
              : "Uma conta para todos os seus eventos."}
          </p>
          <div className="mt-8 grid gap-4">
            {mode === "register" && (
              <label className="grid gap-1.5 text-sm font-semibold">
                Nome completo
                <Input name="name" required placeholder="Seu nome" />
              </label>
            )}
            <label className="grid gap-1.5 text-sm font-semibold">
              E-mail
              <Input
                name="email"
                type="email"
                required
                defaultValue={
                  mode === "login" ? "participante@eventhub.com" : ""
                }
                placeholder="voce@exemplo.com"
              />
            </label>
            <label className="grid gap-1.5 text-sm font-semibold">
              Senha
              <Input
                name="password"
                type="password"
                required
                minLength={6}
                defaultValue={mode === "login" ? "demo123" : ""}
                placeholder="Mínimo de 6 caracteres"
              />
            </label>
            <Button disabled={loading} className="mt-2 h-11">
              {loading
                ? "Aguarde…"
                : mode === "login"
                  ? "Entrar"
                  : "Criar conta"}
            </Button>
          </div>
          {mode === "login" && (
            <div className="mt-5 rounded-xl bg-[#f3f6fb] p-3 text-xs leading-5 text-[#657188]">
              <strong>Perfis demo</strong>
              <br />
              participante@eventhub.com
              <br />
              organizador@eventhub.com · senha: qualquer valor
            </div>
          )}
          <p className="mt-6 text-center text-sm text-[#748096]">
            {mode === "login" ? "Ainda não tem conta?" : "Já possui uma conta?"}{" "}
            <Link
              className="font-semibold text-[#276EF1]"
              to={mode === "login" ? "/cadastro" : "/login"}
            >
              {mode === "login" ? "Cadastre-se" : "Entrar"}
            </Link>
          </p>
        </form>
      </div>
    </div>
  )
}
export const LoginPage = () => <AuthCard mode="login" />
export const RegisterPage = () => <AuthCard mode="register" />
