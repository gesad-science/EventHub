import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type pg from 'pg';
import { Type } from 'typebox';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../passwords.js';
import { HttpProblem, ProblemSchema } from '../problem.js';
import type { TokenService } from '../tokens.js';

const UserSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  email: Type.String(),
  name: Type.String(),
  roles: Type.Array(Type.String()),
  orgId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
});

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  roles: string[];
  org_id: string | null;
}

const toUser = (row: UserRow) => ({
  id: row.id,
  email: row.email,
  name: row.name,
  roles: row.roles,
  orgId: row.org_id,
});

export const authRoutes: FastifyPluginAsyncTypebox<{ pool: pg.Pool; tokens: TokenService }> = async (
  app,
  { pool, tokens },
) => {
  app.post(
    '/auth/register',
    {
      schema: {
        tags: ['auth'],
        summary: 'Cria uma conta de participante',
        body: Type.Object({
          email: Type.String({ format: 'email', maxLength: 254 }),
          name: Type.String({ minLength: 1, maxLength: 120 }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
        }),
        response: { 201: UserSchema, 400: ProblemSchema, 409: ProblemSchema },
      },
    },
    async (req, reply) => {
      const { email, name, password } = req.body;
      try {
        const { rows } = await pool.query<UserRow>(
          `INSERT INTO users (email, name, password_hash, roles)
           VALUES ($1, $2, $3, '{participant}')
           RETURNING *`,
          [email, name, await hashPassword(password)],
        );
        return reply.status(201).send(toUser(rows[0]));
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new HttpProblem(409, 'Conflict', 'e-mail já cadastrado');
        }
        throw err;
      }
    },
  );

  app.post(
    '/auth/register/organizer',
    {
      schema: {
        tags: ['auth'],
        summary: 'Cria um organizador e uma nova organização',
        body: Type.Object({
          email: Type.String({ format: 'email', maxLength: 254 }),
          name: Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' }),
          password: Type.String({ minLength: 8, maxLength: 128 }),
          organizationName: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' }),
        }),
        response: { 201: UserSchema, 400: ProblemSchema, 409: ProblemSchema },
      },
    },
    async (req, reply) => {
      const { email, name, password, organizationName } = req.body;
      try {
        const { rows } = await pool.query<UserRow>(
          `WITH new_org AS (
             INSERT INTO organizations (name) VALUES ($1) RETURNING id
           )
           INSERT INTO users (email, name, password_hash, roles, org_id)
           SELECT $2, $3, $4, '{organizer}', id FROM new_org
           RETURNING *`,
          [organizationName.trim(), email, name.trim(), await hashPassword(password)],
        );
        return reply.status(201).send(toUser(rows[0]));
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new HttpProblem(409, 'Conflict', 'e-mail já cadastrado');
        }
        throw err;
      }
    },
  );

  app.post(
    '/auth/login',
    {
      schema: {
        tags: ['auth'],
        summary: 'Troca e-mail e senha por um access token (JWT RS256)',
        body: Type.Object({
          email: Type.String({ maxLength: 254 }),
          password: Type.String({ maxLength: 128 }),
        }),
        response: {
          200: Type.Object({
            accessToken: Type.String(),
            tokenType: Type.Literal('Bearer'),
            expiresIn: Type.Integer(),
          }),
          401: ProblemSchema,
        },
      },
    },
    async (req) => {
      const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE lower(email) = lower($1)', [
        req.body.email,
      ]);
      const user = rows[0];
      const ok = await verifyPassword(req.body.password, user?.password_hash ?? DUMMY_HASH);
      if (!user || !ok) throw new HttpProblem(401, 'Unauthorized', 'credenciais inválidas');

      return {
        accessToken: await tokens.sign(toUser(user)),
        tokenType: 'Bearer' as const,
        expiresIn: tokens.ttlSeconds,
      };
    },
  );

  // Rota protegida pelo gateway: o Traefik só encaminha depois do auth-verifier validar o token,
  // e o usuário chega no header X-User-Id.
  app.get(
    '/auth/me',
    {
      schema: {
        tags: ['auth'],
        summary: 'Dados do usuário autenticado',
        headers: Type.Object({ 'x-user-id': Type.Optional(Type.String()) }),
        response: { 200: UserSchema, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (req) => {
      const userId = req.headers['x-user-id'];
      if (!userId) throw new HttpProblem(401, 'Unauthorized', 'requisição sem usuário autenticado');

      const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE id::text = $1', [userId]);
      if (!rows[0]) throw new HttpProblem(404, 'Not Found', 'usuário não encontrado');
      return toUser(rows[0]);
    },
  );

  app.get(
    '/.well-known/jwks.json',
    { schema: { tags: ['auth'], summary: 'Chaves públicas para validar os tokens' } },
    async (_req, reply) => {
      reply.header('cache-control', 'public, max-age=300');
      return tokens.jwks;
    },
  );
};
