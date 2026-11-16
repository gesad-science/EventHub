import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import amqp, { ChannelModel, ConfirmChannel } from 'amqplib';
import { z } from 'zod';
import { RegistrationRepository } from './repository';
import { RegistrationService } from './registration.service';
import { ConfirmationService } from './confirmation.service';
import { PaymentResultsService } from './payment-results.service';
import { WaitlistService } from './waitlist.service';
import { CheckoutService } from './checkout.service';

const envelopeSchema = z.object({
  eventId: z.uuid(), type: z.string(), occurredAt: z.iso.datetime({ offset: true }), payload: z.record(z.string(), z.unknown()),
});
const entitySchema = z.object({
  id: z.uuid(), title: z.string(), status: z.string(), ends_at: z.coerce.date(),
  updated_at: z.iso.datetime({ offset: true }).optional(), price: z.union([z.string(), z.number()]).optional(),
  capacity: z.number().int().positive().nullable().optional(),
  seats_taken: z.number().int().nonnegative().optional(),
  registration_required: z.boolean().default(true),
  waitlist_enabled: z.boolean().default(false),
  registration_opens_at: z.coerce.date().nullable().optional(),
  registration_closes_at: z.coerce.date().nullable().optional(),
  starts_at: z.coerce.date().optional(),
});

@Injectable()
export class BrokerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(BrokerService.name);
  private stopping = false;
  private worker?: Promise<void>;
  private expirationWorker?: Promise<void>;
  private checkoutWorker?: Promise<void>;
  private connection?: ChannelModel;
  constructor(private readonly repo: RegistrationRepository, private readonly service: RegistrationService,
    private readonly confirmations: ConfirmationService, private readonly payments: PaymentResultsService,
    private readonly waitlist: WaitlistService, private readonly checkouts: CheckoutService) {}
  async onModuleInit() {
    await this.repo.replayRegistrations();
    this.worker = this.run();
    this.expirationWorker = this.runExpiration();
    this.checkoutWorker = this.runCheckouts();
  }
  async onModuleDestroy() {
    this.stopping = true;
    await Promise.all([this.worker, this.expirationWorker, this.checkoutWorker]);
  }
  private async run() {
    while (!this.stopping) {
      try {
        this.connection = await amqp.connect(process.env.RABBITMQ_URL!);
        this.connection.on('error', error => this.log.error(error));
        const channel = await this.connection.createConfirmChannel();
        channel.on('error', error => this.log.error(error));
        await channel.checkQueue('q.registration');
        while (!this.stopping) {
          const msg = await channel.get('q.registration', { noAck: false });
          if (msg) {
            try {
              await this.consume(msg.content);
              channel.ack(msg);
            } catch (error) {
              this.log.error('Falha no consumo; mensagem será reenviada ou encaminhada à DLQ', error);
              channel.nack(msg, false, true);
            }
          }
          const published = await this.publish(channel);
          if (!msg && !published) await new Promise(resolve => setTimeout(resolve, 250));
        }
      } catch (error) {
        this.log.error('Falha de comunicação com RabbitMQ; reconectando', error);
      } finally {
        if (this.connection) {
          try { await this.connection.close(); } catch (error) { this.log.warn(`Conexão encerrada: ${error}`); }
          this.connection = undefined;
        }
      }
      if (!this.stopping) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  private async publish(channel: ConfirmChannel) {
    return this.repo.transact(async db => {
      const row = await this.repo.pendingOutbox(db);
      if (!row) return false;
      await new Promise<void>((resolve, reject) => channel.publish('eventhub.events', row.type,
        Buffer.from(JSON.stringify(row.envelope)), { persistent: true, contentType: 'application/json' },
        error => error ? reject(error) : resolve()));
      await this.repo.markPublished(db, row.id);
      return true;
    });
  }
  private async consume(content: Buffer) {
    const envelope = envelopeSchema.parse(JSON.parse(content.toString()));
    await this.repo.transact(async db => {
      const processed = await this.repo.claimProcessed(db, envelope.eventId);
      if (!processed) return;
      if (envelope.type === 'attendance.checked_in') {
        const attendance = z.object({
          registrationId: z.uuid().optional(), participantId: z.uuid(), targetId: z.uuid(), eventId: z.uuid(),
        }).parse(envelope.payload);
        if (attendance.registrationId) {
          await this.repo.projectAttendance(db, { ...attendance, registrationId: attendance.registrationId });
        } else {
          this.log.warn('Presença legada sem registrationId; projeção de inscrição não aplicável.');
        }
        return;
      }
      if (['catalog.registration.accepted', 'catalog.registration.rejected'].includes(envelope.type)) {
        await this.confirmations.consume(db, envelope.type, envelope.payload);
        return;
      }
      if (['payment.confirmed', 'payment.declined'].includes(envelope.type)) {
        await this.payments.consume(db, envelope.type, envelope.payload);
        return;
      }
      if (!envelope.type.startsWith('catalog.')) throw new Error('Tipo de evento ainda não suportado.');
      const kind = envelope.type.startsWith('catalog.event.') ? 'event' : 'activity';
      const entity = entitySchema.parse(envelope.payload[kind]);
      const sourceUpdatedAt = entity.updated_at ?? envelope.occurredAt;
      const eventId = kind === 'event' ? entity.id : z.uuid().parse((envelope.payload.activity as Record<string, unknown>).event_id);
      const orgId = kind === 'event'
        ? z.uuid().parse((envelope.payload.event as Record<string, unknown>).organization_id)
        : z.uuid().parse(envelope.payload.organizationId);
      // O lock também existe antes de o primeiro snapshot do evento ser inserido.
      await this.repo.lockCatalogEvent(db, eventId);
      const current = await this.repo.snapshot(db, entity.id, true);
      // Cancelamentos e exclusões são terminais, mesmo se uma publicação antiga chegar depois.
      if (current?.status === 'CANCELLED') return;
      const saved = await this.repo.saveCatalogSnapshot(db, {
        id: entity.id, kind, eventId, orgId, title: entity.title, price: Number(entity.price ?? 0),
        capacity: entity.capacity ?? null, occupied: entity.seats_taken ?? 0,
        status: envelope.type.endsWith('.deleted') ? 'CANCELLED' : entity.status,
        endsAt: entity.ends_at, opensAt: entity.registration_opens_at ?? null,
        closesAt: entity.registration_closes_at ?? (kind === 'activity' ? entity.starts_at ?? entity.ends_at : null),
        updatedAt: sourceUpdatedAt,
        registrationRequired: entity.registration_required,
        startsAt: entity.starts_at, waitlistEnabled: entity.waitlist_enabled,
      }, !!current);
      if (!saved) return;
      if (entity.status === 'CANCELLED' || envelope.type.endsWith('.deleted')) {
        const rows = await this.repo.lockCatalogCancellations(db, kind, eventId, entity.id);
        for (const row of rows) await this.service.close(db, row, 'cancelled');
      }
    });
  }
  private async expire() {
    await this.repo.transact(async db => {
      const event = await this.repo.lockExpiringEvent(db);
      if (!event) return;
      const rows = await this.repo.lockExpiredRegistrations(db, event.id);
      for (const row of rows) await this.service.close(db, row, 'expired');
    });
  }
  private async runExpiration() {
    while (!this.stopping) {
      try {
        await this.expire();
        await this.repo.transact(db => this.waitlist.promote(db));
      } catch (error) {
        this.log.error('Falha no job de expiração; nova tentativa em um segundo', error);
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  // Separado da expiração: um Payment lento não pode atrasar a liberação de vagas vencidas.
  private async runCheckouts() {
    while (!this.stopping) {
      let claimed = 0;
      try {
        claimed = await this.checkouts.sweep();
      } catch (error) {
        this.log.error('Falha ao criar cobranças pendentes; nova tentativa em um segundo', error);
      }
      await new Promise(resolve => setTimeout(resolve, claimed ? 100 : 1000));
    }
  }
}
