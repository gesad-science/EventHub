import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const namespace = process.env.NAMESPACE ?? 'eventhub';
const run = randomUUID();
const password = `Teste-${randomUUID()}`;
const observer = `q.smoke.checkin.${run}`;
const events = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const kubectl = (...args) => execFileSync('kubectl', ['-n', namespace, ...args], { encoding: 'utf8' });
const initialReplicas = name => Number(JSON.parse(kubectl('get', 'deployment', name, '-o', 'json')).spec.replicas);
const originalCatalog = initialReplicas('catalog-service');
const originalCheckin = initialReplicas('checkin');
assert.ok(originalCatalog > 0 && originalCheckin > 0, 'Catalog e Checkin devem estar ativos antes do smoke.');
let catalogStopped = false, checkinScaled = false, organizer;

async function http(method, path, body, token, headers = {}) {
  const response = await fetch(base + path, {
    method, headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}), ...headers,
    }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  return { status: response.status, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}
async function expect(status, ...args) {
  const result = await http(...args);
  assert.equal(result.status, status, `${args[0]} ${args[1]}: ${JSON.stringify(result.data)}`);
  return result.data;
}
async function until(check, label) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await pause(250);
  }
  throw new Error(`Timeout: ${label}`);
}
async function waitGateway(name) {
  await until(async () => {
    try {
      const result = await http('GET', `/health/${name}`);
      if ([502, 503, 504].includes(result.status)) {
        console.warn(`Aguardando ${name} no gateway: HTTP ${result.status}`);
        return false;
      }
      assert.equal(result.status, 200, JSON.stringify(result.data));
      return true;
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'TimeoutError') throw error;
      console.warn(`Aguardando atualização da rota de ${name} no gateway.`);
      return false;
    }
  }, `readiness de ${name} pelo gateway`);
}
async function login(email, pass) {
  let token;
  await until(async () => {
    const result = await http('POST', '/auth/login', { email, password: pass });
    if (result.status === 429) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    token = result.data.accessToken;
    return true;
  }, 'login');
  return token;
}
async function participant(label) {
  const email = `checkin-${label}-${run}@example.com`, name = `Participante ${label} ${run}`;
  await expect(201, 'POST', '/auth/register', { email, name, password });
  const token = await login(email, password);
  const profile = await expect(200, 'GET', '/auth/me', undefined, token);
  return { id: profile.id, email, name, token };
}
async function createEvent(title, price = 0) {
  const event = await expect(201, 'POST', '/api/v1/events', {
    title: `Check-in ${title} ${run}`, description: 'Smoke real de presença, sem simular attendance.',
    modality: 'ONLINE', online_url: 'https://example.com', capacity: 20, price,
    starts_at: new Date(Date.now() - 60000).toISOString(),
    ends_at: new Date(Date.now() + 7200000).toISOString(),
  }, organizer);
  events.push(event.id);
  await expect(200, 'POST', `/api/v1/events/${event.id}/publish`, undefined, organizer);
  return event;
}
async function register(user, targetId) {
  let row;
  const key = randomUUID();
  await until(async () => {
    const result = await http('POST', '/api/v1/registrations', { targetId }, user.token, { 'idempotency-key': key });
    if ([502, 503, 504].includes(result.status)) {
      console.warn(`Aguardando Registration/snapshot: HTTP ${result.status}`);
      return false;
    }
    // Snapshot do Catalog ainda não publicado no Registration (consistência eventual).
    if (result.status === 409 && ['Evento não disponível para inscrições.', 'Atividade não disponível para inscrições.']
      .includes(result.data.detail)) return false;
    assert.equal(result.status, 202, JSON.stringify(result.data));
    row = result.data;
    return true;
  }, 'snapshot do destino');
  if (row.status !== 'pending_payment') {
    await until(async () => {
      row = await expect(200, 'GET', `/api/v1/registrations/${row.id}`, undefined, user.token);
      return row.status === 'confirmed';
    }, 'inscrição confirmada');
  }
  return row;
}
async function roster(targetId, user, status = 'confirmed') {
  let row;
  await until(async () => {
    const result = await http('GET', `/api/v1/checkins/targets/${targetId}/registrations`, undefined, organizer);
    if ([404, 503].includes(result.status)) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    row = result.data.find(item => item.participantId === user.id && item.status === status);
    return !!row;
  }, 'roster sincronizado');
  assert.equal(row.participantName, user.name);
  assert.equal(row.participantEmail, user.email);
  return row;
}
async function checkinStatus(id, expected) {
  let row;
  await until(async () => {
    let result;
    try {
      result = await http('GET', `/api/v1/checkins/registrations/${id}`, undefined, organizer);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'TimeoutError') throw error;
      console.warn('Aguardando nova conexão do gateway após reinício do Checkin.');
      return false;
    }
    if ([502, 503, 504].includes(result.status)) {
      console.warn(`Aguardando propagação do rollout Checkin no gateway: HTTP ${result.status}`);
      return false;
    }
    assert.equal(result.status, 200, JSON.stringify(result.data));
    row = result.data;
    return row.checkinStatus === expected;
  }, `check-in ${expected}`);
  return row;
}
async function scale(name, replicas) {
  kubectl('scale', `deployment/${name}`, `--replicas=${replicas}`);
  if (replicas === 0) {
    kubectl('wait', '--for=delete', 'pod', '-l', `app=${name}`, '--timeout=90s');
  } else {
    await until(() => {
      const pods = JSON.parse(kubectl('get', 'pods', '-l', `app=${name}`, '-o', 'json')).items;
      return pods.filter(pod => !pod.metadata.deletionTimestamp &&
        pod.status.conditions?.some(condition => condition.type === 'Ready' && condition.status === 'True')).length === replicas;
    }, `${replicas} pods prontos de ${name}`);
    await waitGateway(name === 'catalog-service' ? 'catalog' : name);
  }
}
function broker(action) {
  const code = `
    const amqp = require('amqplib');
    (async () => {
      const connection = await amqp.connect(process.env.RABBITMQ_URL);
      try {
        const channel = await connection.createChannel(), queue = ${JSON.stringify(observer)};
        const result = [];
        if (${JSON.stringify(action)} === 'setup') {
          await channel.assertQueue(queue, { durable: false });
          await channel.bindQueue(queue, 'eventhub.events', 'attendance.checked_in');
        } else if (${JSON.stringify(action)} === 'cleanup') await channel.deleteQueue(queue);
        else for (;;) {
          const message = await channel.get(queue, { noAck: true });
          if (!message) break;
          result.push(JSON.parse(message.content.toString()));
        }
        console.log(JSON.stringify(result));
      } finally { await connection.close(); }
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
  return JSON.parse(execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: code, encoding: 'utf8',
  }));
}
async function concurrentCheckin(id) {
  const replies = await Promise.all(Array.from({ length: 24 }, () =>
    http('POST', `/api/v1/checkins/registrations/${id}`, undefined, organizer)));
  for (const result of replies) assert.ok([200, 202].includes(result.status), JSON.stringify(result));
  const confirmed = await checkinStatus(id, 'confirmed');
  const duplicate = await expect(200, 'POST', `/api/v1/checkins/registrations/${id}`, undefined, organizer);
  assert.equal(duplicate.checkedInAt, confirmed.checkedInAt);
  const documentId = 'attendance:' + createHash('sha256')
    .update(confirmed.participantId).update('\0').update(confirmed.targetId).digest('hex');
  const document = JSON.parse(kubectl('exec', 'statefulset/couchdb', '--', 'sh', '-ec',
    `curl -fsS -u "$COUCHDB_USER:$COUCHDB_PASSWORD" http://127.0.0.1:5984/checkin/${documentId}`));
  assert.equal(document.docType, 'attendance');
  assert.equal(document.checkinStatus, 'confirmed');
  assert.equal(document.checkedInAt, confirmed.checkedInAt);
  assert.equal(document.attendanceRegistrationId, id);
}

try {
  await waitGateway('checkin');
  await waitGateway('registration');
  await expect(200, 'GET', '/checkin/openapi.json');
  await expect(200, 'GET', '/checkin/docs');
  await expect(401, 'GET', `/api/v1/checkins/targets/${randomUUID()}/registrations`, undefined, undefined, {
    'X-User-Id': randomUUID(), 'X-User-Roles': 'staff', 'X-Org-Id': randomUUID(),
  });
  organizer = await login(process.env.ORGANIZER_EMAIL ?? 'organizer@eventhub.local',
    process.env.ORGANIZER_PASSWORD ?? 'eventhub-demo');
  const ana = await participant('Ana'), bruno = await participant('Bruno');
  const otherEmail = `checkin-organizer-${run}@example.com`;
  await expect(201, 'POST', '/auth/register/organizer', {
    email: otherEmail, name: 'Outro organizador', password, organizationName: `Check-in outra org ${run}`,
  });
  const otherOrganizer = await login(otherEmail, password);
  broker('setup');
  const event = await createEvent('Principal');
  const activity = await expect(201, 'POST', `/api/v1/events/${event.id}/activities`, {
    title: 'Atividade com presença independente', capacity: 20,
    starts_at: new Date(Date.now() + 1800000).toISOString(),
    ends_at: new Date(Date.now() + 3600000).toISOString(),
  }, organizer);
  const activityRegistration = await register(ana, activity.id);
  const eventRegistration = (await expect(200, 'GET', '/api/v1/registrations/me', undefined, ana.token))
    .find(item => item.eventId === event.id && item.kind === 'event');
  assert.ok(eventRegistration);
  const brunoRegistration = await register(bruno, event.id);
  await roster(event.id, ana);
  await roster(activity.id, ana);
  await roster(event.id, bruno);
  await expect(403, 'GET', `/api/v1/checkins/targets/${event.id}/registrations`, undefined, ana.token);
  await expect(403, 'GET', `/api/v1/checkins/targets/${event.id}/registrations`, undefined, otherOrganizer);
  await expect(404, 'POST', `/api/v1/checkins/registrations/${randomUUID()}`, undefined, organizer);
  console.log('ok: perfis e inscrições reais, autenticação e isolamento entre organizações');

  await expect(202, 'POST', `/api/v1/checkins/registrations/${activityRegistration.id}`, undefined, organizer);
  assert.match((await checkinStatus(activityRegistration.id, 'rejected')).reason, /período/);
  console.log('ok: atividade fora do período recusada pelo Catalog via broker');

  checkinScaled = true;
  await scale('checkin', 3);
  await concurrentCheckin(eventRegistration.id);
  assert.equal((await expect(200, 'GET', `/api/v1/checkins/registrations/${activityRegistration.id}`, undefined, organizer)).checkinStatus, 'rejected');
  await expect(200, 'PATCH', `/api/v1/activities/${activity.id}`, {
    starts_at: new Date(Date.now() - 30000).toISOString(),
  }, organizer);
  await concurrentCheckin(activityRegistration.id);
  console.log('ok: 24 pedidos simultâneos por destino com três réplicas; presenças independentes e idempotentes');

  await until(async () => {
    const targets = await expect(200, 'GET', '/api/v1/certificates/targets', undefined, organizer);
    if (!targets.some(item => item.id === event.id)) return false;
    const candidates = await expect(200, 'GET', `/api/v1/certificates/targets/${activity.id}/participants`, undefined, organizer);
    return candidates.some(item => item.id === ana.id && item.name === ana.name && item.email === ana.email)
      && !candidates.some(item => item.id === bruno.id);
  }, 'dropdowns com dados do Identity e somente inscritos com check-in');
  const issueBody = { participantId: ana.id, targetId: activity.id };
  let certificate;
  await until(async () => {
    const result = await http('POST', '/api/v1/certificates', issueBody, organizer);
    if ([409, 503].includes(result.status)) return false;
    assert.equal(result.status, 201, JSON.stringify(result.data));
    certificate = result.data;
    assert.equal(certificate.participantName, ana.name);
    return true;
  }, 'certificado com presença real antes do término');
  assert.ok((await expect(200, 'GET', '/api/v1/certificates/me', undefined, ana.token)).some(item => item.id === certificate.id));
  await expect(409, 'POST', '/api/v1/certificates', {
    participantId: bruno.id, targetId: activity.id,
  }, organizer);
  console.log('ok: certificado antes do término usa presença real; sem presença permanece inelegível');

  const paid = await expect(201, 'POST', `/api/v1/events/${event.id}/activities`, {
    title: 'Pagamento pendente não permite presença', price: 10, capacity: 20,
    starts_at: new Date(Date.now() + 1800000).toISOString(),
    ends_at: new Date(Date.now() + 3600000).toISOString(),
  }, organizer);
  const unpaid = await register(bruno, paid.id);
  await roster(paid.id, bruno, 'pending_payment');
  await expect(409, 'POST', `/api/v1/checkins/registrations/${unpaid.id}`, undefined, organizer);
  console.log('ok: lista também inscrições pendentes, sem permitir presença antes do pagamento');

  catalogStopped = true;
  await scale('catalog-service', 0);
  await expect(202, 'POST', `/api/v1/checkins/registrations/${brunoRegistration.id}`, undefined, organizer);
  await checkinStatus(brunoRegistration.id, 'pending');
  kubectl('rollout', 'restart', 'deployment/checkin');
  kubectl('rollout', 'status', 'deployment/checkin', '--timeout=180s');
  await checkinStatus(brunoRegistration.id, 'pending');
  await scale('catalog-service', originalCatalog);
  catalogStopped = false;
  await checkinStatus(brunoRegistration.id, 'confirmed');
  console.log('ok: Catalog indisponível e reinício do Checkin preservam pedido; recuperação confirma via RabbitMQ');

  const cancelled = await createEvent('Cancelado');
  const cancelledRegistration = await register(ana, cancelled.id);
  await roster(cancelled.id, ana);
  await expect(200, 'POST', `/api/v1/events/${cancelled.id}/cancel`, { reason: 'Teste de recusa de check-in' }, organizer);
  const invalid = await http('POST', `/api/v1/checkins/registrations/${cancelledRegistration.id}`, undefined, organizer);
  assert.ok([202, 409].includes(invalid.status), JSON.stringify(invalid));
  if (invalid.status === 202) await checkinStatus(cancelledRegistration.id, 'rejected');
  const finalInvalid = await expect(200, 'GET', `/api/v1/checkins/registrations/${cancelledRegistration.id}`, undefined, organizer);
  assert.notEqual(finalInvalid.checkinStatus, 'confirmed');
  console.log('ok: evento cancelado e inscrição cancelada não recebem presença');

  const observed = [];
  await until(() => {
    observed.push(...broker('drain'));
    return [eventRegistration.id, activityRegistration.id, brunoRegistration.id]
      .every(id => observed.some(message => message.payload.registrationId === id));
  }, 'eventos de presença publicados');
  await pause(1000);
  observed.push(...broker('drain'));
  for (const id of [eventRegistration.id, activityRegistration.id, brunoRegistration.id]) {
    const messages = observed.filter(message => message.payload.registrationId === id);
    assert.equal(new Set(messages.map(message => message.eventId)).size, 1, 'Mais de uma presença lógica para a inscrição');
  }
  console.log('ok: uma única presença lógica por inscrição, com envelope estável para deduplicação');
  console.log('PASS: Checkin Go + CouchDB + Identity + Registration + Catalog + RabbitMQ + Certificates');
} finally {
  if (catalogStopped) await scale('catalog-service', originalCatalog);
  if (checkinScaled) await scale('checkin', originalCheckin);
  if (events.length) await waitGateway('catalog');
  for (const id of events) {
    const result = await http('POST', `/api/v1/events/${id}/cancel`, { reason: 'Limpeza do smoke check-in' }, organizer);
    if (![200, 409].includes(result.status)) {
      console.error(`Falha na limpeza de ${id}:`, result);
      process.exitCode = 1;
    }
  }
  broker('cleanup');
}
