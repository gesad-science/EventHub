const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { PaymentClient, PaymentRejectedError, PaymentUnavailableError } = require('../dist/payment.client');
const { CheckoutService } = require('../dist/checkout.service');

const request = {
  registrationId: randomUUID(), userId: randomUUID(), amountCents: 1000, currency: 'BRL', activityId: null,
  eventId: randomUUID(), orgId: randomUUID(), description: 'Evento', expiresAt: new Date(Date.now() + 60000).toISOString(),
};
const trace = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;

async function payment(handler, env = {}) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      handler(res, received.length);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const settings = { PAYMENT_URL: `http://127.0.0.1:${server.address().port}`, PAYMENT_TIMEOUT_MS: '200',
    PAYMENT_BREAKER_VOLUME: '2', PAYMENT_BREAKER_RESET_MS: '60000', ...env };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  let client;
  try {
    Object.assign(process.env, settings);
    client = new PaymentClient();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return { client, received, close: () => { client.onModuleDestroy(); server.closeAllConnections(); server.close(); } };
}
function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

test('cria a cobrança com o contrato do Payment e repassa o traceparent', async () => {
  const id = randomUUID();
  const { client, received, close } = await payment(res => reply(res, 201, {
    id, status: 'PENDING', checkoutUrl: 'http://localhost:8080/provider/checkout/chk_1', amountCents: 1000,
  }));
  try {
    assert.deepEqual(await client.create(request, trace),
      { id, status: 'PENDING', checkoutUrl: 'http://localhost:8080/provider/checkout/chk_1' });
    assert.equal(received[0].url, '/payments');
    assert.equal(received[0].headers.traceparent, trace);
    assert.deepEqual(received[0].body, request);
  } finally { close(); }
});

test('5xx e timeout viram indisponibilidade e abrem o circuit breaker', async () => {
  const { client, received, close } = await payment((res, count) => {
    if (count === 1) reply(res, 503, { detail: 'provedor de pagamento indisponível' });
    // Segunda chamada nunca responde: o timeout de 200 ms aborta.
  });
  try {
    await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    assert.equal(client.state, 'open');
    const started = Date.now();
    await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    assert.ok(Date.now() - started < 100, 'com o breaker aberto a falha deve ser imediata');
    assert.equal(received.length, 2);
  } finally { close(); }
});

test('recusa 4xx não conta como falha do Payment', async () => {
  const { client, received, close } = await payment(res => reply(res, 409, { detail: 'cobrança finalizada' }));
  try {
    for (let i = 0; i < 3; i++) await assert.rejects(client.create(request, trace), PaymentRejectedError);
    assert.equal(client.state, 'closed');
    assert.equal(received.length, 3);
  } finally { close(); }
});

function checkout({ create, paymentClient, due = [{ id: 'reg-1' }], created = ['reg-1'] } = {}) {
  const calls = [];
  const row = {
    id: 'reg-1', user_id: randomUUID(), event_id: randomUUID(), target_id: randomUUID(), kind: 'event',
    price: '10.00', title: 'Evento pago', org_id: randomUUID(), expires_at: new Date(Date.now() + 60000),
    status: 'pending_payment', checkout_url: null,
  };
  const repo = {
    dueCharges: async () => due.map(item => ({ ...row, ...item })),
    claimCheckouts: async () => due.map(item => ({ ...row, ...item })),
    transact: work => work('tx'),
    attachCheckout: async (_, id, url) => { calls.push(['attach', id, url]); return { ...row, id, checkout_url: url }; },
    outbox: async (_, type, payload) => calls.push(['outbox', type, payload]),
  };
  const registrations = {
    create: async () => ({ registration: row, created }),
    release: async (...args) => calls.push(['release', ...args]),
    get: async () => ({ id: row.id, checkoutUrl: 'http://checkout' }),
  };
  const payments = { create: async (input, traceparent) => { calls.push(['charge', input, traceparent]); return create(); } };
  return { service: new CheckoutService(repo, registrations, paymentClient ?? payments), calls, row };
}
const actor = { id: randomUUID(), roles: ['participant'], orgId: null };

async function waitForState(client, expected) {
  const deadline = Date.now() + 2000;
  while (client.state !== expected && Date.now() < deadline) await delay(10);
  assert.equal(client.state, expected, `circuit breaker deveria chegar a ${expected}`);
}

test('demonstra closed → open → half_open → closed com HTTP real e compensação da reserva', async t => {
  let available = false;
  const charge = { id: randomUUID(), status: 'PENDING', checkoutUrl: 'http://localhost/checkout/demo' };
  const { client, received, close } = await payment(res => {
    reply(res, available ? 201 : 503, available ? charge : { detail: 'Payment indisponível' });
  }, { PAYMENT_BREAKER_VOLUME: '5', PAYMENT_BREAKER_RESET_MS: '300' });
  const { service, calls, row } = checkout({ paymentClient: client });
  const register = () => service.register(actor, row.id, 'breaker-demo', trace);
  const unavailable = () => assert.rejects(register(), error => {
    assert.equal(error.getStatus(), 503);
    assert.match(error.message, /vaga foi liberada/);
    return true;
  });
  try {
    await t.test('cinco falhas HTTP abrem o circuito e liberam as cinco reservas', async () => {
      assert.equal(client.state, 'closed');
      for (let i = 0; i < 5; i++) {
        await unavailable();
        assert.equal(client.state, i < 4 ? 'closed' : 'open');
      }
      assert.equal(received.length, 5);
      assert.equal(calls.filter(call => call[0] === 'release').length, 5);
      assert.ok(!calls.some(call => call[0] === 'attach' || call[0] === 'outbox'));
    });
    await t.test('circuito aberto bloqueia HTTP mesmo com Payment recuperado e compensa a reserva', async () => {
      available = true;
      await unavailable();
      assert.equal(received.length, 5, 'circuito aberto não deve enviar POST /payments');
      assert.deepEqual(calls.at(-1), ['release', actor.id, 'breaker-demo', ['reg-1']]);
    });
    await t.test('após reset, uma sondagem bem-sucedida fecha o circuito e cria checkout', async () => {
      await waitForState(client, 'half_open');
      const result = await register();
      assert.equal(result.checkoutUrl, 'http://checkout');
      assert.equal(client.state, 'closed');
      assert.equal(received.length, 6);
      assert.deepEqual(calls.at(-2), ['attach', row.id, charge.checkoutUrl]);
      assert.equal(calls.at(-1)[1], 'registration.payment.requested');
      assert.equal(calls.filter(call => call[0] === 'release').length, 6);
    });
    await t.test('circuito fechado volta a encaminhar chamadas normalmente', async () => {
      await register();
      assert.equal(client.state, 'closed');
      assert.equal(received.length, 7);
    });
  } finally { close(); }
});

test('sondagem half_open com falha reabre o circuito e bloqueia novas chamadas HTTP', async () => {
  const { client, received, close } = await payment(res => reply(res, 503, { detail: 'ainda indisponível' }),
    { PAYMENT_BREAKER_VOLUME: '2', PAYMENT_BREAKER_RESET_MS: '300' });
  try {
    for (let i = 0; i < 2; i++) await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    assert.equal(client.state, 'open');
    await waitForState(client, 'half_open');
    await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    assert.equal(client.state, 'open');
    assert.equal(received.length, 3);
    await assert.rejects(client.create(request, trace), PaymentUnavailableError);
    assert.equal(received.length, 3);
  } finally { close(); }
});

test('inscrição paga devolve o checkout e publica registration.payment.requested', async () => {
  const paymentId = randomUUID();
  const { service, calls, row } = checkout({ create: async () => ({ id: paymentId, status: 'PENDING', checkoutUrl: 'http://checkout' }) });
  const result = await service.register(actor, row.id, 'key', trace);
  assert.equal(result.checkoutUrl, 'http://checkout');
  const [, charge, traceparent] = calls[0];
  assert.equal(traceparent, trace);
  assert.equal(charge.amountCents, 1000);
  assert.equal(charge.registrationId, 'reg-1');
  assert.deepEqual(calls[1], ['attach', 'reg-1', 'http://checkout']);
  // Contrato consumido por Notification (Order) e Reports (PaymentOrder).
  assert.deepEqual(calls[2], ['outbox', 'registration.payment.requested', {
    registrationId: 'reg-1', participantId: row.user_id, eventId: row.event_id, targetId: row.target_id,
    activityId: null, kind: 'event', paymentId, checkoutUrl: 'http://checkout', amountCents: 1000,
    currency: 'BRL', expiresAt: row.expires_at,
  }]);
});

test('Payment indisponível libera o que a requisição reservou e responde 503', async () => {
  const { service, calls, row } = checkout({ created: ['reg-0', 'reg-1'], create: async () => { throw new PaymentUnavailableError('fora'); } });
  await assert.rejects(service.register(actor, row.id, 'key'), error => error.getStatus() === 503);
  assert.deepEqual(calls.at(-1), ['release', actor.id, 'key', ['reg-0', 'reg-1']]);
});

test('recusa do Payment também compensa, mas responde 502', async () => {
  const { service, calls, row } = checkout({ create: async () => { throw new PaymentRejectedError('409'); } });
  await assert.rejects(service.register(actor, row.id, 'key'), error => error.getStatus() === 502);
  assert.equal(calls.at(-1)[0], 'release');
});

test('repetição sem nada novo reservado não desfaz a inscrição existente', async () => {
  const { service, calls, row } = checkout({ created: [], create: async () => { throw new PaymentUnavailableError('fora'); } });
  await assert.rejects(service.register(actor, row.id, 'key'), error => error.getStatus() === 503);
  assert.ok(!calls.some(call => call[0] === 'release'));
});

test('inscrição gratuita não chama o Payment', async () => {
  const { service, calls, row } = checkout({ due: [], create: async () => assert.fail('não deveria cobrar') });
  await service.register(actor, row.id, 'key');
  assert.deepEqual(calls, []);
});

test('worker cria cobranças de promovidos sem derrubar o loop quando o Payment falha', async () => {
  let attempt = 0;
  const { service, calls } = checkout({
    due: [{ id: 'reg-1' }, { id: 'reg-2' }],
    create: async () => {
      if (++attempt === 1) throw new PaymentUnavailableError('fora');
      return { id: randomUUID(), status: 'PENDING', checkoutUrl: 'http://checkout-2' };
    },
  });
  assert.equal(await service.sweep(), 2);
  const after = calls.filter(call => call[0] !== 'charge');
  assert.deepEqual(after[0], ['attach', 'reg-2', 'http://checkout-2']);
  // Promovido também recebe o link por e-mail: o fato sai igual ao da requisição.
  assert.equal(after[1][1], 'registration.payment.requested');
  assert.equal(after[1][2].checkoutUrl, 'http://checkout-2');
  assert.equal(after.length, 2);
});
