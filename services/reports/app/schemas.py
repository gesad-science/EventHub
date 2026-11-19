import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class Overview(BaseModel):
    totalEvents: int
    publishedEvents: int
    registrations: int
    confirmedRegistrations: int
    registeredUsers: int
    activityRegistrations: int
    activityConfirmedRegistrations: int
    activityCheckins: int
    certificates: int
    occupancyRate: float
    capacity: int
    occupiedSeats: int
    reservedSeats: int
    availableSeats: int
    unlimitedEvents: int
    approvedPayments: int
    revenue: float
    grossRevenue: float
    refunds: float
    checkins: int
    attendanceRate: float


class TrendPoint(BaseModel):
    date: str
    label: str
    registrations: int
    checkins: int


class TargetMetrics(BaseModel):
    id: uuid.UUID
    eventId: uuid.UUID
    kind: Literal["event", "activity"]
    title: str
    status: str
    startsAt: datetime
    endsAt: datetime
    active: bool
    capacity: int | None
    occupied: int
    reserved: int
    available: int | None
    registrations: int
    confirmedRegistrations: int
    waitlisted: int
    checkins: int
    occupancyRate: float
    attendanceRate: float
    certificates: int


class PaymentMetrics(BaseModel):
    confirmed: int
    declined: int
    refunded: int
    pending: int


class Dashboard(BaseModel):
    overview: Overview
    trend: list[TrendPoint]
    targets: list[TargetMetrics]
    payments: PaymentMetrics
    generatedAt: datetime
    lastProjectedAt: datetime | None
    registrationsWithoutDate: int
    timezone: Literal["UTC"]
    periodDays: Literal[30]
    streamConnected: bool
