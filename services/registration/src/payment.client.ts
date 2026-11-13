import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import CircuitBreaker from 'opossum';
import { z } from 'zod';

export interface ChargeRequest {
  registrationId: string; userId: string; amountCents: number; currency: 'BRL';
  activityId: string | null; eventId: string; orgId: string; description: string; expiresAt: string;
}
export interface Charge { id: string; status: string; checkoutUrl: string }

/** Payment fora do ar, lento, com erro 5xx ou circuit breaker aberto: vale tentar de novo depois. */
export class PaymentUnavailableError extends Error {}
/** Payment respondeu, mas não aceitou a cobrança (4xx ou resposta fora do contrato). */
export class PaymentRejectedError extends Error {}

const chargeSchema = z.object({ id: z.uuid(), status: z.string(), checkoutUrl: z.string().nullable() });

@Injectable()
export class PaymentClient implements OnModuleDestroy {
  private readonly log = new Logger(PaymentClient.name);
  private readonly baseUrl = (process.env.PAYMENT_URL ?? 'http://payment').replace(/\/$/, '');
  private readonly timeoutMs = Number(process.env.PAYMENT_TIMEOUT_MS ?? 2000);
  private readonly breaker = new CircuitBreaker(
    (request: ChargeRequest, traceparent: string) => this.post(request, traceparent), {
      // O AbortSignal do fetch cancela a chamada; o timeout do opossum deixaria o HTTP pendurado.
      timeout: false,
      errorThresholdPercentage: 50,
      volumeThreshold: Number(process.env.PAYMENT_BREAKER_VOLUME ?? 5),
      resetTimeout: Number(process.env.PAYMENT_BREAKER_RESET_MS ?? 10000),
      rollingCountTimeout: 10000,
      // Recusa de negócio não indica Payment fora do ar.
      errorFilter: (error: unknown) => error instanceof PaymentRejectedError,
    });

  constructor() {
    this.breaker.on('open', () => this.log.warn('Circuit breaker do Payment aberto: cobranças falham sem chamar o serviço.'));
    this.breaker.on('halfOpen', () => this.log.log('Circuit breaker do Payment meio aberto: testando uma chamada.'));
    this.breaker.on('close', () => this.log.log('Circuit breaker do Payment fechado.'));
  }

  get state() {
    return this.breaker.opened ? 'open' : this.breaker.halfOpen ? 'half_open' : 'closed';
  }

  onModuleDestroy() { this.breaker.shutdown(); }

  async create(request: ChargeRequest, traceparent: string): Promise<Charge> {
    try {
      return await this.breaker.fire(request, traceparent);
    } catch (error) {
      if (error instanceof PaymentRejectedError || error instanceof PaymentUnavailableError) throw error;
      // fetch só diz "fetch failed"; o motivo (ECONNREFUSED, timeout...) fica em cause.
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${(error.cause as NodeJS.ErrnoException).code ?? error.cause.message})` : '';
      throw new PaymentUnavailableError(`${error instanceof Error ? error.message : String(error)}${cause}`);
    }
  }

  private async post(request: ChargeRequest, traceparent: string): Promise<Charge> {
    const response = await fetch(`${this.baseUrl}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', traceparent },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body: unknown = await response.json().catch(() => null);
    if (response.status >= 500) throw new PaymentUnavailableError(`Payment respondeu ${response.status}.`);
    if (!response.ok) {
      const detail = body && typeof body === 'object' && 'detail' in body ? String(body.detail) : '';
      throw new PaymentRejectedError(`Payment recusou a cobrança (${response.status}): ${detail}`);
    }
    const parsed = chargeSchema.safeParse(body);
    if (!parsed.success) throw new PaymentRejectedError('Resposta do Payment fora do contrato.');
    const { id, status, checkoutUrl } = parsed.data;
    if (status !== 'PENDING' || !checkoutUrl) throw new PaymentRejectedError(`Cobrança ${id} em ${status}, sem checkout.`);
    return { id, status, checkoutUrl };
  }
}
