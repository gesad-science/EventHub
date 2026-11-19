import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const namespace = process.env.NAMESPACE ?? 'eventhub';
const run = randomUUID();
const password = `Teste-${randomUUID()}`;
const events = [];
let organizer;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function http(method, path, body, token, headers = {}) {
  const response = await fetch(base + path, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
  });
  const content = await response.text();
  return { status: response.status, data: content && response.headers.get('content-type')?.includes('json')
    ? JSON.parse(content) : content };
}
async function expect(status, ...args) {
  const result = await http(...args);
  assert.equal(result.status, status, `${args[0]} ${args[1]}: ${JSON.stringify(result.data)}`);
  return result.data;
}
async function until(check, label) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await pause(500);
  }
  throw new Error(`Timeout: ${label}`);
}
async function account(label, role = 'participant') {
  const email = `reports-${label}-${run}@example.com`;
  await expect(201, 'POST', role === 'organizer' ? '/auth/register/organizer' : '/auth/register', {
    email, password, name: `Reports ${label} ${run}`,
    ...(role === 'organizer' ? { organizationName: `Reports ${label} ${run}` } : {}),
  });
  let token;
  await until(async () => {
    const result = await http('POST', '/auth/login', { email, password });
    if (result.status === 429) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    token = result.data.accessToken;
    return true;
  }, 'login');
  const profile = await expect(200, 'GET', '/auth/me', undefined, token);
  return { ...profile, token };
}
async function event(price = 0, capacity = 5, occupied = 1, startsInMs = -60000) {
  const result = await expect(201, 'POST', '/api/v1/events', {
    title: `Reports ${run} ${price}`, description: 'Indicadores reais do smoke Reports',
    modality: 'ONLINE', online_url: 'https://example.com', capacity, seats_taken: occupied, price,
    starts_at: new Date(Date.now() + startsInMs).toISOString(),
    ends_at: new Date(Date.now() + 7200000).toISOString(),
  }, organizer.token);
  events.push(result.id);
  await expect(200, 'POST', `/api/v1/events/${result.id}/publish`, undefined, organizer.token);
  await until(async () => {
    const config = await http('PATCH', `/api/v1/registrations/events/${result.id}/seats`,
      { capacity, occupied }, organizer.token);
    if ([404, 503].includes(config.status)) return false;
    assert.equal(config.status, 200, JSON.stringify(config.data));
    return true;
  }, 'configuração inicial de vagas no Registration');
  return result;
}
async function register(user, targetId) {
  let result;
  const key = randomUUID();
  await until(async () => {
    const response = await http('POST', '/api/v1/registrations', { targetId }, user.token, { 'idempotency-key': key });
    if (response.status === 503 || (response.status === 409 &&
      ['Evento não disponível para inscrições.', 'Atividade não disponível para inscrições.'].includes(response.data.detail))) return false;
    assert.equal(response.status, 202, JSON.stringify(response.data));
    result = response.data;
    return true;
  }, 'snapshot Registration');
  if (result.status !== 'pending_payment') {
    await until(async () => (await expect(200, 'GET', `/api/v1/registrations/${result.id}`, undefined, user.token)).status === 'confirmed',
      'confirmação da inscrição');
  }
  return result;
}
// Paga pelo checkout hospedado do provedor simulado, como o navegador do participante.
async function pay(registration, cardNumber) {
  const result = await http('POST', `${new URL(registration.checkoutUrl).pathname}/pay`, { cardNumber });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.status;
}
async function charge(registration, user, status) {
  let found;
  await until(async () => {
    [found] = await expect(200, 'GET', `/payments?registrationId=${registration.id}`, undefined, user.token);
    return found?.status === status;
  }, `cobrança ${status} no Payment`);
  return found;
}
// Mesmo payload que o Payment publica (services/payment/app/repo.py:event_payload).
function paymentEvent(type, payment) {
  return { eventId: randomUUID(), type, version: 1, occurredAt: new Date().toISOString(), traceparent: null,
    payload: { paymentId: payment.id, registrationId: payment.registrationId, userId: payment.userId,
      activityId: payment.activityId, eventId: payment.eventId, orgId: payment.orgId, amountCents: payment.amountCents,
      currency: payment.currency, status: payment.status, confirmedAt: payment.confirmedAt, late: false } };
}
function publish(envelopes) {
  execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    input: `const amqp=require('amqplib');(async()=>{const c=await amqp.connect(process.env.RABBITMQ_URL);
      try{const ch=await c.createConfirmChannel();for(const e of ${JSON.stringify(envelopes)}){
        ch.publish('eventhub.events',e.type,Buffer.from(JSON.stringify(e)),{persistent:true,contentType:'application/json'});
        await ch.waitForConfirms();}await ch.close();}finally{await c.close();}})().catch(e=>{console.error(e);process.exitCode=1;});`,
    encoding: 'utf8',
  });
}
const dashboard = () => expect(200, 'GET', '/api/v1/reports/dashboard', undefined, organizer.token);

try {
  await until(async () => {
    const result = await http('GET', '/health/reports');
    if ([502, 503, 504].includes(result.status)) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return true;
  }, 'readiness de Reports pelo gateway');
  await expect(200, 'GET', '/health/payment');
  await expect(200, 'GET', '/health/fake-provider');
  await expect(200, 'GET', '/reports/openapi.json');
  await expect(401, 'GET', '/api/v1/reports/dashboard');
  organizer = await account('org', 'organizer');
  const other = await account('other-org', 'organizer');
  const ana = await account('ana'), bruno = await account('bruno');
  await expect(403, 'GET', '/api/v1/reports/dashboard', undefined, ana.token);
  await expect(401, 'GET', '/api/v1/reports/dashboard', undefined, undefined, { 'x-org-id': organizer.orgId });
  const free = await event();
  const activity = await expect(201, 'POST', `/api/v1/events/${free.id}/activities`, {
    title: `Oficina Reports ${run}`, capacity: 3, price: 0,
    starts_at: new Date(Date.now() - 30000).toISOString(),
    ends_at: new Date(Date.now() + 3600000).toISOString(),
    registration_closes_at: new Date(Date.now() + 1800000).toISOString(),
  }, organizer.token);
  await register(ana, free.id);
  await register(ana, activity.id);
  let roster;
  await until(async () => {
    const result = await http('GET', `/api/v1/checkins/targets/${free.id}/registrations`, undefined, organizer.token);
    if (result.status === 404) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    roster = result.data.find(row => row.participantId === ana.id && row.status === 'confirmed');
    return !!roster;
  }, 'roster para presença real');
  await expect(202, 'POST', `/api/v1/checkins/registrations/${roster.registrationId}`, undefined, organizer.token);
  await until(async () => {
    const data = await dashboard();
    return data.overview.registrations === 1 && data.overview.activityRegistrations === 1 && data.overview.checkins === 1;
  }, 'inscrição e presença refletidas no Reports');
  const initial = await dashboard();
  assert.equal(initial.overview.totalEvents, 1);
  assert.equal(initial.overview.capacity, 5);
  assert.equal(initial.overview.occupiedSeats, 2);
  assert.equal(initial.overview.availableSeats, 3);
  assert.equal(initial.overview.occupancyRate, 40);
  assert.equal(initial.overview.attendanceRate, 100);
  assert.equal(initial.overview.revenue, 0);
  assert.equal(initial.trend.length, 30);
  assert.equal(initial.trend.reduce((sum, point) => sum + point.registrations, 0), 1);
  assert.equal(initial.targets.find(row => row.id === activity.id).confirmedRegistrations, 1);
  assert.equal(initial.overview.activityConfirmedRegistrations, 1);
  assert.equal(initial.overview.activityCheckins, 0);
  let activityRoster;
  await until(async () => {
    const result = await http('GET', `/api/v1/checkins/targets/${activity.id}/registrations`, undefined, organizer.token);
    if (result.status === 503) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    activityRoster = result.data.find(row => row.participantId === ana.id && row.status === 'confirmed');
    return !!activityRoster;
  }, 'roster da atividade');
  await expect(202, 'POST', `/api/v1/checkins/registrations/${activityRoster.registrationId}`, undefined, organizer.token);
  await until(async () => (await dashboard()).overview.activityCheckins === 1, 'presença independente na atividade');
  await until(async () => {
    const result = await http('GET', `/api/v1/certificates/targets/${free.id}/participants`, undefined, organizer.token);
    if ([404, 503].includes(result.status)) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.some(person => person.id === ana.id);
  }, 'projeções de elegibilidade do Certificates');
  const certificate = await expect(201, 'POST', '/api/v1/certificates', {
    participantId: ana.id, targetId: free.id,
  }, organizer.token);
  await until(async () => {
    const data = await dashboard();
    return data.overview.certificates === 1 && data.targets.find(row => row.id === free.id).certificates === 1;
  }, 'certificado emitido refletido no Reports');
  await expect(200, 'POST', '/api/v1/certificates', { participantId: ana.id, targetId: free.id }, organizer.token);
  assert.equal((await dashboard()).overview.certificates, 1);
  await expect(204, 'DELETE', `/api/v1/certificates/${certificate.id}`, undefined, organizer.token);
  await until(async () => (await dashboard()).overview.certificates === 0, 'remoção do certificado no Reports');
  await expect(201, 'POST', '/api/v1/certificates', { participantId: ana.id, targetId: free.id }, organizer.token);
  await until(async () => (await dashboard()).overview.certificates === 1, 'reemissão sem duplicar certificado removido');
  const isolated = await expect(200, 'GET', '/api/v1/reports/dashboard', undefined, other.token, {
    'x-org-id': organizer.orgId, 'x-user-roles': 'organizer',
  });
  assert.equal(isolated.overview.totalEvents, 0);
  assert.equal(isolated.overview.revenue, 0);
  assert.equal(isolated.overview.certificates, 0);
  console.log('ok: Catalog + Registration + Checkin + Certificates reais, totais separados, emissão/remoção, série UTC e isolamento');

  // Começa no futuro: o participante só pode cancelar (e ser estornado) antes do início.
  const paid = await event(25.50, 4, 0, 3600000);
  const order = await register(bruno, paid.id);
  assert.ok(order.checkoutUrl, 'Inscrição paga sem checkoutUrl');
  await until(async () => {
    const data = await dashboard();
    return data.payments.pending === 1 && data.overview.reservedSeats === 1 && data.overview.capacity === 9;
  }, 'reserva paga reduz disponibilidade sem gerar receita');
  assert.equal((await dashboard()).overview.availableSeats, 6);
  assert.equal(await pay(order, '4242 4242 4242 4242'), 'approved');
  await until(async () => {
    const data = await dashboard();
    return data.overview.revenue === 25.50 && data.overview.confirmedRegistrations === 2;
  }, 'pagamento real confirma inscrição e gera receita');
  // Reentrega do pagamento real (mesmo eventId e outro eventId) não duplica receita.
  const payment = paymentEvent('payment.confirmed', await charge(order, bruno, 'CONFIRMED'));
  publish([payment, payment, { ...payment, eventId: randomUUID() }]);
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.equal((await dashboard()).overview.approvedPayments, 1);
  assert.equal((await dashboard()).overview.revenue, 25.50);
  // Cancelar a inscrição paga faz o Payment estornar e publicar payment.refunded.
  await expect(200, 'POST', `/api/v1/registrations/${order.id}/cancel`, undefined, bruno.token);
  await until(async () => (await dashboard()).overview.refunds === 25.50, 'reembolso confirmado');
  const net = await dashboard();
  assert.equal(net.overview.revenue, 0);
  assert.equal(net.overview.grossRevenue, 25.50);
  assert.equal(net.payments.refunded, 1);
  const declined = await register(bruno, paid.id);
  assert.equal(await pay(declined, '1111 1111 1111 1111'), 'declined');
  await until(async () => {
    const data = await dashboard();
    return data.payments.declined === 1 && data.payments.pending === 0;
  }, 'pagamento recusado sem gerar receita');
  assert.equal((await dashboard()).overview.revenue, 0);
  assert.equal((await dashboard()).overview.approvedPayments, 1);
  console.log('ok: Payment real (aprovação, recusa e estorno), duplicatas e receita líquida de reembolsos');

  execFileSync('kubectl', ['-n', namespace, 'rollout', 'restart', 'deployment/reports'], { stdio: 'pipe' });
  execFileSync('kubectl', ['-n', namespace, 'rollout', 'status', 'deployment/reports', '--timeout=180s'], { stdio: 'pipe' });
  await until(async () => {
    const result = await http('GET', '/api/v1/reports/dashboard', undefined, organizer.token);
    if ([502, 503, 504].includes(result.status)) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.overview.refunds === 25.50 &&
      result.data.overview.checkins === 1 && result.data.overview.certificates === 1;
  }, 'persistência após reiniciar Reports');
  console.log('PASS: Reports mantém projeções persistentes e atualiza o dashboard pelo broker');
} finally {
  if (organizer) for (const id of events) {
    const result = await http('POST', `/api/v1/events/${id}/cancel`, { reason: 'Fim do smoke Reports' }, organizer.token);
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
}
