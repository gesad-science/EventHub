import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { RegistrationRepository, Transaction } from './repository';
import { RegistrationService, toCents } from './registration.service';

// Payload publicado pelo Payment (services/payment/app/repo.py:event_payload).
const resultSchema = z.object({
  registrationId: z.uuid(), paymentId: z.uuid(), amountCents: z.number().int().positive(), currency: z.literal('BRL'),
});

@Injectable()
export class PaymentResultsService {
  private readonly log = new Logger(PaymentResultsService.name);
  constructor(private readonly repo: RegistrationRepository, private readonly registrations: RegistrationService) {}

  async consume(db: Transaction, type: string, payload: unknown) {
    const result = resultSchema.parse(payload);
    const initial = await this.repo.findRegistration(db, result.registrationId);
    if (!initial) throw new NotFoundException('Pagamento sem inscrição correspondente.');
    await this.repo.snapshot(db, initial.event_id, true);
    const row = await this.repo.findRegistration(db, initial.id);
    if (toCents(row.price) !== result.amountCents) throw new Error('Valor do pagamento difere da inscrição.');
    const accepted = type === 'payment.confirmed';
    if (!await this.repo.paymentResult(db, row, result.paymentId, accepted)) return;
    if (accepted && row.status === 'expired' && !row.payment_id
      && await this.registrations.recoverExpired(db, row, result.paymentId)) return;
    if (row.payment_id || row.status !== 'pending_payment') {
      this.log.warn(`Resultado tardio/adicional para inscrição ${row.id}`);
      if (accepted && row.payment_id !== result.paymentId) await this.repo.outbox(db, 'registration.refund_requested', {
        registrationId: row.id, paymentId: result.paymentId, reason: 'late_or_additional_payment',
      });
      return;
    }
    const updated = await this.repo.findRegistration(db, row.id);
    if (!accepted) {
      for (const item of await this.repo.lockCancellations(db, row.user_id, row))
        await this.registrations.close(db, item.id === row.id ? updated : item, 'declined');
    } else {
      await this.registrations.advance(db, updated);
    }
  }
}
