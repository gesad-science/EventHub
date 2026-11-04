import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { hashPassword } from './passwords.js';

const DEMO_ORG = { id: '00000000-0000-4000-8000-000000000001', name: 'Universidade Demo' };

const DEMO_USERS = [
  { email: 'organizer@eventhub.local', name: 'Organizadora Demo', roles: ['organizer'], orgId: DEMO_ORG.id },
  { email: 'staff@eventhub.local', name: 'Staff Demo', roles: ['staff'], orgId: DEMO_ORG.id },
];

// Cria a organização e os usuários de demonstração se ainda não existirem.
export async function seedDemoUsers(pool: pg.Pool, password: string, log: FastifyBaseLogger) {
  await pool.query('INSERT INTO organizations (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [
    DEMO_ORG.id,
    DEMO_ORG.name,
  ]);
  for (const u of DEMO_USERS) {
    const { rowCount } = await pool.query(
      `INSERT INTO users (email, name, password_hash, roles, org_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ((lower(email))) DO NOTHING`,
      [u.email, u.name, await hashPassword(password), u.roles, u.orgId],
    );
    if (rowCount) log.info({ email: u.email }, 'usuário de demonstração criado');
  }
}
