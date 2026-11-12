import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { RegistrationRepository, RegistrationRow, Snapshot, Transaction } from './repository';

export interface Actor { id: string; roles: string[]; orgId: string | null }
export function registrationDto(row: RegistrationRow) {
  return { id: row.id, participantId: row.user_id, eventId: row.event_id,
    activityId: row.kind === 'activity' ? row.target_id : null, kind: row.kind,
    status: row.status, price: Number(row.price), createdAt: row.created_at,
    expiresAt: row.expires_at, checkedIn: row.checked_in };
}

@Injectable()
export class RegistrationService {
  constructor(private readonly repo: RegistrationRepository) {}

  async project(db: Transaction, snapshot: Snapshot) {
    await this.repo.outbox(db, 'registration.seats.changed', {
      targetId: snapshot.id, kind: snapshot.kind, eventId: snapshot.event_id,
      capacity: snapshot.capacity, occupied: snapshot.occupied, reserved: snapshot.reserved,
      available: snapshot.capacity === null ? null : snapshot.capacity - snapshot.occupied - snapshot.reserved,
      revision: snapshot.version,
    });
  }

  async create(actor: Actor, targetId: string, key: string) {
    if (!actor.roles.includes('participant')) throw new ForbiddenException('Somente participantes podem se inscrever.');
    return this.repo.transact(async db => {
      await this.repo.lockIdempotency(db, actor.id, key);
      const previous = await this.repo.previousKey(db, actor.id, key);
      if (previous) {
        if (previous.target_id !== targetId) throw new ConflictException('Idempotency-Key usada para outro destino.');
        return registrationDto(await this.repo.findRegistration(db, previous.registration_id));
      }
      const target = await this.repo.snapshot(db, targetId);
      if (!target) throw new ServiceUnavailableException('Catálogo ainda não sincronizado. Tente novamente.');
      const event = await this.repo.snapshot(db, target.event_id, true);
      if (!event || event.status !== 'PUBLISHED' || event.ends_at <= new Date()) throw new ConflictException('Evento não disponível para inscrições.');
      const ownEvent = await this.ensure(db, actor.id, event);
      let result = ownEvent;
      if (target.kind === 'activity') {
        const activity = await this.repo.snapshot(db, targetId, true);
        const now = new Date();
        if (!activity || activity.status !== 'SCHEDULED' || activity.registration_status !== 'OPEN' || activity.ends_at <= now
          || (activity.opens_at && activity.opens_at > now) || (activity.closes_at && activity.closes_at < now))
          throw new ConflictException('Atividade não disponível para inscrições.');
        result = await this.ensure(db, actor.id, activity, ownEvent.status !== 'confirmed');
      }
      await this.repo.rememberKey(db, actor.id, key, targetId, result.id);
      return registrationDto(result);
    });
  }

  private async ensure(db: Transaction, user: string, target: Snapshot, parentPending = false) {
    const existing = await this.repo.active(db, user, target.id);
    if (existing) return existing;
    const pending = Number(target.price) > 0 || parentPending;
    const seats = await this.repo.seats(db, target.id, pending ? 0 : 1, pending ? 1 : 0);
    if (!seats) throw new ConflictException('Sem vagas disponíveis.');
    const registration = await this.repo.insert(db, user, target, pending ? 'pending_payment' : 'confirmed');
    await this.repo.outbox(db, pending ? 'registration.created' : 'registration.confirmed', registrationDto(registration));
    await this.project(db, seats);
    return registration;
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
    if (!['confirmed', 'pending_payment'].includes(registration.status)) return;
    const seats = await this.repo.seats(db, registration.target_id,
      registration.status === 'confirmed' ? -1 : 0, registration.status === 'pending_payment' ? -1 : 0);
    if (!seats) throw new ConflictException('Estado de vagas inconsistente.');
    await this.repo.setStatus(db, registration.id, status);
    await this.repo.outbox(db, `registration.${status}`, { ...registrationDto(registration), status });
    await this.project(db, seats);
  }

  async cancel(actor: Actor, id: string) {
    return this.repo.transact(async db => {
      const registration = await this.repo.findRegistration(db, id, actor.id);
      if (!registration) throw new NotFoundException('Inscrição não encontrada.');
      await this.repo.snapshot(db, registration.event_id, true);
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
