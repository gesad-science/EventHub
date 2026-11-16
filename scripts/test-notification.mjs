import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const base = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const namespace = process.env.NAMESPACE ?? 'eventhub';
const run = randomUUID();
const password = `Teste-${randomUUID()}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const kubectl = (...args) => execFileSync('kubectl', ['-n', namespace, ...args], { encoding: 'utf8' });
const replicas = name => JSON.parse(kubectl('get', 'deployment', name, '-o', 'json')).spec.replicas;
const originalNotification = replicas('notification'), originalMailpit = replicas('mailpit');
assert.ok(originalNotification > 0 && originalMailpit > 0, 'Notification e Mailpit devem estar ativos.');
const events = [];
const cancelledEvents = new Set();
let organizer, notificationStopped = false, mailpitStopped = false;

async function http(method, path, body, token, headers = {}) {
  let response;
  try {
    response = await fetch(base + path, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new Error(`${method} ${path}: falha de transporte`, { cause: error });
  }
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
async function ready() {
  await until(async () => {
    let result;
    try {
      result = await http('GET', '/health/notification');
    } catch (error) {
      if (!(error.cause instanceof DOMException) || error.cause.name !== 'TimeoutError') throw error;
      console.warn('Aguardando atualizacao da rota Notification apos rollout.');
      return false;
    }
    if ([502, 503, 504].includes(result.status)) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.streamConnected;
  }, 'Notification conectado pelo gateway');
}
async function account(label, role = 'participant') {
  const email = `notification-${label}-${run}@example.com`;
  await expect(201, 'POST', role === 'organizer' ? '/auth/register/organizer' : '/auth/register', {
    email, password, name: `Notification ${label}`,
    ...(role === 'organizer' ? { organizationName: `Notification ${run}` } : {}),
  });
  let token;
  await until(async () => {
    const result = await http('POST', '/auth/login', { email, password });
    if (result.status === 429) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    token = result.data.accessToken;
    return true;
  }, 'login');
  return { ...(await expect(200, 'GET', '/auth/me', undefined, token)), token, email };
}
async function event(label, price = 0, startsInMs = -60000) {
  const result = await expect(201, 'POST', '/api/v1/events', {
    title: `Notification ${label} ${run}`, description: 'Smoke de e-mails reais no Mailpit.',
    modality: 'ONLINE', online_url: 'https://example.com', capacity: 10, price,
    starts_at: new Date(Date.now() + startsInMs).toISOString(),
    ends_at: new Date(Date.now() + 7200000).toISOString(),
  }, organizer.token);
  events.push(result.id);
  await expect(200, 'POST', `/api/v1/events/${result.id}/publish`, undefined, organizer.token);
  return result;
}
async function register(user, targetId) {
  let row;
  const key = randomUUID();
  await until(async () => {
    const response = await http('POST', '/api/v1/registrations', { targetId }, user.token,
      { 'idempotency-key': key });
    if ([502, 503, 504].includes(response.status) || (response.status === 409 &&
      ['Evento não disponível para inscrições.', 'Atividade não disponível para inscrições.'].includes(response.data.detail)))
      return false;
    assert.equal(response.status, 202, JSON.stringify(response.data));
    row = response.data;
    return true;
  }, 'snapshot Registration');
  if (row.status !== 'pending_payment') {
    await until(async () => (await expect(200, 'GET', `/api/v1/registrations/${row.id}`, undefined, user.token)).status === 'confirmed',
      'confirmacao da inscricao');
  }
  return row;
}
function mailpit(email, messageId) {
  const path = messageId ? `/api/v1/message/${encodeURIComponent(messageId)}`
    : `/api/v1/search?${new URLSearchParams({ query: `to:${email}` })}`;
  const output = execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/notification', '--', 'python', '-'], {
    encoding: 'utf8', input: `import json, urllib.request
path = ${JSON.stringify(path)}
print(json.dumps(json.load(urllib.request.urlopen('http://mailpit:8025' + path, timeout=10))))
`,
  });
  return JSON.parse(output);
}
async function waitMailpit() {
  await until(async () => {
    const output = execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/notification', '--', 'python', '-'], {
      encoding: 'utf8', input: `import json, urllib.request, urllib.error
try:
    with urllib.request.urlopen('http://mailpit:8025/livez', timeout=5) as response:
        print(json.dumps({'ready': response.status == 200}))
except urllib.error.URLError as error:
    print(json.dumps({'ready': False, 'error': str(error)}))
`,
    });
    const result = JSON.parse(output);
    if (!result.ready) console.warn('Aguardando endpoint Mailpit:', result.error);
    return result.ready;
  }, 'readiness Mailpit acessivel pelo Notification');
}
async function emails(user, subject, total = 1) {
  let matching;
  await until(async () => {
    matching = mailpit(user.email).messages.filter(message => message.Subject.includes(subject));
    assert.ok(matching.length <= total, `Duplicata de e-mail para ${subject}: ${matching.length}`);
    return matching.length === total;
  }, `e-mail ${subject}`);
  return matching;
}
function publish(envelopes) {
  execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/registration', '--', 'node', '-'], {
    encoding: 'utf8', input: `const amqp=require('amqplib');(async()=>{
      const connection=await amqp.connect(process.env.RABBITMQ_URL);
      try{const channel=await connection.createConfirmChannel();for(const envelope of ${JSON.stringify(envelopes)}){
        channel.publish('eventhub.events',envelope.type,Buffer.from(JSON.stringify(envelope)),
          {persistent:true,contentType:'application/json'});await channel.waitForConfirms();}
        await channel.close();}finally{await connection.close();}})().catch(error=>{console.error(error);process.exitCode=1;});`,
  });
}
const APPROVE = '4242 4242 4242 4242', DECLINE = '1111 1111 1111 1111';
// Paga pelo checkout hospedado do provedor simulado, como o navegador do participante.
async function pay(registration, cardNumber) {
  const result = await http('POST', `${new URL(registration.checkoutUrl).pathname}/pay`, { cardNumber });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.status;
}
async function charge(registration, user) {
  let found;
  await until(async () => {
    [found] = await expect(200, 'GET', `/payments?registrationId=${registration.id}`, undefined, user.token);
    return found?.status === 'CONFIRMED';
  }, 'cobranca confirmada no Payment');
  return found;
}
// Mesmo payload que o Payment publica (services/payment/app/repo.py:event_payload).
function paymentEvent(type, payment) {
  return { eventId: randomUUID(), type, version: 1, occurredAt: new Date().toISOString(), traceparent: null,
    payload: { paymentId: payment.id, registrationId: payment.registrationId, userId: payment.userId,
      activityId: payment.activityId, eventId: payment.eventId, orgId: payment.orgId, amountCents: payment.amountCents,
      currency: payment.currency, status: payment.status, confirmedAt: payment.confirmedAt, late: false } };
}
function scale(name, count) {
  kubectl('scale', `deployment/${name}`, `--replicas=${count}`);
  if (count > 0) kubectl('rollout', 'status', `deployment/${name}`, '--timeout=180s');
  else kubectl('wait', '--for=delete', 'pod', '-l', `app=${name}`, '--timeout=90s');
}

try {
  await ready();
  await waitMailpit();
  await expect(200, 'GET', '/notification/openapi.json');
  organizer = await account('organizer', 'organizer');
  const ana = await account('ana'), bruno = await account('bruno');
  const free = await event('Livre');
  await register(ana, free.id);
  const confirmation = (await emails(ana, `Inscrição confirmada: ${free.title}`))[0];
  assert.ok(mailpit(ana.email, confirmation.ID).Text.includes('/app/inscricoes'));
  let roster;
  await until(async () => {
    const result = await http('GET', `/api/v1/checkins/targets/${free.id}/registrations`, undefined, organizer.token);
    if (result.status === 404) return false;
    assert.equal(result.status, 200, JSON.stringify(result.data));
    roster = result.data.find(row => row.participantId === ana.id && row.status === 'confirmed');
    return !!roster;
  }, 'roster Checkin');
  await expect(202, 'POST', `/api/v1/checkins/registrations/${roster.registrationId}`, undefined, organizer.token);
  await emails(ana, `Presença registrada: ${free.title}`);
  let certificate;
  await until(async () => {
    const result = await http('POST', '/api/v1/certificates', { participantId: ana.id, targetId: free.id }, organizer.token);
    if (result.status === 409) {
      console.warn('Aguardando projecao de presenca no Certificates:', result.data.detail);
      return false;
    }
    assert.equal(result.status, 201, JSON.stringify(result.data));
    certificate = result.data;
    return true;
  }, 'certificado elegivel');
  const issued = (await emails(ana, `Certificado emitido: ${free.title}`))[0];
  assert.ok(mailpit(ana.email, issued.ID).Text.includes(`/validate/${certificate.code}`));
  await expect(200, 'POST', '/api/v1/certificates', { participantId: ana.id, targetId: free.id }, organizer.token);
  await expect(204, 'DELETE', `/api/v1/certificates/${certificate.id}`, undefined, organizer.token);
  await emails(ana, `Certificado removido: ${free.title}`);
  await expect(201, 'POST', '/api/v1/certificates', { participantId: ana.id, targetId: free.id }, organizer.token);
  await emails(ana, `Certificado emitido: ${free.title}`, 2);
  console.log('ok: confirmacao, presenca, certificado real, remocao e nova emissao');

  if ((await http('GET', '/health/payment')).status !== 200) {
    console.log('skip: Payment nao responde no gateway (/health/payment); e-mails de pagamento nao verificados');
  } else {
    // Começa no futuro: o participante só pode cancelar (e ser estornado) antes do início.
    const paid = await event('Pago', 25.50, 3600000);
    const order = await register(ana, paid.id);
    assert.ok(order.checkoutUrl, 'Inscricao paga sem checkoutUrl');
    const pending = (await emails(ana, `Pagamento pendente: ${paid.title}`))[0];
    const text = mailpit(ana.email, pending.ID).Text;
    assert.ok(text.includes(`Pagar: ${order.checkoutUrl}`) && text.includes('R$ 25,50'), text);
    assert.equal(await pay(order, APPROVE), 'approved');
    await emails(ana, `Pagamento aprovado: ${paid.title}`);
    await emails(ana, `Inscrição confirmada: ${paid.title}`);
    // Reentrega do pagamento real (mesmo eventId e outro eventId) nao duplica e-mails.
    const approved = paymentEvent('payment.confirmed', await charge(order, ana));
    publish([approved, approved, { ...approved, eventId: randomUUID() }]);
    await expect(200, 'POST', `/api/v1/registrations/${order.id}/cancel`, undefined, ana.token);
    await emails(ana, `Pagamento reembolsado: ${paid.title}`);
    await emails(ana, `Pagamento aprovado: ${paid.title}`);
    const declinedOrder = await register(bruno, paid.id);
    assert.equal(await pay(declinedOrder, DECLINE), 'declined');
    await emails(bruno, `Pagamento recusado: ${paid.title}`);
    await emails(bruno, `Inscrição não confirmada: ${paid.title}`);
    console.log('ok: Payment real (checkout aprovado/recusado e estorno), link no e-mail e deduplicacao');
  }

  const outage = await event('Recuperacao');
  notificationStopped = true;
  scale('notification', 0);
  await register(bruno, outage.id);
  scale('notification', originalNotification);
  notificationStopped = false;
  await ready();
  await emails(bruno, `Inscrição confirmada: ${outage.title}`);
  console.log('ok: Notification parado nao bloqueia inscricoes; e-mail chega apos recuperacao');

  const smtp = await event('SMTP indisponivel');
  mailpitStopped = true;
  scale('mailpit', 0);
  await register(bruno, smtp.id);
  await until(async () => {
    const output = execFileSync('kubectl', ['-n', namespace, 'exec', '-i', 'deploy/notification', '--', 'python', '-'], {
      encoding: 'utf8', input: `from sqlalchemy import create_engine, text
from app.config import settings
with create_engine(settings.database_url).connect() as db:
    print(db.execute(text("SELECT count(*) FROM notifications WHERE participant_id=:person AND target_id=:target AND status='retry' AND attempts>0"), {'person': ${JSON.stringify(bruno.id)}, 'target': ${JSON.stringify(smtp.id)}}).scalar_one())
`,
    });
    return Number(output.trim()) > 0;
  }, 'retry SMTP persistido');
  scale('mailpit', originalMailpit);
  mailpitStopped = false;
  await waitMailpit();
  await emails(bruno, `Inscrição confirmada: ${smtp.title}`);
  await emails(ana, `Inscrição confirmada: ${free.title}`);
  console.log('ok: falha SMTP preserva e-mail, backoff e recuperacao; Mailpit persiste mensagens');

  await expect(200, 'POST', `/api/v1/events/${free.id}/cancel`, { reason: 'Smoke de cancelamento' }, organizer.token);
  cancelledEvents.add(free.id);
  await emails(ana, `Evento cancelado: ${free.title}`);
  await emails(ana, `Inscrição cancelada: ${free.title}`);
  const stable = mailpit(ana.email).messages.map(message => message.ID).sort();
  kubectl('rollout', 'restart', 'deployment/notification');
  kubectl('rollout', 'status', 'deployment/notification', '--timeout=180s');
  await ready();
  await pause(3000);
  assert.deepEqual(mailpit(ana.email).messages.map(message => message.ID).sort(), stable);
  console.log('PASS: notificacoes por e-mail, cancelamento de evento, persistencia e ausencia de duplicatas');
} finally {
  if (notificationStopped) scale('notification', originalNotification);
  if (mailpitStopped) scale('mailpit', originalMailpit);
  if (organizer) for (const id of events) {
    if (cancelledEvents.has(id)) continue;
    const result = await http('POST', `/api/v1/events/${id}/cancel`, { reason: 'Fim do smoke Notification' }, organizer.token);
    assert.equal(result.status, 200, `Limpeza evento ${id}: ${JSON.stringify(result.data)}`);
  }
  console.log('Contas, eventos cancelados e e-mails de teste permanecem para inspecao.');
}
