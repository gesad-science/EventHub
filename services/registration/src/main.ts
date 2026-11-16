import 'reflect-metadata';
import { Catch, Controller, ExceptionFilter, ArgumentsHost, Get, HttpException, Logger, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { z } from 'zod';
import { RegistrationRepository } from './repository';
import { RegistrationService } from './registration.service';
import { BrokerService } from './broker.service';
import { RegistrationController } from './controller';
import { ConfirmationService } from './confirmation.service';
import { PaymentResultsService } from './payment-results.service';
import { WaitlistService } from './waitlist.service';
import { CheckoutService } from './checkout.service';
import { PaymentClient } from './payment.client';

@Catch()
class ProblemFilter implements ExceptionFilter {
  private readonly log = new Logger(ProblemFilter.name);
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status === 500) this.log.error(error);
    const problem = error instanceof HttpException ? error.getResponse() : null;
    const messages = problem && typeof problem === 'object' && 'message' in problem ? problem.message : null;
    response.status(status).type('application/problem+json').send({
      type: 'about:blank', status, title: status >= 500 ? 'Service error' : 'Request error',
      detail: Array.isArray(messages) ? messages.join('; ') : error instanceof HttpException ? error.message : 'Falha interna no serviço de inscrições.',
    });
  }
}
@Controller()
class HealthController {
  constructor(private readonly repo: RegistrationRepository, private readonly payments: PaymentClient) {}
  @Get('health') async health() { await this.repo.$queryRaw`SELECT 1`; return { status: 'ok', paymentBreaker: this.payments.state }; }
}
@Module({
  controllers: [RegistrationController, HealthController],
  providers: [RegistrationRepository, RegistrationService, BrokerService, ConfirmationService, PaymentResultsService,
    WaitlistService, PaymentClient, CheckoutService],
})
class RegistrationModule {}
async function main() {
  z.object({ DATABASE_URL: z.string().min(1), RABBITMQ_URL: z.string().min(1) }).parse(process.env);
  const app = await NestFactory.create(RegistrationModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  SwaggerModule.setup('registration/docs', app, SwaggerModule.createDocument(app,
    new DocumentBuilder().setTitle('EventHub Registration').setVersion('0.1.0').addBearerAuth().build()));
  await app.listen(3000, '0.0.0.0');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
