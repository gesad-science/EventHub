import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { RegistrationRepository, RegistrationRow, Snapshot, Transaction } from './repository';

export interface Actor { id: string; roles: string[]; orgId: string | null }
export function registrationDto(row: RegistrationRow) {
  return { id: row.id, participantId: row.user_id, eventId: row.event_id,
    activityId: row.kind === 'activity' ? row.target_id : null, kind: row.kind,
    status: row.status, price: Number(row.price), createdAt: row.created_at,
    expiresAt: row.expires_at, checkedIn: row.checked_in,
    checkoutUrl: row.status === 'pending_payment' ? row.checkout_url ?? null : null };
}
export function toCents(price: unknown) {
  return Math.round(Number(price) * 100);
}
// Payload dos eventos registration.*: os consumidores (ex.: Payment) correlacionam por registrationId.
export function registrationEvent(row: RegistrationRow) {
  return { registrationId: row.id, ...registrationDto(row) };
}

@Injectable()
export class RegistrationService {
  constructor(private readonly repo: RegistrationRepository) {}

  async project(db: Transaction, snapshot: Snapshot) {
    const hidden = await this.repo.hiddenReservations(db, snapshot.id);
    await this.repo.outbox(db, 'registration.seats.changed', {
      targetId: snapshot.id, kind: snapshot.kind, eventId: snapshot.event_id,
      capacity: snapshot.capacity, occupied: snapshot.occupied, reserved: snapshot.reserved - hidden,
      pendingPayment: hidden,
      available: snapshot.capacity === null ? null : snapshot.capacity - snapshot.occupied - snapshot.reserved + hidden,
      revision: snapshot.version,
    });
  }

  // Reserva e grava a inscrição. A cobrança é criada depois, fora da transação (CheckoutService).
  async create(actor: Actor, targetId: string, key: string): Promise<{ registration: RegistrationRow; created: string[] }> {
    if (!actor.roles.includes('participant')) throw new ForbiddenException('Somente participantes podem se inscrever.');
    return this.repo.transact(async db => {
      await this.repo.lockIdempotency(db, actor.id, key);
      const previous = await this.repo.previousKey(db, actor.id, key);
      if (previous) {
        if (previous.target_id !== targetId) throw new ConflictException('Idempotency-Key usada para outro destino.');
        return { registration: await this.repo.findRegistration(db, previous.registration_id), created: [] };
      }
      const target = await this.repo.snapshot(db, targetId);
      if (!target) throw new ServiceUnavailableException('Catálogo ainda não sincronizado. Tente novamente.');
      const event = await this.repo.snapshot(db, target.event_id, true);
      if (!event || !this.isOpen(event)) throw new ConflictException('Evento não disponível para inscrições.');
      const destination = target.kind === 'event' ? event : await this.repo.snapshot(db, targetId, true);
      if (!destination || !this.isOpen(destination)) throw new ConflictException('Atividade não disponível para inscrições.');
      const existing = await this.repo.active(db, actor.id, targetId);
      let result = existing;
      const created: string[] = [];
      if (!result) {
        const parent = await this.repo.active(db, actor.id, event.id);
        const eventFull = parent?.status === 'waitlisted' ||
          (!parent && (!this.hasSeat(event) || await this.repo.hasWaiting(db, event.id)));
        const targetFull = !this.hasSeat(destination) || await this.repo.hasWaiting(db, targetId);
        if (eventFull || (destination.kind === 'activity' && targetFull)) {
          const canWait = (!eventFull || event.waitlist_enabled) &&
            (destination.kind === 'event' || !targetFull || destination.waitlist_enabled);
          if (!canWait) throw new ConflictException('Sem vagas disponíveis.');
          result = await this.repo.insert(db, actor.id, destination, 'waitlisted');
          created.push(result.id);
          await this.repo.outbox(db, 'registration.waitlisted', registrationEvent(result));
        } else {
          const ownEvent = await this.ensure(db, actor.id, event);
          if (!parent) created.push(ownEvent.id);
          result = destination.kind === 'event' ? ownEvent
            : await this.ensure(db, actor.id, destination, ownEvent.status !== 'confirmed');
          if (destination.kind === 'activity') created.push(result.id);
        }
      }
      await this.repo.rememberKey(db, actor.id, key, targetId, result.id);
      return { registration: result, created };
    });
  }

  // Compensação quando a cobrança não pôde ser criada: desfaz o que a requisição reservou e
  // libera a Idempotency-Key, para que repetir a mesma requisição tente de novo.
  async release(user: string, key: string, ids: string[]) {
    await this.repo.transact(async db => {
      const first = await this.repo.findRegistration(db, ids[0]);
      if (!first) return;
      await this.repo.snapshot(db, first.event_id, true);
      for (const row of await this.repo.lockRegistrations(db, ids)) await this.close(db, row, 'declined');
      await this.repo.forgetKey(db, user, key);
    });
  }

  isOpen(target: Snapshot) {
    const now = new Date();
    return target.status === (target.kind === 'event' ? 'PUBLISHED' : 'SCHEDULED') && target.ends_at > now
      && (target.kind === 'event' || (target.registration_status === 'OPEN'
        && (!target.opens_at || target.opens_at <= now) && (!target.closes_at || target.closes_at > now)));
  }

  hasSeat(target: Snapshot) {
    return target.capacity === null || target.occupied + target.reserved < target.capacity;
  }

  async ensure(db: Transaction, user: string, target: Snapshot, parentPending = false, queued?: RegistrationRow) {
    const existing = await this.repo.active(db, user, target.id);
    if (existing && existing.status !== 'waitlisted') return existing;
    const waiting = queued ?? existing;
    const pending = Number(waiting?.price ?? target.price) > 0 || parentPending;
    const seats = await this.repo.seats(db, target.id, pending ? 0 : 1, pending ? 1 : 0);
    if (!seats) throw new ConflictException('Sem vagas disponíveis.');
    const status = pending ? 'pending_payment' : 'pending_catalog';
    const registration = waiting ? await this.repo.promote(db, waiting.id, status)
      : await this.repo.insert(db, user, target, status);
    if (waiting) await this.repo.outbox(db, 'registration.promoted', registrationEvent(registration));
    if (!pending) await this.sendCatalog(db, registration, seats);
    else await this.project(db, seats);
    return this.repo.findRegistration(db, registration.id);
  }

  async sendCatalog(db: Transaction, row: RegistrationRow, snapshot: Snapshot) {
    const hidden = await this.repo.hiddenReservations(db, snapshot.id);
    const requestId = await this.repo.outbox(db, 'registration.catalog.requested', {
      registrationId: row.id, participantId: row.user_id, targetId: row.target_id,
      kind: row.kind, eventId: row.event_id, capacity: snapshot.capacity,
      occupied: snapshot.occupied, reserved: snapshot.reserved - hidden, revision: snapshot.version,
    });
    await this.repo.requestCatalog(db, row.id, requestId);
    await this.project(db, snapshot);
  }

  async advance(db: Transaction, row: RegistrationRow) {
    if (row.status !== 'pending_payment' || (Number(row.price) > 0 && !row.payment_accepted_at)) return;
    if (row.expires_at && row.expires_at <= new Date()) {
      for (const item of await this.repo.lockCancellations(db, row.user_id, row))
        await this.close(db, item, 'expired');
      return;
    }
    if (row.kind === 'activity') {
      const parent = await this.repo.active(db, row.user_id, row.event_id);
      if (!parent || parent.status !== 'confirmed') return;
    }
    const seats = await this.repo.seats(db, row.target_id, 1, -1);
    if (!seats) throw new ConflictException('Reserva inconsistente.');
    // Muda o estado antes de calcular as reservas ocultas de pagamento.
    await this.repo.setStatus(db, row.id, 'pending_catalog');
    await this.sendCatalog(db, row, seats);
  }

  async recoverExpired(db: Transaction, row: RegistrationRow, paymentId: string) {
    const event = await this.repo.snapshot(db, row.event_id, true);
    const target = row.kind === 'event' ? event : await this.repo.snapshot(db, row.target_id, true);
    if (!event || !target || !this.isOpen(event) || !this.isOpen(target)
      || !this.hasSeat(target) || await this.repo.hasWaiting(db, target.id)
      || await this.repo.active(db, row.user_id, target.id)) return false;
    let parent = row.kind === 'activity' ? await this.repo.active(db, row.user_id, event.id) : undefined;
    if (row.kind === 'activity' && (parent?.status === 'waitlisted'
      || (!parent && (!this.hasSeat(event) || await this.repo.hasWaiting(db, event.id))))) return false;
    if (row.kind === 'activity' && !parent) parent = await this.ensure(db, row.user_id, event);
    const pendingParent = !!parent && parent.status !== 'confirmed';
    const seats = await this.repo.seats(db, target.id, pendingParent ? 0 : 1, pendingParent ? 1 : 0);
    if (!seats) throw new ConflictException('Vaga inconsistente na recuperação do pagamento.');
    const recovered = await this.repo.recoverExpired(db, row.id,
      pendingParent ? 'pending_payment' : 'pending_catalog', paymentId);
    if (!recovered) throw new ConflictException('Inscrição expirada já processada.');
    if (!pendingParent) await this.sendCatalog(db, recovered, seats);
    return true;
  }

  async list(actor: Actor, managed = false) {
    if (managed && (!actor.orgId || !actor.roles.some(r => ['organizer', 'staff'].includes(r))))
      throw new ForbiddenException('Acesso restrito a organizadores.');
    const rows = managed
      ? await this.repo.listForOrganization(actor.orgId!)
      : await this.repo.listForUser(actor.id);
    return rows.map(registrationDto);
  }

  async get(actor: Actor, id: string) {
    const row = await this.repo.findRegistration(this.repo, id, actor.id);
    if (!row) throw new NotFoundException('Inscrição não encontrada.');
    return registrationDto(row);
  }

  async close(db: Transaction, registration: RegistrationRow, status: 'cancelled' | 'expired' | 'declined') {
    if (!['confirmed', 'pending_payment', 'pending_catalog', 'waitlisted'].includes(registration.status)) return;
    const seats = registration.status === 'waitlisted' ? null : await this.repo.seats(db, registration.target_id,
      ['confirmed', 'pending_catalog'].includes(registration.status) ? -1 : 0, registration.status === 'pending_payment' ? -1 : 0);
    if (registration.status !== 'waitlisted' && !seats) throw new ConflictException('Estado de vagas inconsistente.');
    await this.repo.setStatus(db, registration.id, status);
    await this.repo.outbox(db, `registration.${status}`, { ...registrationEvent(registration), status });
    if (registration.payment_accepted_at) await this.repo.outbox(db, 'registration.refund_requested', {
      registrationId: registration.id, paymentId: registration.payment_id, reason: status,
    });
    if (seats) await this.project(db, seats);
  }

  async cancel(actor: Actor, id: string) {
    return this.repo.transact(async db => {
      const registration = await this.repo.findRegistration(db, id, actor.id);
      if (!registration) throw new NotFoundException('Inscrição não encontrada.');
      await this.repo.snapshot(db, registration.event_id, true);
      const target = await this.repo.snapshot(db, registration.target_id);
      if (['confirmed', 'pending_catalog', 'pending_payment', 'waitlisted'].includes(registration.status)
        && target.starts_at <= new Date()) throw new ConflictException('Cancelamento indisponível após o início.');
      const active = await this.repo.lockCancellations(db, actor.id, registration);
      for (const item of active) await this.close(db, item, 'cancelled');
      return this.getInside(db, id);
    });
  }

  private async getInside(db: Transaction, id: string) {
    return registrationDto(await this.repo.findRegistration(db, id));
  }

  async configure(actor: Actor, eventId: string, capacity: number | null, occupied: number) {
    return this.repo.transact(async db => {
      const event = await this.repo.snapshot(db, eventId, true);
      if (!event) throw new ServiceUnavailableException('Evento ainda não sincronizado.');
      if (event.kind !== 'event') throw new NotFoundException('Evento não encontrado.');
      if (event.org_id !== actor.orgId || !actor.roles.some(r => ['organizer', 'staff'].includes(r)))
        throw new ForbiddenException('Organização não autorizada.');
      const confirmed = await this.repo.confirmedCount(db, eventId);
      if (occupied < confirmed || (capacity !== null && occupied + event.reserved > capacity))
        throw new ConflictException('O total ocupado deve incluir as inscrições confirmadas, e a capacidade deve comportar as reservas pendentes.');
      const updated = await this.repo.configureSeats(db, eventId, capacity, occupied);
      await this.project(db, updated);
      return { capacity: updated.capacity, occupied: updated.occupied, reserved: updated.reserved };
    });
  }

  async configureActivity(actor: Actor, id: string, capacity: number | null) {
    return this.repo.transact(async db => {
      const initial = await this.repo.snapshot(db, id);
      if (!initial || initial.kind !== 'activity') throw new NotFoundException('Atividade não sincronizada.');
      await this.repo.snapshot(db, initial.event_id, true);
      const activity = await this.repo.snapshot(db, id, true);
      if (activity.org_id !== actor.orgId || !actor.roles.some(r => ['organizer', 'staff'].includes(r)))
        throw new ForbiddenException('Organização não autorizada.');
      if (capacity !== null && activity.occupied + activity.reserved > capacity)
        throw new ConflictException('Capacidade deve comportar inscrições e reservas existentes.');
      const updated = await this.repo.configureSeats(db, id, capacity, activity.occupied);
      await this.project(db, updated);
      return { capacity: updated.capacity, occupied: updated.occupied, reserved: updated.reserved };
    });
  }
}
