import type { Activity, Certificate, Notification, Payment, Registration, User } from "@/types/domain"

export const initialState = {
  users: [] as User[],
  activities: [] as Activity[],
  registrations: [] as Registration[],
  payments: [] as Payment[],
  notifications: [] as Notification[],
  certificates: [] as Certificate[],
}
