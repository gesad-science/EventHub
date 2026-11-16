import { Body, Controller, Get, Headers, HttpCode, HttpException, Param, ParseUUIDPipe, Patch, Post, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsInt, IsUUID, Min, ValidateIf } from 'class-validator';
import { Actor, RegistrationService } from './registration.service';
import { CheckoutService } from './checkout.service';

class CreateRegistration {
  @ApiProperty() @IsUUID() targetId!: string;
}
class ConfigureSeats {
  @ApiProperty({ nullable: true }) @ValidateIf((_, value) => value !== null) @IsInt() @Min(1) capacity!: number | null;
  @ApiProperty() @IsInt() @Min(0) occupied!: number;
}
class ConfigureCapacity {
  @ApiProperty({ nullable: true }) @ValidateIf((_, value) => value !== null) @IsInt() @Min(1) capacity!: number | null;
}
function actor(headers: Record<string, string | undefined>): Actor {
  const id = headers['x-user-id'];
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new UnauthorizedException('Usuário não autenticado.');
  return { id, roles: (headers['x-user-roles'] ?? '').split(','), orgId: headers['x-org-id'] ?? null };
}

@ApiBearerAuth()
@ApiTags('Inscrições')
@Controller('api/v1/registrations')
export class RegistrationController {
  constructor(private readonly service: RegistrationService, private readonly checkout: CheckoutService) {}
  @Post()
  @HttpCode(202)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Chave única desta operação (até 128 caracteres).' })
  @ApiResponse({ status: 202, description: 'Inscrição registrada. Destino pago: `pending_payment` com `checkoutUrl` do Payment.' })
  @ApiResponse({ status: 503, description: 'Payment indisponível (timeout de 2 s, 5xx ou circuit breaker aberto): vaga liberada; repita a mesma Idempotency-Key.' })
  @ApiResponse({ status: 502, description: 'Payment recusou a cobrança: vaga liberada.' })
  create(@Headers() headers: Record<string, string | undefined>, @Body() body: CreateRegistration) {
    const key = headers['idempotency-key'];
    if (!key || key.length > 128) throw new HttpException('Idempotency-Key é obrigatória (até 128 caracteres).', 400);
    return this.checkout.register(actor(headers), body.targetId, key, headers.traceparent);
  }
  @Get('me') mine(@Headers() headers: Record<string, string | undefined>) { return this.service.list(actor(headers)); }
  @Get('managed') managed(@Headers() headers: Record<string, string | undefined>) { return this.service.list(actor(headers), true); }
  @Patch('events/:id/seats')
  configure(@Headers() headers: Record<string, string | undefined>, @Param('id', ParseUUIDPipe) id: string, @Body() body: ConfigureSeats) {
    return this.service.configure(actor(headers), id, body.capacity, body.occupied);
  }
  @Get(':id')
  get(@Headers() headers: Record<string, string | undefined>, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(actor(headers), id);
  }
  @Patch('activities/:id/capacity')
  configureActivity(@Headers() headers: Record<string, string | undefined>, @Param('id', ParseUUIDPipe) id: string, @Body() body: ConfigureCapacity) {
    return this.service.configureActivity(actor(headers), id, body.capacity);
  }
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Headers() headers: Record<string, string | undefined>, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.cancel(actor(headers), id);
  }
}
