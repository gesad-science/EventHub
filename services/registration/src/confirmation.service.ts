import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { RegistrationRepository, Transaction } from './repository';
import { RegistrationService, registrationEvent } from './registration.service';

const resultSchema = z.object({ registrationId: z.uuid(), requestId: z.uuid() });

@Injectable()
export class ConfirmationService {
  constructor(private readonly repo: RegistrationRepository, private readonly registrations: RegistrationService) {}

  async consume(db: Transaction, type: string, payload: unknown) {
    const result = resultSchema.parse(payload);
    const initial = await this.repo.findRegistration(db, result.registrationId);
    if (!initial) throw new NotFoundException('Confirmação sem inscrição correspondente.');
    await this.repo.snapshot(db, initial.event_id, true);
    const row = await this.repo.findRegistration(db, initial.id);
    if (row.status !== 'pending_catalog' || row.request_id !== result.requestId) return;
    const expired = !!row.expires_at && row.expires_at <= new Date();
    if (type === 'catalog.registration.rejected' || expired) {
      const rows = await this.repo.lockCancellations(db, row.user_id, row);
      for (const item of rows) await this.registrations.close(db, item, expired ? 'expired' : 'declined');
      return;
    }
    await this.repo.setStatus(db, row.id, 'confirmed');
    await this.repo.outbox(db, 'registration.confirmed', { ...registrationEvent(row), status: 'confirmed' });
    if (row.kind === 'event') {
      for (const child of await this.repo.dependents(db, row)) await this.registrations.advance(db, child);
    }
  }
}
