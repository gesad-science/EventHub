import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const run = randomUUID();
const password = 'senha-teste-registration';
const observerQueue = `q.smoke.registration.${run}`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function broker(action, payload) {
  const code = `
    const amqp = require('amqplib');
    (async () => {
      const connection = await amqp.connect(process.env.RABBITMQ_URL);
      try {
        const channel = await connection.createConfirmChannel();
        const queue = ${JSON.stringify(observerQueue)};
        const action = ${JSON.stringify(action)}, payload = ${JSON.stringify(payload ?? null)};
        let result = [];
        if (action === 'setup') {
          await channel.assertQueue(queue, { durable: false, autoDelete: false });
          for (const key of ['registration.payment.requested', 'registration.catalog.requested', 'registration.refund_requested'])
            await channel.bindQueue(queue, 'eventhub.events', key);
        } else if (action === 'publish') {
          // Resultados sinteticos exercitam apenas o Registration, sem criar receita no Reports.
          await new Promise((resolve, reject) => channel.publish('', 'q.registration',
            Buffer.from(JSON.stringify(payload)), { persistent: true, contentType: 'application/json' },
            error => error ? reject(error) : resolve()));
        } else if (action === 'drain') {
          for (;;) {
            const message = await channel.get(queue, { noAck: true });
            if (!message) break;
            result.push(JSON.parse(message.content.toString()));
          }
        } else if (action === 'cleanup') {
          await channel.deleteQueue(queue);
        } else throw new Error('Unknown test action');
        console.log(JSON.stringify(result));
      } finally { await connection.close(); }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  return JSON.parse(execFileSync('kubectl', ['-n', 'eventhub', 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: code, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024,
  }));
}
const APPROVE = '4242 4242 4242 4242', DECLINE = '1111 1111 1111 1111';
// Mesmo payload que o Payment publica (services/payment/app/repo.py:event_payload).
function paymentEvent(row, accepted, paymentId = randomUUID(), late = true) {
  return {
    eventId: randomUUID(), type: accepted ? 'payment.confirmed' : 'payment.declined', version: 1,
    occurredAt: new Date().toISOString(), traceparent: null,
    payload: {
      paymentId, registrationId: row.id, userId: row.participantId, activityId: row.activityId, eventId: row.eventId,
      orgId: null, amountCents: Math.round(row.price * 100), currency: 'BRL', status: accepted ? 'CONFIRMED' : 'DECLINED',
      ...(accepted ? { confirmedAt: new Date().toISOString(), late } : { reason: 'card_declined' }),
    },
  };
}
// Paga pelo checkout hospedado do Fake Provider, como o navegador do participante.
async function pay(registration, cardNumber) {
  const result = await http('POST', `${new URL(registration.checkoutUrl).pathname}/pay`, { cardNumber });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.status;
}
async function charge(registration, token) {
  const [found] = await ok(200, 'GET', `/payments?registrationId=${registration.id}`, undefined, token);
  assert.ok(found, `Payment não tem cobrança para a inscrição ${registration.id}.`);
  return found;
}
async function until(id, token, check, message) {
  let latest;
  await eventually(async () => check(latest = (await http('GET', `/api/v1/registrations/${id}`, undefined, token)).data), message);
  return latest;
}
function expireRegistration(row) {
  const code = `
    const { PrismaClient } = require('@prisma/client');
    const db = new PrismaClient(), id = ${JSON.stringify(row.id)};
    db.$executeRaw\`UPDATE registrations SET expires_at = now() - interval '1 second'
      WHERE id = \${id}::uuid AND status IN ('pending_payment', 'pending_catalog')\`
      .catch(error => { console.error(error); process.exitCode = 1; })
      .finally(() => db.$disconnect());
  `;
  execFileSync('kubectl', ['-n', 'eventhub', 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: code, stdio: ['pipe', 'inherit', 'inherit'],
  });
}
const observed = [];
async function messagesUntil(check) {
  await eventually(() => {
    observed.push(...broker('drain'));
    return check(observed);
  }, 'Mensagem esperada não chegou à fila observadora.');
  return observed;
}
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
  if (status === 201 && args[1] === '/api/v1/registrations') status = 202;
  assert.equal(result.status, status, JSON.stringify(result.data));
  if (result.data.status === 'pending_catalog') {
    await eventually(async () => {
      const latest = await http('GET', `/api/v1/registrations/${result.data.id}`, undefined, args[3]);
      if (latest.data.status !== 'confirmed') return false;
      result.data = latest.data;
      return true;
    }, 'Catalog não confirmou a inscrição.');
  }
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
let catalogPaused = false;
let paymentPaused = false, paymentReplicas = '1';
async function resumePayment() {
  execFileSync('kubectl', ['-n', 'eventhub', 'scale', 'deployment/payment', `--replicas=${paymentReplicas}`], { stdio: 'inherit' });
  execFileSync('kubectl', ['-n', 'eventhub', 'rollout', 'status', 'deployment/payment', '--timeout=180s'], { stdio: 'inherit' });
  await eventually(async () => (await http('GET', '/health/payment')).status === 200,
    'Gateway não voltou a encaminhar ao Payment.');
  // O Traefik enxerga os endpoints novos antes do Service; espera o Registration alcançar o Payment.
  await eventually(() => JSON.parse(execFileSync('kubectl', ['-n', 'eventhub', 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: "fetch('http://payment/health').then(r => console.log(r.ok), () => console.log(false))", encoding: 'utf8',
  })), 'Registration não voltou a alcançar o Payment.');
  paymentPaused = false;
}
async function resumeCatalog() {
  execFileSync('kubectl', ['-n', 'eventhub', 'scale', 'deployment/catalog-service', '--replicas=1'], { stdio: 'inherit' });
  execFileSync('kubectl', ['-n', 'eventhub', 'rollout', 'status', 'deployment/catalog-service', '--timeout=180s'], { stdio: 'inherit' });
  await eventually(async () => (await http('GET', '/health/catalog')).status === 200,
    'Gateway não voltou a encaminhar ao Catalog.');
  catalogPaused = false;
}
async function event(price = 0, capacity = 50, occupied = 0, waitlistEnabled = false) {
  const result = await ok(201, 'POST', '/api/v1/events', {
    title: `Registration smoke ${run} ${price}`, description: 'Teste de inscrições reais',
    modality: 'ONLINE', online_url: 'https://example.com', capacity, seats_taken: occupied, price,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(),
    waitlist_enabled: waitlistEnabled,
  }, organizer);
  createdEvents.push(result.id);
  await ok(200, 'POST', `/api/v1/events/${result.id}/publish`, undefined, organizer);
  await eventually(async () => {
    const resultConfig = await http('PATCH', `/api/v1/registrations/events/${result.id}/seats`, { capacity, occupied }, organizer);
    if (resultConfig.status !== 200) return false;
    const code = `
      const { PrismaClient } = require('@prisma/client');
      const db = new PrismaClient(), id = ${JSON.stringify(result.id)};
      db.$queryRaw\`SELECT status FROM snapshots WHERE id = \${id}::uuid\`
        .then(rows => console.log(JSON.stringify(rows[0]?.status === 'PUBLISHED')))
        .catch(error => { console.error(error); process.exitCode = 1; })
        .finally(() => db.$disconnect());
    `;
    return JSON.parse(execFileSync('kubectl', ['-n', 'eventhub', 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
      input: code, encoding: 'utf8',
    }));
  }, 'Snapshot não sincronizado.');
  return result;
}
try {
  broker('setup');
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
  assert.equal(results.filter(result => result.status === 202).length, 50);
  assert.equal(results.filter(result => result.status === 409).length, 150);
  const winners = results.flatMap((result, index) => result.status === 202 ? [{ token: participants[index], registration: result.data }] : []);
  assert.ok(winners.every(item => item.registration.status === 'pending_catalog'));
  await eventually(async () => {
    const managed = await ok(200, 'GET', '/api/v1/registrations/managed', undefined, organizer);
    return managed.filter(item => item.eventId === free.id && item.status === 'confirmed').length === 50;
  }, 'As 50 reservas não foram confirmadas pelo Catalog.');
  console.log('ok   exatamente 50 confirmações após resposta do Catalog em 200 requisições');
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
  assert.equal(activityResults.filter(result => result.status === 202).length, 5);
  assert.equal(activityResults.filter(result => result.status === 409).length, 5);
  await ok(409, 'PATCH', `/api/v1/registrations/activities/${activity.id}/capacity`, { capacity: 4 }, organizer);
  await ok(404, 'PATCH', `/api/v1/registrations/events/${activity.id}/seats`, { capacity: 10, occupied: 5 }, organizer);
  const activityWinner = activityResults.findIndex(result => result.status === 202);
  await eventually(async () => {
    const managed = await ok(200, 'GET', '/api/v1/registrations/managed', undefined, organizer);
    return managed.filter(item => item.activityId === activity.id && item.status === 'confirmed').length === 5;
  }, 'Atividades não confirmadas pelo Catalog.');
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

  const fifo = await event(0, 1, 0, true);
  const seated = await ok(201, 'POST', '/api/v1/registrations', { targetId: fifo.id }, participants[0], randomUUID());
  const first = await ok(201, 'POST', '/api/v1/registrations', { targetId: fifo.id }, participants[1], randomUUID());
  const second = await ok(201, 'POST', '/api/v1/registrations', { targetId: fifo.id }, participants[2], randomUUID());
  assert.equal(first.status, 'waitlisted');
  assert.equal(second.status, 'waitlisted');
  await ok(200, 'POST', `/api/v1/registrations/${seated.id}/cancel`, undefined, participants[0]);
  await eventually(async () => (await ok(200, 'GET', `/api/v1/registrations/${first.id}`, undefined, participants[1])).status === 'confirmed',
    'Primeiro da lista não foi promovido.');
  assert.equal((await ok(200, 'GET', `/api/v1/registrations/${second.id}`, undefined, participants[2])).status, 'waitlisted');
  await ok(200, 'POST', `/api/v1/registrations/${first.id}/cancel`, undefined, participants[1]);
  await eventually(async () => (await ok(200, 'GET', `/api/v1/registrations/${second.id}`, undefined, participants[2])).status === 'confirmed',
    'Segundo da lista não foi promovido.');
  console.log('ok   FIFO persistente promove automaticamente somente após liberação da vaga');

  if ((await http('GET', '/health/payment')).status !== 200) {
    if (process.env.REQUIRE_PAYMENT === '1') {
      throw new Error('Payment indisponível no gateway; os cenários pagos são obrigatórios neste smoke.');
    }
    console.log('skip cenários pagos: Payment e Fake Provider não respondem no gateway (/health/payment).');
  } else {
    const paid = await event(10, 3);
    const paidActivity = await ok(201, 'POST', `/api/v1/events/${paid.id}/activities`, {
      title: 'Atividade paga', capacity: 2, price: 5,
      starts_at: starts.toISOString(), ends_at: ends.toISOString(),
    }, organizer);
    await delay(3000);
    const pending = await ok(201, 'POST', '/api/v1/registrations', { targetId: paidActivity.id }, participants[199], randomUUID());
    assert.equal(pending.status, 'pending_payment');
    assert.match(pending.checkoutUrl, /\/provider\/checkout\//);
    const paidMine = await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[199]);
    const paidEntries = paidMine.filter(item => item.eventId === paid.id);
    assert.equal(paidEntries.length, 2);
    assert.ok(paidEntries.every(item => item.status === 'pending_payment' && item.checkoutUrl));
    assert.notEqual(paidEntries[0].checkoutUrl, paidEntries[1].checkoutUrl);
    assert.deepEqual(paidEntries.map(item => item.price).sort((a, b) => a - b), [5, 10]);
    for (const entry of paidEntries) {
      const found = await charge(entry, participants[199]);
      assert.equal(found.status, 'PENDING');
      assert.equal(found.amountCents, Math.round(entry.price * 100));
    }
    // Fato consumido por Notification (e-mail com o link) e Reports (pagamento pendente).
    const facts = await messagesUntil(messages => paidEntries.every(entry => messages.some(message =>
      message.type === 'registration.payment.requested' && message.payload.registrationId === entry.id)));
    for (const entry of paidEntries) {
      const fact = facts.find(message => message.type === 'registration.payment.requested' && message.payload.registrationId === entry.id);
      assert.equal(fact.payload.checkoutUrl, entry.checkoutUrl);
      assert.equal(fact.payload.amountCents, Math.round(entry.price * 100));
      assert.equal(fact.payload.participantId, entry.participantId);
      assert.equal(fact.payload.targetId, entry.activityId ?? entry.eventId);
    }
    await eventually(async () => {
      const event = await ok(200, 'GET', `/api/v1/public/events/${paid.id}`);
      return event.seats_taken === 0 && event.seats_reserved === 0 && event.seats_available === 3;
    }, 'Reserva paga alterou o catálogo antes do pagamento.');
    console.log('ok   atividade implica inscrição no evento; Payment cria uma cobrança com checkout para cada uma');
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
    assert.equal(dependent.checkoutUrl, null);
    const parent = paidEntries.find(item => item.kind === 'event');
    expireRegistration(parent);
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
    await eventually(async () => (await charge(parent, participants[199])).status === 'EXPIRED',
      'Payment não expirou a cobrança da reserva vencida.');
    console.log('ok   job de expiração libera vagas, expira dependentes e o Payment expira a cobrança');

    const paidFifo = await event(7, 1, 0, true);
    const charged = await ok(201, 'POST', '/api/v1/registrations', { targetId: paidFifo.id }, participants[3], randomUUID());
    const queued = await ok(201, 'POST', '/api/v1/registrations', { targetId: paidFifo.id }, participants[4], randomUUID());
    assert.equal(queued.status, 'waitlisted');
    assert.equal(queued.checkoutUrl, null);
    assert.equal(await pay(charged, DECLINE), 'declined');
    await until(charged.id, participants[3], row => row.status === 'declined', 'Pagamento recusado não encerrou a inscrição.');
    const promoted = await until(queued.id, participants[4], row => row.status === 'pending_payment' && row.checkoutUrl,
      'Promoção paga não criou a cobrança no Payment.');
    await messagesUntil(messages => messages.some(message => message.type === 'registration.payment.requested'
      && message.payload.registrationId === queued.id && message.payload.checkoutUrl === promoted.checkoutUrl));
    assert.equal(await pay(promoted, APPROVE), 'approved');
    await until(queued.id, participants[4], row => row.status === 'confirmed', 'Pagamento aprovado não confirmou a inscrição promovida.');
    const paidCharge = await charge(queued, participants[4]);
    assert.equal(paidCharge.status, 'CONFIRMED');
    // Reentrega do mesmo pagamento com outro eventId: deduplicada pelo paymentId.
    broker('publish', paymentEvent(promoted, true, paidCharge.id, false));
    await delay(1500);
    const afterApproval = await messagesUntil(messages => messages.some(message =>
      message.type === 'registration.catalog.requested' && message.payload.registrationId === queued.id));
    assert.equal(afterApproval.filter(message => message.type === 'registration.catalog.requested' && message.payload.registrationId === queued.id).length, 1);
    assert.ok(!afterApproval.some(message => message.type === 'registration.catalog.requested' && message.payload.registrationId === charged.id));
    await eventually(async () => (await ok(200, 'GET', `/api/v1/public/events/${paidFifo.id}`)).seats_taken === 1,
      'Pagamento aprovado não atualizou a projeção.');
    await ok(200, 'POST', `/api/v1/registrations/${queued.id}/cancel`, undefined, participants[4]);
    await eventually(async () => (await charge(queued, participants[4])).status === 'REFUNDED',
      'Payment não estornou a inscrição paga cancelada.');
    console.log('ok   recusa no provedor libera a vaga; promovido recebe checkout, paga e confirma; cancelamento estorna');

    const paymentParent = await event(10, 3);
    const paymentChild = await ok(201, 'POST', `/api/v1/events/${paymentParent.id}/activities`, {
      title: 'Atividade paga dependente', capacity: 3, price: 5,
      starts_at: starts.toISOString(), ends_at: ends.toISOString(),
    }, organizer);
    await eventually(async () => (await http('PATCH', `/api/v1/registrations/activities/${paymentChild.id}/capacity`, { capacity: 3 }, organizer)).status === 200,
      'Snapshot da atividade paga ausente.');
    const child = await ok(201, 'POST', '/api/v1/registrations', { targetId: paymentChild.id }, participants[5], randomUUID());
    const approvedParent = (await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[5]))
      .find(row => row.eventId === paymentParent.id && row.kind === 'event');
    assert.equal(await pay(child, APPROVE), 'approved');
    await eventually(async () => (await charge(child, participants[5])).status === 'CONFIRMED', 'Webhook da atividade não chegou.');
    await delay(1500);
    assert.equal((await ok(200, 'GET', `/api/v1/registrations/${child.id}`, undefined, participants[5])).status, 'pending_payment');
    assert.equal(await pay(approvedParent, APPROVE), 'approved');
    await eventually(async () => {
      const rows = await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[5]);
      return rows.filter(row => row.eventId === paymentParent.id).every(row => row.status === 'confirmed');
    }, 'Pagamento da atividade antes do evento não convergiu.');
    console.log('ok   pagamento separado da atividade aguarda confirmação do evento pai');

    // Corridas entre pagamento e cancelamento/expiração não são reproduzíveis pelo provedor de forma
    // determinística: o script publica o payment.confirmed com late=true no formato do Payment.
    const lateEvent = await event(9, 1);
    const late = await ok(201, 'POST', '/api/v1/registrations', { targetId: lateEvent.id }, participants[6], randomUUID());
    await ok(200, 'POST', `/api/v1/registrations/${late.id}/cancel`, undefined, participants[6]);
    await eventually(async () => (await charge(late, participants[6])).status === 'CANCELLED',
      'Payment não cancelou a cobrança da inscrição cancelada.');
    const latePayment = paymentEvent(late, true);
    broker('publish', latePayment);
    await delay(1500);
    const lateMessages = await messagesUntil(messages => messages.some(message =>
      message.type === 'registration.refund_requested' && message.payload.paymentId === latePayment.payload.paymentId));
    assert.ok(lateMessages.some(message => message.type === 'registration.refund_requested' && message.payload.paymentId === latePayment.payload.paymentId));
    assert.equal((await ok(200, 'GET', `/api/v1/registrations/${late.id}`, undefined, participants[6])).status, 'cancelled');
    console.log('ok   cancelamento cancela a cobrança; pagamento tardio não reativa inscrição e solicita reembolso');
    const expiredPayment = paymentEvent(parent, true);
    broker('publish', expiredPayment);
    await eventually(async () => (await http('GET', `/api/v1/registrations/${parent.id}`, undefined, participants[199])).data.status === 'confirmed',
      'Pagamento tardio com vaga não recuperou inscrição expirada.');
    broker('publish', { ...expiredPayment, eventId: randomUUID() });
    await delay(1500);
    observed.push(...broker('drain'));
    assert.ok(!observed.some(message => message.type === 'registration.refund_requested' && message.payload.paymentId === expiredPayment.payload.paymentId));
    await eventually(async () => (await ok(200, 'GET', `/api/v1/public/events/${paid.id}`)).seats_taken === 1,
      'Recuperação tardia não atualizou Catalog.');

    const fullAfterExpiry = await event(8, 1, 0, true);
    const expiredSeat = await ok(201, 'POST', '/api/v1/registrations', { targetId: fullAfterExpiry.id }, participants[8], randomUUID());
    const prioritySeat = await ok(201, 'POST', '/api/v1/registrations', { targetId: fullAfterExpiry.id }, participants[9], randomUUID());
    assert.equal(prioritySeat.status, 'waitlisted');
    expireRegistration(expiredSeat);
    await until(prioritySeat.id, participants[9], row => row.status === 'pending_payment' && row.checkoutUrl,
      'Expiração não promoveu quem tinha prioridade na fila.');
    const noSeatPayment = paymentEvent(expiredSeat, true);
    broker('publish', noSeatPayment);
    await messagesUntil(messages => messages.some(message =>
      message.type === 'registration.refund_requested' && message.payload.paymentId === noSeatPayment.payload.paymentId));
    assert.equal((await ok(200, 'GET', `/api/v1/registrations/${expiredSeat.id}`, undefined, participants[8])).status, 'expired');
    console.log('ok   pagamento após expiração recupera vaga disponível, mas respeita prioridade FIFO e reembolsa sem vaga');

    const outage = await event(6, 1);
    paymentReplicas = execFileSync('kubectl', ['-n', 'eventhub', 'get', 'deployment/payment', '-o', 'jsonpath={.spec.replicas}'],
      { encoding: 'utf8' }).trim() || '1';
    const paymentPods = execFileSync('kubectl', ['-n', 'eventhub', 'get', 'pods', '-l', 'app=payment', '-o', 'name'], { encoding: 'utf8' }).trim().split(/\s+/);
    paymentPaused = true;
    execFileSync('kubectl', ['-n', 'eventhub', 'scale', 'deployment/payment', '--replicas=0'], { stdio: 'inherit' });
    execFileSync('kubectl', ['-n', 'eventhub', 'wait', '--for=delete', ...paymentPods, '--timeout=120s'], { stdio: 'inherit' });
    const outageKey = randomUUID();
    const refused = await http('POST', '/api/v1/registrations', { targetId: outage.id }, participants[10], outageKey);
    assert.equal(refused.status, 503, JSON.stringify(refused.data));
    const released = (await ok(200, 'GET', '/api/v1/registrations/me', undefined, participants[10])).find(item => item.eventId === outage.id);
    assert.equal(released.status, 'declined');
    await resumePayment();
    // Capacidade 1: só funciona se a compensação liberou a vaga e a Idempotency-Key.
    const retried = await ok(201, 'POST', '/api/v1/registrations', { targetId: outage.id }, participants[10], outageKey);
    assert.equal(retried.status, 'pending_payment');
    assert.ok(retried.checkoutUrl);
    assert.notEqual(retried.id, released.id);
    console.log('ok   Payment fora do ar: 503 e vaga liberada; repetir a mesma Idempotency-Key depois cria a cobrança');
  }

  const unavailableCatalog = await event(0, 2);
  const pods = execFileSync('kubectl', ['-n', 'eventhub', 'get', 'pods', '-l', 'app=catalog-service', '-o', 'name'], { encoding: 'utf8' }).trim().split(/\s+/);
  catalogPaused = true;
  execFileSync('kubectl', ['-n', 'eventhub', 'scale', 'deployment/catalog-service', '--replicas=0'], { stdio: 'inherit' });
  execFileSync('kubectl', ['-n', 'eventhub', 'wait', '--for=delete', ...pods, '--timeout=120s'], { stdio: 'inherit' });
  const pendingCatalog = await http('POST', '/api/v1/registrations', { targetId: unavailableCatalog.id }, participants[7], randomUUID());
  assert.equal(pendingCatalog.status, 202);
  assert.equal(pendingCatalog.data.status, 'pending_catalog');
  await delay(1500);
  assert.equal((await http('GET', `/api/v1/registrations/${pendingCatalog.data.id}`, undefined, participants[7])).data.status, 'pending_catalog');
  await resumeCatalog();
  await eventually(async () => (await http('GET', `/api/v1/registrations/${pendingCatalog.data.id}`, undefined, participants[7])).data.status === 'confirmed',
    'Inscrição não confirmou após recuperação do Catalog.');
  console.log('ok   Catalog indisponível mantém inscrição pendente; recuperação confirma sem perder mensagem');
} finally {
  try {
    if (catalogPaused) await resumeCatalog();
    if (paymentPaused) await resumePayment();
    for (const id of createdEvents)
      await ok(200, 'POST', `/api/v1/events/${id}/cancel`, { reason: 'Fim do teste de integração' }, organizer);
  } finally {
    broker('cleanup');
  }
}
console.log('Contas e eventos cancelados de teste permanecem no banco.');
