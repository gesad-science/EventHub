import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

export type Transaction = Prisma.TransactionClient;
export interface Snapshot {
  id: string; kind: 'event' | 'activity'; event_id: string; org_id: string;
  title: string; price: Prisma.Decimal; capacity: number | null;
  occupied: number; reserved: number; version: number; status: string;
  ends_at: Date; registration_status: string; opens_at: Date | null; closes_at: Date | null;
  source_updated_at: Date;
  starts_at: Date; waitlist_enabled: boolean;
}
export interface RegistrationRow {
  id: string; user_id: string; target_id: string; event_id: string;
  kind: 'event' | 'activity'; status: string; price: Prisma.Decimal;
  created_at: Date; expires_at: Date | null; checked_in: boolean;
  request_id: string | null; payment_id: string | null; payment_accepted_at: Date | null; queue_order: bigint;
  checkout_url: string | null; checkout_attempted_at: Date | null;
}
export interface ChargeRow extends RegistrationRow { org_id: string; title: string }

// Inscrição paga reservada que ainda não tem cobrança no Payment.
const awaitingCheckout = Prisma.sql`r.status = 'pending_payment' AND r.price > 0 AND r.checkout_url IS NULL
  AND r.payment_id IS NULL AND r.payment_accepted_at IS NULL AND r.expires_at > now()`;

@Injectable()
export class RegistrationRepository extends PrismaClient implements OnModuleDestroy {
  async onModuleDestroy() { await this.$disconnect(); }

  async replayRegistrations() {
    await this.$executeRaw`
      INSERT INTO outbox_events(event_id, type, envelope)
      SELECT event_id, type, jsonb_build_object(
        'eventId', event_id, 'type', type, 'version', 1,
        'occurredAt', statement_timestamp(), 'traceparent', NULL,
        'payload', jsonb_build_object('id', id, 'participantId', user_id,
          'eventId', event_id_source, 'activityId', CASE WHEN kind = 'activity' THEN target_id END,
          'kind', kind, 'status', status, 'createdAt', created_at))
      FROM (SELECT gen_random_uuid() AS event_id, 'registration.updated' AS type,
        id, user_id, event_id AS event_id_source, target_id, kind, status, created_at
        FROM registrations) snapshot`;
    await this.$executeRaw`
      INSERT INTO outbox_events(event_id, type, envelope)
      SELECT message_id, 'registration.seats.changed', jsonb_build_object(
        'eventId', message_id, 'type', 'registration.seats.changed', 'version', 1,
        'occurredAt', statement_timestamp(), 'traceparent', NULL,
        'payload', jsonb_build_object('targetId', id, 'eventId', event_id, 'kind', kind,
          'capacity', capacity, 'occupied', occupied, 'reserved', reserved - hidden,
          'pendingPayment', hidden, 'revision', version))
      FROM (SELECT gen_random_uuid() AS message_id, s.*,
        (SELECT count(*)::int FROM registrations r
          WHERE r.target_id=s.id AND r.status='pending_payment') AS hidden FROM snapshots s) snapshot`;
  }

  async projectAttendance(db: Transaction, value: {
    registrationId: string; participantId: string; targetId: string; eventId: string;
  }) {
    await db.$executeRaw`UPDATE registrations SET checked_in = true
      WHERE id = ${value.registrationId}::uuid AND user_id = ${value.participantId}::uuid
      AND target_id = ${value.targetId}::uuid AND event_id = ${value.eventId}::uuid`;
  }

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
      AND status IN ('confirmed', 'pending_payment', 'pending_catalog', 'waitlisted')`;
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
      INSERT INTO registrations(user_id, target_id, event_id, kind, price, status, expires_at, checkout_attempted_at)
      VALUES (${user}::uuid, ${snapshot.id}::uuid, ${snapshot.event_id}::uuid, ${snapshot.kind},
      ${snapshot.price}, ${status}, CASE WHEN ${status} IN ('pending_payment', 'pending_catalog') THEN now() + interval '15 minutes' END,
      CASE WHEN ${status} = 'pending_payment' THEN now() END)
      RETURNING *`;
    return rows[0];
  }

  async outbox(db: Transaction, type: string, payload: unknown, traceparent: string | null = null) {
    const envelope = { eventId: crypto.randomUUID(), type, version: 1,
      occurredAt: new Date().toISOString(), traceparent, payload };
    await db.$executeRaw`INSERT INTO outbox_events(event_id, type, envelope)
      VALUES (${envelope.eventId}::uuid, ${type}, ${JSON.stringify(envelope)}::jsonb)`;
    return envelope.eventId;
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
      AND event_id = ${registration.event_id}::uuid AND status IN ('confirmed', 'pending_payment', 'pending_catalog', 'waitlisted')
      AND (${registration.kind} = 'event' OR id = ${registration.id}::uuid) ORDER BY kind, id FOR UPDATE`;
  }
  async setStatus(db: Transaction, id: string, status: string) {
    await db.$executeRaw`UPDATE registrations SET status = ${status} WHERE id = ${id}::uuid`;
  }
  async confirmedCount(db: Transaction, target: string) {
    const rows = await db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM registrations
      WHERE target_id = ${target}::uuid AND status IN ('confirmed', 'pending_catalog')`;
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
      AND status IN ('confirmed', 'pending_payment', 'pending_catalog', 'waitlisted') ORDER BY kind, id FOR UPDATE`;
  }
  async lockExpiringEvent(db: Transaction) {
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT s.id FROM snapshots s WHERE s.kind = 'event'
      AND EXISTS (SELECT 1 FROM registrations r WHERE r.event_id = s.id AND r.status IN ('pending_payment', 'pending_catalog') AND r.expires_at <= now())
      ORDER BY s.id FOR UPDATE SKIP LOCKED LIMIT 1`;
    return rows[0];
  }
  lockExpiredRegistrations(db: Transaction, eventId: string) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations r WHERE r.event_id = ${eventId}::uuid
      AND r.status IN ('pending_payment', 'pending_catalog', 'waitlisted') AND (r.expires_at <= now() OR EXISTS (
        SELECT 1 FROM registrations parent WHERE parent.event_id = r.event_id AND parent.user_id = r.user_id
        AND parent.kind = 'event' AND parent.status IN ('pending_payment', 'pending_catalog') AND parent.expires_at <= now()
      )) ORDER BY kind, id FOR UPDATE SKIP LOCKED`;
  }
  async saveCatalogSnapshot(db: Transaction, value: {
    id: string; kind: string; eventId: string; orgId: string; title: string; price: number;
    capacity: number | null; occupied: number; status: string; endsAt: Date;
    opensAt: Date | null; closesAt: Date | null; updatedAt: string; registrationRequired?: boolean;
    startsAt?: Date; waitlistEnabled?: boolean;
  }, existing: boolean) {
    const registrationStatus = value.registrationRequired === false ? 'NOT_REQUIRED' : 'OPEN';
    if (!existing) {
      await db.$executeRaw`INSERT INTO snapshots(id, kind, event_id, org_id, title, price, capacity, occupied, status,
        ends_at, opens_at, closes_at, source_updated_at, registration_status, starts_at, waitlist_enabled)
        VALUES (${value.id}::uuid, ${value.kind}, ${value.eventId}::uuid, ${value.orgId}::uuid, ${value.title},
        ${value.price}, ${value.capacity}, ${value.occupied}, ${value.status}, ${value.endsAt},
        ${value.opensAt}, ${value.closesAt}, ${value.updatedAt}::timestamptz, ${registrationStatus},
        ${value.startsAt ?? value.endsAt}, ${value.waitlistEnabled ?? false})`;
      return 1;
    } else {
      return db.$executeRaw`UPDATE snapshots SET title = ${value.title}, price = ${value.price},
        status = ${value.status}, ends_at = ${value.endsAt}, opens_at = ${value.opensAt},
        closes_at = ${value.closesAt}, source_updated_at = ${value.updatedAt}::timestamptz,
        registration_status = ${registrationStatus},
        starts_at = ${value.startsAt ?? value.endsAt}, waitlist_enabled = ${value.waitlistEnabled ?? false},
        version = version + 1 WHERE id = ${value.id}::uuid
        AND source_updated_at <= ${value.updatedAt}::timestamptz`;
    }
  }

  async hiddenReservations(db: Transaction, id: string) {
    const rows = await db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM registrations
      WHERE target_id = ${id}::uuid AND status = 'pending_payment'`;
    return rows[0].total;
  }
  async requestCatalog(db: Transaction, id: string, requestId: string) {
    await db.$executeRaw`UPDATE registrations SET status = 'pending_catalog', request_id = ${requestId}::uuid,
      expires_at = now() + interval '15 minutes' WHERE id = ${id}::uuid`;
  }
  async promote(db: Transaction, id: string, status: string) {
    await db.$executeRaw`UPDATE registrations SET status = ${status}, expires_at = now() + interval '15 minutes',
      checkout_url = NULL, checkout_attempted_at = NULL WHERE id = ${id}::uuid`;
    return this.findRegistration(db, id);
  }
  async recoverExpired(db: Transaction, id: string, status: string, paymentId: string) {
    const rows = await db.$queryRaw<RegistrationRow[]>`UPDATE registrations
      SET status = ${status}, payment_id = ${paymentId}::uuid, payment_accepted_at = now(),
        expires_at = now() + interval '15 minutes'
      WHERE id = ${id}::uuid AND status = 'expired' AND payment_id IS NULL RETURNING *`;
    return rows[0];
  }
  dependents(db: Transaction, parent: RegistrationRow) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE event_id = ${parent.event_id}::uuid
      AND user_id = ${parent.user_id}::uuid AND kind = 'activity' AND status = 'pending_payment'
      ORDER BY id FOR UPDATE`;
  }
  async paymentResult(db: Transaction, row: RegistrationRow, paymentId: string, accepted: boolean) {
    const inserted = await db.$executeRaw`INSERT INTO payment_results(payment_id, registration_id, outcome)
      VALUES (${paymentId}::uuid, ${row.id}::uuid, ${accepted ? 'confirmed' : 'declined'}) ON CONFLICT DO NOTHING`;
    if (inserted && row.status === 'pending_payment' && !row.payment_id) {
      await db.$executeRaw`UPDATE registrations SET payment_id = ${paymentId}::uuid,
        payment_accepted_at = CASE WHEN ${accepted} THEN now() END WHERE id = ${row.id}::uuid`;
    }
    return inserted;
  }
  async lockWaitingEvent(db: Transaction) {
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT s.id FROM snapshots s
      WHERE s.kind = 'event' AND EXISTS (
        SELECT 1 FROM registrations r JOIN snapshots t ON t.id = r.target_id
        WHERE r.event_id = s.id AND r.status = 'waitlisted' AND (
          s.status <> 'PUBLISHED' OR s.ends_at <= now()
          OR t.status <> CASE WHEN t.kind = 'event' THEN 'PUBLISHED' ELSE 'SCHEDULED' END
          OR t.ends_at <= now() OR (t.kind = 'activity'
            AND (t.closes_at <= now() OR t.opens_at > now() OR t.registration_status <> 'OPEN'))
          OR ((t.capacity IS NULL OR t.occupied + t.reserved < t.capacity)
            AND NOT EXISTS (SELECT 1 FROM registrations older WHERE older.target_id = r.target_id
              AND older.status = 'waitlisted' AND older.queue_order < r.queue_order)
            AND (
              EXISTS (SELECT 1 FROM registrations parent WHERE parent.target_id = s.id
                AND parent.user_id = r.user_id AND parent.status IN ('confirmed', 'pending_payment', 'pending_catalog'))
              OR ((s.capacity IS NULL OR s.occupied + s.reserved < s.capacity)
                AND NOT EXISTS (SELECT 1 FROM registrations parent WHERE parent.target_id = s.id
                  AND parent.user_id = r.user_id AND parent.status = 'waitlisted' AND parent.id <> r.id)
                AND (r.kind = 'event' OR NOT EXISTS (SELECT 1 FROM registrations parent
                  WHERE parent.target_id = s.id AND parent.status = 'waitlisted')))
            ))
        ))
      ORDER BY s.id FOR UPDATE SKIP LOCKED LIMIT 1`;
    return rows[0];
  }
  waiting(db: Transaction, eventId: string) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations WHERE event_id = ${eventId}::uuid
      AND status = 'waitlisted' ORDER BY queue_order FOR UPDATE`;
  }
  async hasWaiting(db: Transaction, targetId: string) {
    const rows = await db.$queryRaw<{ present: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM registrations WHERE target_id = ${targetId}::uuid AND status = 'waitlisted') AS present`;
    return rows[0].present;
  }
  // A inscrição pedida e a do evento pai, quando ainda precisam de cobrança.
  dueCharges(db: Transaction, registration: RegistrationRow) {
    return db.$queryRaw<ChargeRow[]>`SELECT r.*, s.org_id, s.title FROM registrations r
      JOIN snapshots s ON s.id = r.target_id
      WHERE r.user_id = ${registration.user_id}::uuid AND r.event_id = ${registration.event_id}::uuid
      AND (r.id = ${registration.id}::uuid OR r.kind = 'event') AND ${awaitingCheckout}
      ORDER BY r.kind DESC, r.id`;
  }
  // Promovidas da fila ou cobranças que falharam fora de uma requisição. O prazo evita disputar
  // com a requisição que acabou de reservar a vaga e ainda está chamando o Payment.
  claimCheckouts(limit: number) {
    return this.$queryRaw<ChargeRow[]>`WITH due AS (
        SELECT r.id FROM registrations r WHERE ${awaitingCheckout}
        AND (r.checkout_attempted_at IS NULL OR r.checkout_attempted_at < now() - interval '10 seconds')
        ORDER BY r.expires_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      UPDATE registrations r SET checkout_attempted_at = now() FROM due, snapshots s
      WHERE r.id = due.id AND s.id = r.target_id RETURNING r.*, s.org_id, s.title`;
  }
  async attachCheckout(db: Transaction, id: string, url: string) {
    const rows = await db.$queryRaw<RegistrationRow[]>`UPDATE registrations SET checkout_url = ${url}
      WHERE id = ${id}::uuid AND status = 'pending_payment' AND checkout_url IS NULL RETURNING *`;
    return rows[0];
  }
  lockRegistrations(db: Transaction, ids: string[]) {
    return db.$queryRaw<RegistrationRow[]>`SELECT * FROM registrations
      WHERE id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY kind, id FOR UPDATE`;
  }
  async forgetKey(db: Transaction, user: string, key: string) {
    await db.$executeRaw`DELETE FROM idempotency_keys WHERE user_id = ${user}::uuid AND key = ${key}`;
  }
}
