import { Injectable } from '@nestjs/common';
import { RegistrationRepository, Transaction } from './repository';
import { RegistrationService } from './registration.service';

@Injectable()
export class WaitlistService {
  constructor(private readonly repo: RegistrationRepository, private readonly registrations: RegistrationService) {}

  async promote(db: Transaction) {
    const candidate = await this.repo.lockWaitingEvent(db);
    if (!candidate) return;
    const event = await this.repo.snapshot(db, candidate.id, true);
    const blocked = new Set<string>();
    for (const row of await this.repo.waiting(db, event.id)) {
      const target = await this.repo.snapshot(db, row.target_id, true);
      if (!this.registrations.isOpen(event) || !this.registrations.isOpen(target)) {
        await this.registrations.close(db, row, 'expired');
        continue;
      }
      if (blocked.has(row.target_id)) continue;
      const parent = row.kind === 'event' ? row : await this.repo.active(db, row.user_id, event.id);
      if (row.kind === 'activity' && (parent?.status === 'waitlisted' ||
        (!parent && await this.repo.hasWaiting(db, event.id)))) {
        blocked.add(row.target_id);
        continue;
      }
      const needsEvent = !parent || parent.status === 'waitlisted';
      const currentEvent = await this.repo.snapshot(db, event.id);
      if (!this.registrations.hasSeat(target) || (needsEvent && !this.registrations.hasSeat(currentEvent))) {
        blocked.add(row.target_id);
        continue;
      }
      const ownEvent = row.kind === 'event' ? null : await this.registrations.ensure(db, row.user_id, currentEvent);
      await this.registrations.ensure(db, row.user_id, target, !!ownEvent && ownEvent.status !== 'confirmed', row);
    }
  }
}
