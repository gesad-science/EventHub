import type {
  Activity,
  Certificate,
  CheckinRecord,
  DashboardMetrics,
  DemoScenario,
  Event,
  Notification,
  Payment,
  Registration,
  User,
} from "@/types/domain"

export class ServiceError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
    public retryable = false,
  ) {
    super(message)
  }
}

export type RegistrationInput = Pick<User, "name" | "email"> & { password: string } & (
  | { role: "participant" }
  | { role: "organizer"; organizationName: string }
)

export interface IdentityService {
  login(email: string, password: string): Promise<User>
  register(
    input: RegistrationInput,
  ): Promise<User>
  getMe(): Promise<User | null>
  updateMe(input: Partial<User>): Promise<User>
  logout(): Promise<void>
}

export interface CatalogService {
  listEvents(query?: string): Promise<Event[]>
  listManagedEvents(): Promise<Event[]>
  getEvent(id: string): Promise<Event>
  getManagedEvent(id: string): Promise<Event>
  getActivity(id: string): Promise<Activity>
  listActivities(eventId: string): Promise<Activity[]>
  listManagedActivities(eventId: string): Promise<Activity[]>
  saveEvent(input: Partial<Event> & Pick<Event, "name">): Promise<Event>
  setEventStatus(id: string, status: Event["status"]): Promise<Event>
  saveActivity(
    eventId: string,
    input: Partial<Activity> & Pick<Activity, "name">,
  ): Promise<Activity>
}

export interface RegistrationService {
  create(targetId: string, idempotencyKey: string): Promise<Registration>
  configureEventSeats(eventId: string, capacity: number | null, occupied: number): Promise<void>
  configureActivityCapacity(activityId: string, capacity: number | null): Promise<void>
  listMine(): Promise<Registration[]>
  listAll(): Promise<Registration[]>
  get(id: string): Promise<Registration>
  cancel(id: string): Promise<Registration>
}

export interface PaymentService {
  listAll(): Promise<Payment[]>
}

export interface NotificationService {
  listMine(): Promise<Notification[]>
  markRead(id: string): Promise<Notification>
}

export interface CheckinService {
  list(targetId: string): Promise<CheckinRecord[]>
  get(registrationId: string): Promise<CheckinRecord>
  register(registrationId: string): Promise<CheckinRecord>
}

export interface CertificateService {
  remove(id: string): Promise<void>
  issue(input: { participantId: string; targetId: string }): Promise<Certificate & { created: boolean }>
  targets(): Promise<Array<{ id: string; eventId: string; kind: "event" | "activity"; title: string; endsAt: string; status: string }>>
  participants(targetId: string): Promise<Array<{ id: string; name: string; email: string }>>
  listMine(): Promise<Certificate[]>
  listAll(): Promise<Certificate[]>
  get(id: string): Promise<Certificate>
  downloadImage(id: string): Promise<Blob>
}

export interface ReportService {
  overview(): Promise<DashboardMetrics>
  trend(): Promise<Array<{
    label: string
    registrations: number
    checkins: number
  }>>
}

export interface DemoService {
  setScenario(scenario: DemoScenario): Promise<void>
  getScenario(): DemoScenario
  reset(): Promise<void>
}

export interface Services {
  identity: IdentityService
  catalog: CatalogService
  registration: RegistrationService
  payment: PaymentService
  notification: NotificationService
  checkin: CheckinService
  certificate: CertificateService
  report: ReportService
  demo: DemoService
}
