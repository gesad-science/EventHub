import { z } from "zod"
import type { ReportService } from "@/services/contracts"
import { request } from "./client"

const count = z.number().int().nonnegative()
const dashboardSchema = z.object({
  overview: z.object({
    totalEvents: count, publishedEvents: count, registrations: count,
    confirmedRegistrations: count, registeredUsers: count, activityRegistrations: count,
    activityConfirmedRegistrations: count, activityCheckins: count, certificates: count,
    occupancyRate: z.number(), capacity: count, occupiedSeats: count, reservedSeats: count,
    availableSeats: count, unlimitedEvents: count, approvedPayments: count,
    revenue: z.number(), grossRevenue: z.number(), refunds: z.number(),
    checkins: count, attendanceRate: z.number(),
  }),
  trend: z.array(z.object({ date: z.string(), label: z.string(), registrations: count, checkins: count })),
  targets: z.array(z.object({
    id: z.string(), eventId: z.string(), kind: z.enum(["event", "activity"]), title: z.string(),
    status: z.string(), startsAt: z.string(), endsAt: z.string(), active: z.boolean(),
    capacity: count.nullable(), occupied: count, reserved: count, available: count.nullable(),
    registrations: count, confirmedRegistrations: count, waitlisted: count, checkins: count,
    certificates: count,
    occupancyRate: z.number(), attendanceRate: z.number(),
  })),
  payments: z.object({ confirmed: count, declined: count, refunded: count, pending: count }),
  generatedAt: z.string(), lastProjectedAt: z.string().nullable(), streamConnected: z.boolean(),
  registrationsWithoutDate: count, timezone: z.literal("UTC"), periodDays: z.literal(30),
})

export const reportService: ReportService = {
  async dashboard() {
    return dashboardSchema.parse(await request("/api/v1/reports/dashboard"))
  },
}
