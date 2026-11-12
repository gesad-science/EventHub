import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

export type Transaction = Prisma.TransactionClient;
export interface Snapshot {
  id: string; kind: 'event' | 'activity'; event_id: string; org_id: string;
  title: string; price: Prisma.Decimal; capacity: number | null;
  occupied: number; reserved: number; version: number; status: string;
  ends_at: Date; registration_status: string; opens_at: Date | null; closes_at: Date | null;
  source_updated_at: Date;
}
export interface RegistrationRow {
  id: string; user_id: string; target_id: string; event_id: string;
  kind: 'event' | 'activity'; status: string; price: Prisma.Decimal;
  created_at: Date; expires_at: Date | null; checked_in: boolean;
}

@Injectable()
export class RegistrationRepository extends PrismaClient implements OnModuleDestroy {
  async onModuleDestroy() { await this.$disconnect(); }

  transact<T>(work: (db: Transaction) => Promise<T>) {
    return this.$transaction(work, { timeout: 15000, maxWait: 15000 });
  }

  async snapshot(db: Transaction, id: string, lock = false) {
    const rows = lock
      ? await db.$queryRaw<Snapshot[]>`SELECT * FROM snapshots WHERE id = ${id}::uuid FOR UPDATE`
      : await db.$queryRaw<Snapshot[]>`SELECT * FROM snapshots WHERE id = ${id}::uuid`;
    return rows[0];
  }

  async lockCatalogEvent(db: Transaction, id: string) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'catalog:' + id}))`;
    await this.snapshot(db, id, true);
  }

  async active(db: Transaction, user: string, target: string) {
    const rows = await db.$queryRaw<RegistrationRow[]>`
      SELECT * FROM registrations WHERE user_id = ${user}::uuid AND target_id = ${target}::uuid
      AND status IN ('confirmed', 'pending_payment')`;
    return rows[0];
  }

  async seats(db: Transaction, target: string, occupiedDelta: number, reservedDelta: number) {
    const rows = await db.$queryRaw<Snapshot[]>`
      UPDATE snapshots SET occupied = occupied + ${occupiedDelta}, reserved = reserved + ${reservedDelta},
      version = version + 1 WHERE id = ${target}::uuid
      AND occupied + ${occupiedDelta} >= 0 AND reserved + ${reservedDelta} >= 0
      AND (capacity IS NULL OR occupied + reserved + ${occupiedDelta} + ${reservedDelta} <= capacity)
      RETURNING *`;
    return rows[0];
  }

  async insert(db: Transaction, user: string, snapshot: Snapshot, status: string) {
    const rows = await db.$queryRaw<RegistrationRow[]>`
      INSERT INTO registrations(user_id, target_id, event_id, kind, price, status, expires_at)
      VALUES (${user}::uuid, ${snapshot.id}::uuid, ${snapshot.event_id}::uuid, ${snapshot.kind},
      ${snapshot.price}, ${status}, CASE WHEN ${status} = 'pending_payment' THEN now() + interval '15 minutes' END)
      RETURNING *`;
    return rows[0];
  }

  async outbox(db: Transaction, type: string, payload: unknown, traceparent: string | null = null) {
    const envelope = { eventId: crypto.randomUUID(), type, version: 1,
      occurredAt: new Date().toISOString(), traceparent, payload };
    await db.$executeRaw`INSERT INTO outbox_events(event_id, type, envelope)
      VALUES (${envelope.eventId}::uuid, ${type}, ${JSON.stringify(envelope)}::jsonb)`;
  }

  async lockIdempotency(db: Transaction, user: string, key: string) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user + ':' + key}))`;
  }
  async previousKey(db: Transaction, user: string, key: string) {
    const rows = await db.$queryRaw<{ target_id: string; registration_id: string }[]>`
      SELECT * FROM idempotency_keys WHERE user_id = ${user}::uuid AND key = ${key}`;
    return rows[0];
  }
  async rememberKey(db: Transaction, user: string, key: string, target: string, registration: string) {
    await db.$executeRaw`INSERT INTO idempotency_keys(user_id, key, target_id, registration_id)
      VALUES (${user}::uuid, ${key}, ${target}::uuid, ${registration}::uuid)`;
  }
  async findRegistration(db: Transaction, id: string, user?: string) {
    const rows = user
      ? await db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE id = ${id}::uuid AND user_id = ${user}::uuid`
      : await db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE id = ${id}::uuid`;
    return rows[0];
  }
  listForUser(user: string) {
    return this.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE user_id = ${user}::uuid ORDER BY created_at DESC`;
  }
  listForOrganization(org: string) {
    return this.$queryRaw<RegistrationRow[]>`SELECT r.* FROM registrations r JOIN snapshots s ON s.id = r.target_id
      WHERE s.org_id = ${org}::uuid ORDER BY r.created_at DESC`;
  }
  lockCancellations(db: Transaction, user: string, registration: RegistrationRow) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE user_id = ${user}::uuid
      AND event_id = ${registration.event_id}::uuid AND status IN ('confirmed', 'pending_payment')
      AND (${registration.kind} = 'event' OR id = ${registration.id}::uuid) ORDER BY kind, id FOR UPDATE`;
  }
  async setStatus(db: Transaction, id: string, status: string) {
    await db.$executeRaw`UPDATE registrations SET status = ${status} WHERE id = ${id}::uuid`;
  }
  async confirmedCount(db: Transaction, target: string) {
    const rows = await db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM registrations
      WHERE target_id = ${target}::uuid AND status = 'confirmed'`;
    return rows[0].total;
  }
  async configureSeats(db: Transaction, id: string, capacity: number | null, occupied: number) {
    await db.$executeRaw`UPDATE snapshots SET capacity = ${capacity}, occupied = ${occupied}, version = version + 1 WHERE id = ${id}::uuid`;
    return this.snapshot(db, id);
  }
  async claimProcessed(db: Transaction, id: string) {
    return db.$executeRaw`INSERT INTO processed_events(event_id) VALUES (${id}::uuid) ON CONFLICT DO NOTHING`;
  }
  async pendingOutbox(db: Transaction) {
    const rows = await db.$queryRaw<{ id: bigint; type: string; envelope: unknown }[]>`
      SELECT * FROM outbox_events WHERE published_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`;
    return rows[0];
  }
  async markPublished(db: Transaction, id: bigint) {
    await db.$executeRaw`UPDATE outbox_events SET published_at = now() WHERE id = ${id}`;
  }
  lockCatalogCancellations(db: Transaction, kind: string, eventId: string, targetId: string) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations
      WHERE (${kind} = 'event' AND event_id = ${eventId}::uuid OR target_id = ${targetId}::uuid)
      AND status IN ('confirmed', 'pending_payment') ORDER BY kind, id FOR UPDATE`;
  }
  async lockExpiringEvent(db: Transaction) {
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT s.id FROM snapshots s WHERE s.kind = 'event'
      AND EXISTS (SELECT 1 FROM registrations r WHERE r.event_id = s.id AND r.status = 'pending_payment' AND r.expires_at <= now())
      ORDER BY s.id FOR UPDATE SKIP LOCKED LIMIT 1`;
    return rows[0];
  }
  lockExpiredRegistrations(db: Transaction, eventId: string) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations r WHERE r.event_id = ${eventId}::uuid
      AND r.status = 'pending_payment' AND (r.expires_at <= now() OR EXISTS (
        SELECT 1 FROM registrations parent WHERE parent.event_id = r.event_id AND parent.user_id = r.user_id
        AND parent.kind = 'event' AND parent.status = 'pending_payment' AND parent.expires_at <= now()
      )) ORDER BY kind, id FOR UPDATE SKIP LOCKED`;
  }
  async saveCatalogSnapshot(db: Transaction, value: {
    id: string; kind: string; eventId: string; orgId: string; title: string; price: number;
    capacity: number | null; occupied: number; status: string; endsAt: Date;
    opensAt: Date | null; closesAt: Date | null; updatedAt: string; registrationRequired?: boolean;
  }, existing: boolean) {
    const registrationStatus = value.registrationRequired === false ? 'NOT_REQUIRED' : 'OPEN';
    if (!existing) {
      await db.$executeRaw`INSERT INTO snapshots(id, kind, event_id, org_id, title, price, capacity, occupied, status,
        ends_at, opens_at, closes_at, source_updated_at, registration_status)
        VALUES (${value.id}::uuid, ${value.kind}, ${value.eventId}::uuid, ${value.orgId}::uuid, ${value.title},
        ${value.price}, ${value.capacity}, ${value.occupied}, ${value.status}, ${value.endsAt},
        ${value.opensAt}, ${value.closesAt}, ${value.updatedAt}::timestamptz, ${registrationStatus})`;
      return 1;
    } else {
      return db.$executeRaw`UPDATE snapshots SET title = ${value.title}, price = ${value.price},
        status = ${value.status}, ends_at = ${value.endsAt}, opens_at = ${value.opensAt},
        closes_at = ${value.closesAt}, source_updated_at = ${value.updatedAt}::timestamptz,
        registration_status = ${registrationStatus},
        version = version + 1 WHERE id = ${value.id}::uuid
        AND source_updated_at <= ${value.updatedAt}::timestamptz`;
    }
  }
}
