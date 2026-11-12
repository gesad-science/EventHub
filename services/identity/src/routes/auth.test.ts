import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type pg from 'pg';
import { buildApp } from '../app.js';
import type { TokenService } from '../tokens.js';

const userId = '11111111-1111-4111-8111-111111111111';
const orgId = '22222222-2222-4222-8222-222222222222';
let calls: Array<{ sql: string; params: unknown[] }> = [];
let duplicate = false;
const pool = {
  async query(sql: string, params: unknown[]) {
    calls.push({ sql, params });
    if (duplicate) throw Object.assign(new Error('duplicate'), { code: '23505' });
    return { rows: [{ id: userId, email: params[1], name: params[2], roles: ['organizer'], org_id: orgId }] };
  },
} as pg.Pool;
const tokens = { jwks: { keys: [] }, ttlSeconds: 3600, sign: async () => 'token' } as TokenService;
let app: Awaited<ReturnType<typeof buildApp>>;

describe('cadastro público de organizador', () => {
  before(async () => { app = await buildApp({ pool, tokens }); });
  after(async () => { await app.close(); });

  it('cria organização e usuário na mesma instrução, sem aceitar org_id ou papéis do cliente', async () => {
    calls = [];
    duplicate = false;
    const res = await app.inject({
      method: 'POST', url: '/auth/register/organizer',
      payload: { email: 'ana@example.com', name: ' Ana ', password: 'senha-forte', organizationName: ' Nova Org ', orgId: userId, roles: ['staff'] },
    });
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.json(), { id: userId, email: 'ana@example.com', name: 'Ana', roles: ['organizer'], orgId });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /WITH new_org AS/);
    assert.match(calls[0].sql, /'\{organizer\}'/);
    assert.deepEqual(calls[0].params.slice(0, 3), ['Nova Org', 'ana@example.com', 'Ana']);
    assert.notEqual(calls[0].params[3], 'senha-forte');
  });

  it('recusa nome de organização em branco sem consultar o banco', async () => {
    calls = [];
    const res = await app.inject({
      method: 'POST', url: '/auth/register/organizer',
      payload: { email: 'ana@example.com', name: 'Ana', password: 'senha-forte', organizationName: '   ' },
    });
    assert.equal(res.statusCode, 400);
    assert.match(String(res.headers['content-type']), /^application\/problem\+json/);
    assert.equal(calls.length, 0);
  });

  it('informa conflito de e-mail', async () => {
    duplicate = true;
    const res = await app.inject({
      method: 'POST', url: '/auth/register/organizer',
      payload: { email: 'ana@example.com', name: 'Ana', password: 'senha-forte', organizationName: 'Org' },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().detail, 'e-mail já cadastrado');
  });
});
