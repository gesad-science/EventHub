import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ChargeRow, RegistrationRepository } from './repository';
import { Actor, RegistrationService, toCents } from './registration.service';
import { PaymentClient, PaymentRejectedError, PaymentUnavailableError } from './payment.client';

const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
export function traceparentFrom(header?: string) {
  if (header && TRACEPARENT.test(header)) return header;
  return `00-${randomBytes(16).toString('hex')}-${randomBytes(8).toString('hex')}-01`;
}

/** Passo da saga com o Payment: reserva → cobrança (HTTP) → checkoutUrl, ou compensação. */
@Injectable()
export class CheckoutService {
  private readonly log = new Logger(CheckoutService.name);
  constructor(private readonly repo: RegistrationRepository, private readonly registrations: RegistrationService,
    private readonly payments: PaymentClient) {}

  async register(actor: Actor, targetId: string, key: string, traceparent?: string) {
    const trace = traceparentFrom(traceparent);
    const { registration, created } = await this.registrations.create(actor, targetId, key);
    try {
      // A vaga já foi reservada e a transação fechada: o lock do evento não fica preso durante o HTTP.
      for (const row of await this.repo.dueCharges(this.repo, registration)) await this.charge(row, trace);
    } catch (error) {
      if (!(error instanceof PaymentUnavailableError || error instanceof PaymentRejectedError)) throw error;
      this.log.warn(`Cobrança da inscrição ${registration.id} não criada: ${error.message}`);
      if (created.length) await this.registrations.release(actor.id, key, created);
      if (error instanceof PaymentRejectedError) throw new BadGatewayException('O serviço de pagamentos recusou a cobrança.');
      throw new ServiceUnavailableException('Pagamentos indisponíveis no momento. A vaga foi liberada; tente novamente.');
    }
    return this.registrations.get(actor, registration.id);
  }

  // Cria cobranças pendentes fora de uma requisição: promoções da fila de espera e retentativas.
  async sweep(limit = 5) {
    const rows = await this.repo.claimCheckouts(limit);
    for (const row of rows) {
      try {
        await this.charge(row, traceparentFrom());
      } catch (error) {
        if (!(error instanceof PaymentUnavailableError || error instanceof PaymentRejectedError)) throw error;
        this.log.warn(`Cobrança da inscrição ${row.id} adiada: ${error.message}`);
      }
    }
    return rows.length;
  }

  private async charge(row: ChargeRow, traceparent: string) {
    const charge = await this.payments.create({
      registrationId: row.id, userId: row.user_id, amountCents: toCents(row.price), currency: 'BRL',
      activityId: row.kind === 'activity' ? row.target_id : null, eventId: row.event_id, orgId: row.org_id,
      description: row.title.slice(0, 200), expiresAt: row.expires_at!.toISOString(),
    }, traceparent);
    await this.repo.transact(async db => {
      const attached = await this.repo.attachCheckout(db, row.id, charge.checkoutUrl);
      // Fato (não comando): a cobrança existe e aguarda o participante. Notification envia o link;
      // Reports conta o pagamento pendente.
      if (attached) await this.repo.outbox(db, 'registration.payment.requested', {
        registrationId: attached.id, participantId: attached.user_id, eventId: attached.event_id,
        targetId: attached.target_id, activityId: attached.kind === 'activity' ? attached.target_id : null,
        kind: attached.kind, paymentId: charge.id, checkoutUrl: charge.checkoutUrl,
        amountCents: toCents(attached.price), currency: 'BRL', expiresAt: attached.expires_at,
      }, traceparent);
    });
  }
}
