import { createBrowserRouter } from "react-router"
import { AppLayout, PublicLayout } from "@/components/layout"
import { RequireAuth } from "./guards"
import {
  ActivityDetailPage,
  EventDetailPage,
  EventsPage,
  HomePage,
  LoginPage,
  RegisterPage,
} from "@/pages/public"
import {
  CertificatesPage,
  CheckoutPage,
  NotificationsPage,
  ParticipantDashboard,
  ProfilePage,
  RegistrationsPage,
} from "@/pages/participant"
import {
  CheckinPage,
  EventFormPage,
  ManageActivitiesPage,
  ManageEventsPage,
  OrganizerCertificatesPage,
  OrganizerDashboard,
  OrganizerRegistrationsPage,
  PaymentsPage,
  ReportsPage,
} from "@/pages/organizer"
import { ForbiddenPage, NotFoundPage } from "@/pages/errors"
import { TargetCheckinPage } from "@/pages/checkin"

export const router = createBrowserRouter(
  [
    {
      Component: PublicLayout,
      children: [
        { index: true, Component: HomePage },
        { path: "eventos", Component: EventsPage },
        { path: "eventos/:eventId", Component: EventDetailPage },
        { path: "atividades/:activityId", Component: ActivityDetailPage },
        { path: "login", Component: LoginPage },
        { path: "cadastro", Component: RegisterPage },
      ],
    },
    {
      Component: () => <RequireAuth role="participant" />,
      children: [
        {
          Component: () => <RequireAuth role="participant" />,
          children: [
            {
              Component: AppLayout,
              children: [
                { path: "app", Component: ParticipantDashboard },
                { path: "app/inscricoes", Component: RegistrationsPage },
                {
                  path: "app/inscricoes/:registrationId",
                  Component: RegistrationsPage,
                },
                {
                  path: "app/pagamentos/:registrationId",
                  Component: CheckoutPage,
                },
                { path: "app/certificados", Component: CertificatesPage },
                {
                  path: "app/certificados/:certificateId",
                  Component: CertificatesPage,
                },
                { path: "app/notificacoes", Component: NotificationsPage },
                { path: "app/perfil", Component: ProfilePage },
              ],
            },
          ],
        },
      ],
    },
    {
      Component: () => <RequireAuth role="organizer" />,
      children: [
        {
          Component: () => <RequireAuth role="organizer" />,
          children: [
            {
              Component: () => <AppLayout organizer />,
              children: [
                { path: "organizador", Component: OrganizerDashboard },
                { path: "organizador/eventos", Component: ManageEventsPage },
                { path: "organizador/eventos/novo", Component: EventFormPage },
                {
                  path: "organizador/eventos/:eventId",
                  Component: EventFormPage,
                },
                {
                  path: "organizador/eventos/:eventId/editar",
                  Component: EventFormPage,
                },
                {
                  path: "organizador/eventos/:eventId/atividades",
                  Component: ManageActivitiesPage,
                },
                {
                  path: "organizador/eventos/:eventId/atividades/nova",
                  Component: ManageActivitiesPage,
                },
                {
                  path: "organizador/eventos/:eventId/inscricoes",
                  Component: OrganizerRegistrationsPage,
                },
                {
                  path: "organizador/inscricoes",
                  Component: OrganizerRegistrationsPage,
                },
                { path: "organizador/checkin", Component: CheckinPage },
                { path: "organizador/checkin/:targetId", Component: TargetCheckinPage },
                { path: "organizador/pagamentos", Component: PaymentsPage },
                {
                  path: "organizador/certificados",
                  Component: OrganizerCertificatesPage,
                },
                { path: "organizador/relatorios", Component: ReportsPage },
              ],
            },
          ],
        },
      ],
    },
    { path: "403", Component: ForbiddenPage },
    { path: "*", Component: NotFoundPage },
  ].map((route) => {
    // Data Router keeps guards and layouts declarative. The role metadata is
    // enforced below by wrapper routes so public components never perform auth.
    return route
  }),
)
