import type {
  Activity,
  Certificate,
  Event,
  Notification,
  Organization,
  Payment,
  Registration,
  User,
} from "@/types/domain"

const images = [
  "https://images.unsplash.com/photo-1672866908355-6345a2019401?auto=format&fit=crop&w=1200&q=85",
  "https://images.unsplash.com/photo-1672866832881-a7c570dd545d?auto=format&fit=crop&w=1200&q=85",
  "https://images.unsplash.com/photo-1766102994851-1d2f39caf563?auto=format&fit=crop&w=1200&q=85",
  "https://images.unsplash.com/photo-1670956020767-9d06147defda?auto=format&fit=crop&w=1200&q=85",
]

export const organizations: Organization[] = [
  { id: "org-uece", name: "Universidade Estadual do Ceará", acronym: "UECE" },
  { id: "org-ifce", name: "Instituto Federal do Ceará", acronym: "IFCE" },
  {
    id: "org-fiec",
    name: "Federação das Indústrias do Ceará",
    acronym: "FIEC",
  },
]

export const users: User[] = [
  {
    id: "user-participant",
    name: "Marina Alves",
    email: "participante@eventhub.com",
    role: "participant",
    institution: "UECE",
    phone: "(85) 99999-1234",
  },
  {
    id: "user-organizer",
    name: "Rafael Lima",
    email: "organizador@eventhub.com",
    role: "organizer",
    organizationIds: ["org-uece"],
    institution: "UECE",
  },
  {
    id: "user-2",
    name: "João Mendes",
    email: "joao@exemplo.com",
    role: "participant",
    institution: "IFCE",
  },
]

const eventNames = [
  "Congresso Cearense de Tecnologia 2026",
  "Seminário de Arquitetura de Software",
  "Jornada de Inteligência Artificial",
  "Workshop de Design de Serviços",
  "Encontro de Pesquisa e Inovação",
  "Semana Acadêmica de Computação",
  "Fórum de Sustentabilidade Digital",
  "Simpósio de Dados Abertos",
  "Mostra de Empreendedorismo Universitário",
  "Conferência Nordeste Cloud",
]

export const events: Event[] = eventNames.map((name, index) => ({
  id: `event-${index + 1}`,
  organizationId: organizations[index % 3].id,
  name,
  description:
    "Um encontro para compartilhar conhecimento, conectar pessoas e transformar pesquisas em soluções com impacto real.",
  category: ["Tecnologia", "Pesquisa", "Design", "Negócios"][index % 4],
  modality: (["Presencial", "Online", "Híbrido"] as const)[index % 3],
  location:
    index % 3 === 1
      ? "Online"
      : index % 2
        ? "Campus do Itaperi, Fortaleza"
        : "Centro de Eventos do Ceará",
  startDate: new Date(2026, 4 + index, 12 + (index % 8)).toISOString(),
  endDate: new Date(2026, 4 + index, 14 + (index % 8)).toISOString(),
  status: index === 8 ? "draft" : "published",
  cover: images[index % images.length],
  featured: index < 3,
}))

export const activities: Activity[] = events.flatMap((event, index) => [
  {
    id: `activity-${index * 2 + 1}`,
    eventId: event.id,
    name:
      index === 0
        ? "Arquiteturas distribuídas na prática"
        : `Palestra de abertura: ${event.category}`,
    description:
      "Uma sessão prática com especialistas, estudos de caso e espaço para perguntas.",
    speaker: ["Dra. Camila Rocha", "Prof. André Nunes", "Me. Luana Castro"][
      index % 3
    ],
    location: event.location,
    startsAt: event.startDate,
    endsAt: new Date(
      new Date(event.startDate).getTime() + 2 * 3600000,
    ).toISOString(),
    price: index % 2 === 0 ? 0 : 49.9,
    capacity: 80,
    available: index === 3 ? 0 : 18 + index,
    waitlistEnabled: index === 3,
    rules: [
      "Documento com foto no credenciamento",
      "Chegue com 15 minutos de antecedência",
    ],
  },
  {
    id: `activity-${index * 2 + 2}`,
    eventId: event.id,
    name: `Minicurso: fundamentos de ${event.category}`,
    description:
      "Conteúdo intensivo, material de apoio e exercícios orientados.",
    speaker: ["Paulo Freire Neto", "Renata Sousa", "Diego Martins"][index % 3],
    location: event.location,
    startsAt: new Date(
      new Date(event.startDate).getTime() + 86400000,
    ).toISOString(),
    endsAt: new Date(
      new Date(event.startDate).getTime() + 3 * 3600000 + 86400000,
    ).toISOString(),
    price: index % 2 === 0 ? 89.9 : 0,
    capacity: 40,
    available: 8 + index,
    waitlistEnabled: true,
    rules: [
      "Inscrição individual e intransferível",
      "Certificado com presença mínima de 75%",
    ],
  },
])

export const registrations: Registration[] = [
  {
    id: "reg-1",
    participantId: "user-participant",
    activityId: "activity-1",
    status: "confirmed",
    createdAt: "2026-03-10T10:00:00Z",
    checkedIn: true,
  },
  {
    id: "reg-2",
    participantId: "user-participant",
    activityId: "activity-2",
    status: "pending_payment",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
  },
  {
    id: "reg-3",
    participantId: "user-participant",
    activityId: "activity-7",
    status: "waitlisted",
    createdAt: "2026-03-12T10:00:00Z",
  },
  {
    id: "reg-4",
    participantId: "user-2",
    activityId: "activity-3",
    status: "confirmed",
    createdAt: "2026-03-13T10:00:00Z",
  },
]

export const payments: Payment[] = [
  {
    id: "pay-1",
    registrationId: "reg-1",
    amount: 0,
    status: "approved",
    createdAt: "2026-03-10T10:01:00Z",
  },
  {
    id: "pay-2",
    registrationId: "reg-2",
    amount: 89.9,
    status: "pending",
    createdAt: new Date().toISOString(),
  },
]

export const notifications: Notification[] = [
  {
    id: "note-1",
    userId: "user-participant",
    title: "Inscrição confirmada",
    message: "Sua vaga em Arquiteturas distribuídas na prática está garantida.",
    type: "registration",
    read: false,
    createdAt: "2026-03-10T10:03:00Z",
  },
  {
    id: "note-2",
    userId: "user-participant",
    title: "Pagamento pendente",
    message: "Conclua o pagamento antes que a reserva expire.",
    type: "payment",
    read: false,
    createdAt: new Date().toISOString(),
  },
  {
    id: "note-3",
    userId: "user-participant",
    title: "Programação atualizada",
    message: "A sala da palestra de abertura foi alterada.",
    type: "event",
    read: true,
    createdAt: "2026-03-08T09:00:00Z",
  },
]

export const certificates: Certificate[] = [
  {
    id: "cert-1",
    participantId: "user-participant",
    activityId: "activity-1",
    status: "available",
    issuedAt: "2026-03-15T18:00:00Z",
  },
  {
    id: "cert-2",
    participantId: "user-participant",
    activityId: "activity-2",
    status: "pending",
    reason: "A atividade ainda não foi concluída.",
  },
  {
    id: "cert-3",
    participantId: "user-participant",
    activityId: "activity-7",
    status: "ineligible",
    reason: "Presença mínima não atingida.",
  },
]

export const initialState = {
  organizations,
  users,
  events,
  activities,
  registrations,
  payments,
  notifications,
  certificates,
}
