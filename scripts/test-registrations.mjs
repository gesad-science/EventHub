import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const run = randomUUID();
const password = 'senha-teste-registration';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function http(method, path, body, token, key) {
  const response = await fetch(base + path, {
    method, headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const data = response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : { detail: text };
  return { status: response.status, data };
}
async function ok(status, ...args) {
  const result = await http(...args);
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
}
async function eventually(check, message) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(message);
}
async function account(index) {
  const email = `registration-${run}-${index}@example.com`;
  for (; ;) {
    const result = await http('POST', '/auth/register', { email, password, name: `Participante ${index}` });
    if (result.status === 429) { await delay(500); continue; }
    assert.equal(result.status, 201, JSON.stringify(result.data));
    break;
  }
  for (; ;) {
    const result = await http('POST', '/auth/login', { email, password });
    if (result.status === 429) { await delay(500); continue; }
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.accessToken;
  }
}
const organizer = (await ok(200, 'POST', '/auth/login', { email: 'organizer@eventhub.local', password: 'eventhub-demo' })).accessToken;
const starts = new Date(Date.now() + 86400000);
const ends = new Date(starts.getTime() + 86400000);
const createdEvents = [];
async function event(price = 0, capacity = 50, occupied = 0) {
  const result = await ok(201, 'POST', '/api/v1/events', {
    title: `Registration smoke ${run} ${price}`, description: 'Teste de inscrições reais',
    modality: 'ONLINE', online_url: 'https://example.com', capacity, seats_taken: occupied, price,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
  }, organizer);
  createdEvents.push(result.id);
  await ok(200, 'POST', `/api/v1/events/${result.id}/publish`, undefined, organizer);
  await eventually(async () => {
    const resultConfig = await http('PATCH', `/api/v1/registrations/events/${result.id}/seats`, { capacity, occupied }, organizer);
    return resultConfig.status === 200;
  }, 'Snapshot não sincronizado.');
  return result;
}
try {
  const free = await event();
  await ok(401, 'GET', '/api/v1/registrations/me');
  const forged = await fetch(base + '/api/v1/registrations/me', {
    headers: { 'X-User-Id': randomUUID(), 'X-User-Roles': 'participant' },
  });
  assert.equal(forged.status, 401);
  await ok(403, 'POST', '/api/v1/registrations', { targetId: free.id }, organizer, randomUUID());
  const activity = await ok(201, 'POST', `/api/v1/events/${free.id}/activities`, {
    title: 'Atividade gratuita', capacity: 5, price: 0,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
  }, organizer);
  const participants = new Array(200);
  let cursor = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < participants.length) {
      const index = cursor++;
      participants[index] = await account(index);
    }
  }));
  console.log('ok   200 participantes autenticados');
  const results = await Promise.all(participants.map(token =>
    http('POST', '/api/v1/registrations', { targetId: free.id }, token, randomUUID())));
  assert.equal(results.filter(result => result.status === 201).length, 50);
  assert.equal(results.filter(result => result.status === 409).length, 150);
  console.log('ok   exatamente 50 inscrições confirmadas em 200 requisições');
  const winners = results.flatMap((result, index) => result.status === 201 ? [{ token: participants[index], registration: result.data }] : []);
  const mine = await ok(200, 'GET', '/api/v1/registrations/me', undefined, winners[0].token);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].kind, 'event');
  console.log('ok   inscrição em evento não inscreve em atividades');
  await eventually(async () => (await ok(200, 'GET', `/api/v1/public/events/${free.id}`)).seats_available === 0, 'Projeção do evento incorreta.');

  const key = randomUUID();
  const duplicate = await ok(201, 'POST', '/api/v1/registrations', { targetId: free.id }, winners[0].token, key);
  assert.equal(duplicate.id, winners[0].registration.id);
  await ok(409, 'POST', '/api/v1/registrations', { targetId: activity.id }, winners[0].token, key);
  const activityResults = await Promise.all(winners.slice(0, 10).map(item =>
    http('POST', '/api/v1/registrations', { targetId: activity.id }, item.token, randomUUID())));
  assert.equal(activityResults.filter(result => result.status === 201).length, 5);
  assert.equal(activityResults.filter(result => result.status === 409).length, 5);
  await ok(409, 'PATCH', `/api/v1/registrations/activities/${activity.id}/capacity`, { capacity: 4 }, organizer);
  await ok(404, 'PATCH', `/api/v1/registrations/events/${activity.id}/seats`, { capacity: 10, occupied: 5 }, organizer);
  const activityWinner = activityResults.findIndex(result => result.status === 201);
  await ok(200, 'POST', `/api/v1/registrations/${winners[activityWinner].registration.id}/cancel`, undefined, winners[activityWinner].token);
  await eventually(async () => {
    const event = await ok(200, 'GET', `/api/v1/public/events/${free.id}`);
    const program = await ok(200, 'GET', `/api/v1/public/activities/${activity.id}`);
    return event.seats_available === 1 && program.seats_available === 1;
  }, 'Cancelamento não atualizou vagas do evento e da atividade.');
  console.log('ok   cancelamento em cascata libera vagas no catálogo');
  await ok(409, 'PATCH', `/api/v1/registrations/events/${free.id}/seats`, { capacity: 60, occupied: 48 }, organizer);
  await ok(200, 'PATCH', `/api/v1/registrations/events/${free.id}/seats`, { capacity: 60, occupied: 50 }, organizer);
  await eventually(async () => (await ok(200, 'GET', `/api/v1/public/events/${free.id}`)).seats_available === 10, 'Ocupação manual não projetada.');
  console.log('ok   ocupação manual respeita inscrições confirmadas');
  const outsider = participants[results.findIndex(result => result.status === 409)];
  const remainingActivity = await ok(201, 'POST', '/api/v1/registrations', { targetId: activity.id },
    winners[activityWinner].token, randomUUID());
  await ok(409, 'POST', '/api/v1/registrations', { targetId: activity.id }, outsider, randomUUID());
  assert.ok(!(await ok(200, 'GET', '/api/v1/registrations/me', undefined, outsider)).some(item => item.eventId === free.id));
  await ok(404, 'POST', `/api/v1/registrations/${remainingActivity.id}/cancel`, undefined, outsider);
  await ok(403, 'GET', '/api/v1/registrations/managed', undefined, outsider);
  console.log('ok   falha na atividade reverte inscrição automática no evento; autorização protege inscrições');
  const optionalActivity = await ok(201, 'POST', `/api/v1/events/${free.id}/activities`, {
    title: 'Atividade sem inscrição', capacity: 2, price: 0, registration_required: false,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
  }, organizer);
  await eventually(async () => (await http('PATCH', `/api/v1/registrations/activities/${optionalActivity.id}/capacity`, {
    capacity: 2,
  }, organizer)).status === 200, 'Atividade sem inscrição não sincronizada.');
  await ok(409, 'POST', '/api/v1/registrations', { targetId: optionalActivity.id }, outsider, randomUUID());
  assert.ok(!(await ok(200, 'GET', '/api/v1/registrations/me', undefined, outsider)).some(item => item.eventId === free.id));
  await ok(403, 'PATCH', `/api/v1/registrations/activities/${activity.id}/capacity`, { capacity: 7 }, outsider);
  await ok(200, 'PATCH', `/api/v1/registrations/activities/${activity.id}/capacity`, { capacity: 7 }, organizer);
  await eventually(async () => (await ok(200, 'GET', `/api/v1/public/activities/${activity.id}`)).seats_available === 2,
    'Capacidade da atividade não projetada.');
  await ok(422, 'PATCH', `/api/v1/activities/${activity.id}`, { capacity: 4 }, organizer);
  await ok(200, 'PATCH', `/api/v1/activities/${activity.id}`, { title: 'Atividade com capacidade autoritativa' }, organizer);
  await eventually(async () => {
    const program = await ok(200, 'GET', `/api/v1/public/activities/${activity.id}`);
    return program.title === 'Atividade com capacidade autoritativa' && program.capacity === 7;
  }, 'Edição de metadados alterou capacidade autoritativa.');
  await ok(200, 'PATCH', `/api/v1/registrations/activities/${activity.id}/capacity`, { capacity: null }, organizer);
  await eventually(async () => (await ok(200, 'GET', `/api/v1/public/activities/${activity.id}`)).capacity === null,
    'Capacidade ilimitada não projetada.');
  console.log('ok   capacidade da atividade é autoritativa e não pode ignorar inscrições');
  await ok(200, 'POST', `/api/v1/registrations/${remainingActivity.id}/cancel`, undefined, winners[activityWinner].token);
  const afterActivityCancellation = await ok(200, 'GET', '/api/v1/registrations/me', undefined, winners[activityWinner].token);
  assert.ok(afterActivityCancellation.some(item => item.eventId === free.id && item.kind === 'event' && item.status === 'confirmed'));
  assert.equal(afterActivityCancellation.find(item => item.id === remainingActivity.id).status, 'cancelled');
  console.log('ok   cancelamento somente da atividade mantém a inscrição no evento');
  const occupiedEvent = await event(0, 2, 1);
  const lastSeat = await ok(201, 'POST', '/api/v1/registrations', { targetId: occupiedEvent.id }, outsider, randomUUID());
  await ok(409, 'POST', '/api/v1/registrations', { targetId: occupiedEvent.id }, participants[199], randomUUID());
  await ok(200, 'POST', `/api/v1/registrations/${lastSeat.id}/cancel`, undefined, outsider);
  await eventually(async () => {
    const event = await ok(200, 'GET', `/api/v1/public/events/${occupiedEvent.id}`);
    return event.seats_taken === 1 && event.seats_available === 1;
  }, 'Cancelamento alterou ocupação externa configurada pelo organizador.');
  console.log('ok   ocupação inicial é preservada no cancelamento de inscrições');

  const paid = await event(10, 3);
  const paidActivity = await ok(201, 'POST', `/api/v1/events/${paid.id}/activities`, {
    title: 'Atividade paga', capacity: 2, price: 5,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
  }, organizer);
  await delay(3000);
  const pending = await ok(201, 'POST', '/api/v1/registrations', { targetId: paidActivity.id }, participants[199], randomUUID());
  assert.equal(pending.status, 'pending_payment');
  const paidMine = await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[199]);
  const paidEntries = paidMine.filter(item => item.eventId === paid.id);
  assert.equal(paidEntries.length, 2);
  assert.ok(paidEntries.every(item => item.status === 'pending_payment'));
  assert.deepEqual(paidEntries.map(item => item.price).sort((a, b) => a - b), [5, 10]);
  await eventually(async () => {
    const event = await ok(200, 'GET', `/api/v1/public/events/${paid.id}`);
    return event.seats_taken === 0 && event.seats_reserved === 1;
  }, 'Reserva paga não refletida.');
  console.log('ok   atividade implica inscrição no evento; pagamentos distintos ficam pendentes');
  const dependentActivity = await ok(201, 'POST', `/api/v1/events/${paid.id}/activities`, {
    title: 'Atividade gratuita de evento pago', capacity: 2, price: 0,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
  }, organizer);
  await eventually(async () => (await http('PATCH', `/api/v1/registrations/activities/${dependentActivity.id}/capacity`, {
    capacity: 2,
  }, organizer)).status === 200, 'Atividade gratuita não sincronizada.');
  const dependent = await ok(201, 'POST', '/api/v1/registrations', { targetId: dependentActivity.id }, participants[199], randomUUID());
  assert.equal(dependent.status, 'pending_payment');
  assert.equal(dependent.price, 0);
  const parent = paidEntries.find(item => item.kind === 'event');
  const expirationCode = `
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient();
  (async () => {
    await db.$executeRawUnsafe("UPDATE registrations SET expires_at = now() - interval '1 second' WHERE id = $1::uuid AND status = 'pending_payment'", ${JSON.stringify(parent.id)});
    await db.$disconnect();
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;
  execFileSync('kubectl', ['-n', 'eventhub', 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: expirationCode, stdio: ['pipe', 'inherit', 'inherit'],
  });
  await eventually(async () => {
    const entries = await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[199]);
    const expired = entries.filter(item => item.eventId === paid.id);
    return expired.length === 3 && expired.every(item => item.status === 'expired');
  }, 'Expiração do evento não expirou atividades pendentes.');
  await eventually(async () => (await ok(200, 'GET', `/api/v1/public/events/${paid.id}`)).seats_available === 3, 'Expiração não liberou vagas.');
  await eventually(async () => {
    const activity = await ok(200, 'GET', `/api/v1/public/activities/${paidActivity.id}`);
    const dependent = await ok(200, 'GET', `/api/v1/public/activities/${dependentActivity.id}`);
    return activity.seats_available === 2 && dependent.seats_available === 2;
  }, 'Expiração não liberou vagas das atividades.');
  console.log('ok   job de expiração libera vagas e expira atividades dependentes');
} finally {
  for (const id of createdEvents)
    await ok(200, 'POST', `/api/v1/events/${id}/cancel`, { reason: 'Fim do teste de integração' }, organizer);
}
console.log('Contas e eventos cancelados de teste permanecem no banco.');
