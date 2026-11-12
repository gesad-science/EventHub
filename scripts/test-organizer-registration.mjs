import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const suffix = randomUUID();
const password = 'senha-teste-eventhub';

async function request(method, path, body, token, headers = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  return { status: response.status, data };
}

async function expectStatus(expected, description, ...args) {
  const result = await request(...args);
  assert.equal(result.status, expected, `${description}: ${JSON.stringify(result.data)}`);
  console.log(`ok   ${description} (${expected})`);
  return result.data;
}

async function registerOrganizer(index) {
  const account = {
    email: `organizer-smoke-${suffix}-${index}@example.com`,
    name: `Organizador teste ${index}`,
    password,
    organizationName: `Organização teste ${suffix}-${index}`,
  };
  const user = await expectStatus(201, `cadastro organizador ${index}`, 'POST', '/auth/register/organizer', account);
  assert.deepEqual(user.roles, ['organizer']);
  assert.ok(user.orgId);
  const login = await expectStatus(200, `login organizador ${index}`, 'POST', '/auth/login', {
    email: account.email, password,
  });
  const me = await expectStatus(200, `perfil organizador ${index}`, 'GET', '/auth/me', undefined, login.accessToken);
  assert.equal(me.orgId, user.orgId);
  return { account, user, token: login.accessToken };
}

const first = await registerOrganizer(1);
await expectStatus(409, 'e-mail duplicado', 'POST', '/auth/register/organizer', first.account);
await expectStatus(400, 'organização em branco', 'POST', '/auth/register/organizer', {
  ...first.account, email: `invalid-${suffix}@example.com`, organizationName: '   ',
});
const second = await registerOrganizer(2);
assert.notEqual(first.user.orgId, second.user.orgId);

const participant = {
  email: `participant-smoke-${suffix}@example.com`, name: 'Participante teste', password,
  roles: ['organizer'], orgId: first.user.orgId,
};
const participantUser = await expectStatus(201, 'cadastro de participante', 'POST', '/auth/register', participant);
assert.deepEqual(participantUser.roles, ['participant']);
assert.equal(participantUser.orgId, null);
const participantLogin = await expectStatus(200, 'login de participante', 'POST', '/auth/login', {
  email: participant.email, password,
});
await expectStatus(403, 'participante não pode gerir eventos', 'GET', '/api/v1/events', undefined, participantLogin.accessToken, {
  'x-org-id': first.user.orgId, 'x-user-roles': 'organizer',
});

const starts = new Date(Date.now() + 30 * 86400000);
const ends = new Date(starts.getTime() + 86400000);
const event = await expectStatus(201, 'organizador cria evento', 'POST', '/api/v1/events', {
  title: `Teste cadastro organizador ${suffix}`, description: 'Evento do teste de integração',
  modality: 'ONLINE', online_url: 'https://example.com', starts_at: starts.toISOString(), ends_at: ends.toISOString(),
}, first.token, { 'x-org-id': second.user.orgId });
assert.equal(event.organization_id, first.user.orgId);
await expectStatus(404, 'outra organização não acessa evento', 'GET', `/api/v1/events/${event.id}`, undefined, second.token, {
  'x-org-id': first.user.orgId,
});
await expectStatus(200, 'cancelamento do evento de teste', 'POST', `/api/v1/events/${event.id}/cancel`, {
  reason: 'Fim do teste de integração',
}, first.token);
console.log('Contas e evento cancelado de teste permanecem no banco.');
