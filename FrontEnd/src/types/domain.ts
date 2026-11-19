export type Role = "participant" | "organizer"
export type EventStatus = "draft" | "published" | "cancelled"
export type RegistrationStatus = "confirmed" | "pending_payment" | "pending_catalog" | "waitlisted" | "cancelled" | "expired" | "declined"
export type PaymentStatus = "pending" | "confirmed" | "declined" | "expired" | "cancelled" | "refund_pending" | "refunded"

export interface User {
  id: string
  name: string
  email: string
  role: Role
  organizationIds?: string[]
  phone?: string
  institution?: string
}

export interface Organization {
  id: string
  name: string
  acronym: string
}

export interface Event {
  id: string
  organizationId: string
  name: string
  description: string
  category: string
  modality: "Presencial" | "Online" | "Híbrido"
  location: string
  venue?: string
  city?: string
  onlineUrl?: string
  startDate: string
  endDate: string
  status: EventStatus
  cover: string
  featured?: boolean
  capacity: number | null
  occupied: number
  reserved: number
  available: number | null
  price: number
  waitlistEnabled?: boolean
}

export interface Activity {
  id: string
  eventId: string
  name: string
  description: string
  speaker: string
  location: string
  startsAt: string
  endsAt: string
  price: number
  capacity: number | null
  available: number | null
  registrationStatus?: string
  waitlistEnabled?: boolean
}

export interface Registration {
  id: string
  participantId: string
  activityId: string | null
  eventId: string
  kind: "event" | "activity"
  price: number
  status: RegistrationStatus
  createdAt: string
  expiresAt?: string
  checkedIn?: boolean
  /** Página de pagamento do provedor, enquanto a inscrição aguarda pagamento. */
  checkoutUrl?: string
}

export interface Payment {
  id: string
  registrationId: string
  amount: number
  currency?: string
  status: PaymentStatus
  createdAt: string
}

export interface CheckinRecord {
  registrationId: string
  participantId: string
  participantName: string
  participantEmail: string
  eventId: string
  targetId: string
  kind: "event" | "activity"
  status: string
  checkinStatus: "none" | "pending" | "confirmed" | "rejected"
  reason?: string | null
  checkedInAt?: string | null
}

export interface Notification {
  id: string
  userId: string
  title: string
  message: string
  type: "registration" | "payment" | "event" | "certificate"
  read: boolean
  createdAt: string
}

export interface Certificate {
  id: string
  participantId: string
  activityId: string
  status: "available" | "pending" | "ineligible"
  reason?: string
  issuedAt?: string
  code?: string
  title?: string
  eventTitle?: string
  participantName?: string
}

export interface DashboardMetrics {
  totalEvents: number
  publishedEvents: number
  registrations: number
  occupancyRate: number
  approvedPayments: number
  revenue: number
  checkins: number
  attendanceRate: number
  confirmedRegistrations: number
  registeredUsers: number
  activityRegistrations: number
  activityConfirmedRegistrations: number
  activityCheckins: number
  certificates: number
  capacity: number
  occupiedSeats: number
  reservedSeats: number
  availableSeats: number
  unlimitedEvents: number
  grossRevenue: number
  refunds: number
}

export interface ReportDashboard {
  overview: DashboardMetrics
  trend: Array<{ date: string; label: string; registrations: number; checkins: number }>
  targets: Array<{
    id: string; eventId: string; kind: "event" | "activity"; title: string; status: string
    startsAt: string; endsAt: string; active: boolean; capacity: number | null
    occupied: number; reserved: number; available: number | null; registrations: number
    confirmedRegistrations: number; waitlisted: number; checkins: number
    certificates: number
    occupancyRate: number; attendanceRate: number
  }>
  payments: { confirmed: number; declined: number; refunded: number; pending: number }
  generatedAt: string
  lastProjectedAt: string | null
  streamConnected: boolean
  registrationsWithoutDate: number
  timezone: "UTC"
  periodDays: 30
}

export type DemoScenario = "normal" | "notification_failure" | "service_unavailable" | "timeout"
