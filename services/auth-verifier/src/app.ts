import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import Fastify, { type FastifyReply } from 'fastify';
import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { Type } from 'typebox';

export interface VerifierOptions {
  keys: JWTVerifyGetKey;
  issuer: string;
  audience: string;
}

// Headers que o Traefik copia da resposta do verifier para a requisição encaminhada
// (authResponseHeaders no middleware ForwardAuth).
export const IDENTITY_HEADERS = ['x-user-id', 'x-user-email', 'x-user-roles', 'x-org-id'] as const;

function problem(reply: FastifyReply, status: number, title: string, detail: string) {
  if (status === 401) reply.header('www-authenticate', `Bearer error="invalid_token", error_description="${detail}"`);
  return reply
    .status(status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title, status, detail });
}

export async function buildApp({ keys, issuer, audience }: VerifierOptions) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } }).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(swagger, {
    openapi: { info: { title: 'EventHub Auth Verifier', version: '0.1.0' } },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/health', { schema: { hide: true } }, async () => ({ status: 'ok' }));

  // Chamado pelo Traefik (ForwardAuth) antes de cada requisição protegida. O Traefik repassa os
  // headers da requisição original; 2xx libera a requisição, qualquer outro status volta ao cliente.
  app.all(
    '/verify',
    {
      schema: {
        summary: 'Valida o Bearer token e devolve a identidade em headers X-User-*',
        querystring: Type.Object({
          roles: Type.Optional(
            Type.String({ description: 'Papéis aceitos, separados por vírgula (basta ter um deles)' }),
          ),
        }),
      },
    },
    async (req, reply) => {
      const [scheme, token] = (req.headers.authorization ?? '').split(' ');
      if (scheme?.toLowerCase() !== 'bearer' || !token) {
        return problem(reply, 401, 'Unauthorized', 'token ausente');
      }

      let payload;
      try {
        ({ payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'] }));
      } catch (err) {
        if (err instanceof errors.JWTExpired) return problem(reply, 401, 'Unauthorized', 'token expirado');
        if (err instanceof errors.JOSEError && !(err instanceof errors.JWKSTimeout)) {
          return problem(reply, 401, 'Unauthorized', 'token inválido');
        }
        // Sem acesso ao JWKS do identity não dá para decidir: 503 em vez de negar ou liberar.
        req.log.error({ err }, 'falha ao obter o JWKS');
        return problem(reply, 503, 'Service Unavailable', 'não foi possível validar o token agora');
      }

      const roles = Array.isArray(payload.roles) ? payload.roles.filter((r: unknown): r is string => typeof r === 'string') : [];
      if (!payload.sub) return problem(reply, 401, 'Unauthorized', 'token sem sub');

      const required = req.query.roles?.split(',').map((r) => r.trim()).filter(Boolean) ?? [];
      if (required.length && !required.some((r) => roles.includes(r))) {
        return problem(reply, 403, 'Forbidden', `requer um dos papéis: ${required.join(', ')}`);
      }

      reply.header('x-user-id', payload.sub);
      reply.header('x-user-roles', roles.join(','));
      if (typeof payload.email === 'string') reply.header('x-user-email', payload.email);
      if (typeof payload.org_id === 'string') reply.header('x-org-id', payload.org_id);
      return reply.status(200).send();
    },
  );

  return app;
}
