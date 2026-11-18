import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const profile = process.env.MINIKUBE_PROFILE ?? 'eventhub';
const minikubeIp = execFileSync('minikube', ['-p', profile, 'ip'], { encoding: 'utf8' }).trim();
const gateway = (process.env.GATEWAY_URL ?? `http://${minikubeIp}:30080`).replace(/\/$/, '');
const run = randomUUID();
const password = 'smoke-payment-password';
const createdEvents = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(method, path, body, token, idempotencyKey) {
  const response = await fetch(gateway + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const data = response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : { detail: text };
  return { status: response.status, data };
}

async function expect(status, method, path, body, token) {
  const result = await request(method, path, body, token);
  assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.data)}`);
  return result.data;
}

async function eventually(check, message) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(message);
}

async function account(index) {
  const email = `smoke-payment-${run}-${index}@example.com`;
  for (;;) {
    const registered = await request('POST', '/auth/register', {
      email, name: `Payment smoke ${index}`, password,
    });
    if (registered.status === 429) {
      await delay(500);
      continue;
    }
    assert.equal(registered.status, 201, JSON.stringify(registered.data));
    break;
  }
  for (;;) {
    const login = await request('POST', '/auth/login', { email, password });
    if (login.status === 429) {
      await delay(500);
      continue;
    }
    assert.equal(login.status, 200, JSON.stringify(login.data));
    return login.data.accessToken;
  }
}

async function createEvent(organizer, price) {
  const startsAt = new Date(Date.now() + 86400000);
  const event = await expect(201, 'POST', '/api/v1/events', {
    title: `Payment smoke ${run} ${price}`,
    description: 'Payment integration smoke test',
    modality: 'ONLINE',
    online_url: 'https://example.com',
    capacity: 10,
    seats_taken: 0,
    price,
    starts_at: startsAt.toISOString(),
    ends_at: new Date(startsAt.getTime() + 86400000).toISOString(),
  }, organizer);
  createdEvents.push(event.id);
  await expect(200, 'POST', `/api/v1/events/${event.id}/publish`, undefined, organizer);
  await eventually(async () => (await request(
    'PATCH', `/api/v1/registrations/events/${event.id}/seats`, { capacity: 10, occupied: 0 }, organizer,
  )).status === 200, `Snapshot do evento ${event.id} não sincronizou.`);
  return event;
}

async function createRegistration(event, token) {
  const response = await request('POST', '/api/v1/registrations', { targetId: event.id }, token, randomUUID());
  assert.equal(response.status, 202, JSON.stringify(response.data));
  return response.data;
}

async function waitForRegistration(id, token, status) {
  let latest;
  await eventually(async () => {
    const result = await request('GET', `/api/v1/registrations/${id}`, undefined, token);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    latest = result.data;
    return latest.status === status;
  }, `Inscrição ${id} não chegou ao estado ${status}.`);
  return latest;
}

async function waitForCheckout(id, token) {
  let latest;
  await eventually(async () => {
    const result = await request('GET', `/api/v1/registrations/${id}`, undefined, token);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    latest = result.data;
    return latest.status === 'pending_payment' && Boolean(latest.checkoutUrl);
  }, `Inscrição ${id} não recebeu o checkout do Payment.`);
  return latest;
}

async function waitForPayment(registrationId, token, status) {
  let latest;
  await eventually(async () => {
    const result = await request('GET', `/payments?registrationId=${registrationId}`, undefined, token);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    latest = result.data[0];
    return latest?.status === status;
  }, `Cobrança da inscrição ${registrationId} não chegou ao estado ${status}.`);
  return latest;
}

async function pay(registration, cardNumber) {
  assert.ok(registration.checkoutUrl, 'Inscrição paga não recebeu checkoutUrl.');
  const path = `${new URL(registration.checkoutUrl).pathname}/pay`;
  const result = await expect(200, 'POST', path, { cardNumber });
  return result.status;
}

const organizerResult = await request('POST', '/auth/login', {
  email: 'organizer@eventhub.local',
  password: 'eventhub-demo',
});
assert.equal(organizerResult.status, 200, JSON.stringify(organizerResult.data));
const organizer = organizerResult.data.accessToken;

try {
  const freeEvent = await createEvent(organizer, 0);
  const paidEvent = await createEvent(organizer, 12.5);
  const [freeUser, paidUser, declinedUser] = await Promise.all([
    account(1), account(2), account(3),
  ]);

  const freeRegistration = await createRegistration(freeEvent, freeUser);
  assert.ok(!freeRegistration.checkoutUrl, 'Inscrição gratuita não deveria ter checkout.');
  await waitForRegistration(freeRegistration.id, freeUser, 'confirmed');
  const noCharge = await expect(200, 'GET', `/payments?registrationId=${freeRegistration.id}`, undefined, freeUser);
  assert.equal(noCharge.length, 0, 'Inscrição gratuita não deveria criar cobrança.');
  console.log('ok   inscrição gratuita confirma sem checkout ou cobrança');

  const paidRequested = await createRegistration(paidEvent, paidUser);
  const paidRegistration = await waitForCheckout(paidRequested.id, paidUser);
  assert.ok(paidRegistration.checkoutUrl, JSON.stringify(paidRegistration));
  assert.equal((await waitForPayment(paidRegistration.id, paidUser, 'PENDING')).status, 'PENDING');
  assert.equal(await pay(paidRegistration, '4242 4242 4242 4242'), 'approved');
  const checkoutPage = await fetch(gateway + new URL(paidRegistration.checkoutUrl).pathname);
  assert.equal(checkoutPage.status, 200);
  const returnUrl = process.env.CHECKOUT_RETURN_URL ?? 'http://localhost:8443/app/inscricoes';
  const returnLink = (await checkoutPage.text()).match(/<a class="button" href="([^"]+)">/);
  assert.ok(returnLink, 'Checkout aprovado não tem botão de retorno.');
  assert.equal(returnLink[1], returnUrl, 'Botão do checkout deve retornar ao frontend configurado.');
  await waitForPayment(paidRegistration.id, paidUser, 'CONFIRMED');
  await waitForRegistration(paidRegistration.id, paidUser, 'confirmed');
  console.log('ok   payment.confirmed via webhook/broker confirma a inscrição paga');

  const declinedRequested = await createRegistration(paidEvent, declinedUser);
  const declinedRegistration = await waitForCheckout(declinedRequested.id, declinedUser);
  assert.equal(await pay(declinedRegistration, '1111 1111 1111 1111'), 'declined');
  await waitForPayment(declinedRegistration.id, declinedUser, 'DECLINED');
  await waitForRegistration(declinedRegistration.id, declinedUser, 'declined');
  console.log('ok   payment.declined via webhook/broker recusa a inscrição paga');
} finally {
  for (const id of createdEvents) {
    await expect(200, 'POST', `/api/v1/events/${id}/cancel`, { reason: 'Fim do smoke de pagamento' }, organizer);
  }
}
