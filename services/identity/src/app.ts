import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Fastify from 'fastify';
import type pg from 'pg';
import { registerProblemHandlers } from './problem.js';
import { authRoutes } from './routes/auth.js';
import type { TokenService } from './tokens.js';

export async function buildApp({ pool, tokens }: { pool: pg.Pool; tokens: TokenService }) {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    // Atrás do Traefik: usa X-Forwarded-For para o IP do cliente nos logs.
    trustProxy: true,
  }).withTypeProvider<TypeBoxTypeProvider>();

  registerProblemHandlers(app);

  await app.register(swagger, {
    openapi: { info: { title: 'EventHub Identity', version: '0.1.0' } },
  });
  // Fica sob /auth para ser alcançável pelo gateway.
  await app.register(swaggerUi, { routePrefix: '/auth/docs' });

  app.get('/health', { schema: { hide: true } }, async () => ({ status: 'ok' }));
  app.get('/health/ready', { schema: { hide: true } }, async () => {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  });

  await app.register(authRoutes, { pool, tokens });
  return app;
}
