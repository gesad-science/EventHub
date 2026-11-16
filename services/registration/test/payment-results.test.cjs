const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PaymentResultsService } = require('../dist/payment-results.service');
const { ConfirmationService } = require('../dist/confirmation.service');

function fixture(status = 'pending_payment') {
  const row = {
    id: randomUUID(), event_id: randomUUID(), user_id: randomUUID(), kind: 'event',
    price: 10, status, payment_id: null, payment_accepted_at: null, request_id: randomUUID(),
    expires_at: new Date(Date.now() + 60000),
  };
  const calls = [];
  const repo = {
    findRegistration: async () => row,
    snapshot: async () => ({}),
    paymentResult: async (_, __, id, accepted) => {
      calls.push('payment');
      row.payment_id = id;
      if (accepted) row.payment_accepted_at = new Date();
      return 1;
    },
    lockCancellations: async () => [row],
    outbox: async (_, type) => calls.push(type),
    setStatus: async (_, __, status) => { row.status = status; },
    dependents: async () => [],
  };
  const registrations = {
    advance: async () => calls.push('advance'),
    close: async (_, __, status) => calls.push(status),
  };
  return { row, calls, repo, registrations };
}

test('pagamento divergente não avança nem publica confirmação', async () => {
  const { row, calls, repo, registrations } = fixture();
  const service = new PaymentResultsService(repo, registrations);
  await assert.rejects(service.consume({}, 'payment.confirmed', {
    registrationId: row.id, paymentId: randomUUID(), amountCents: 900, currency: 'BRL',
  }), /Valor do pagamento/);
  assert.deepEqual(calls, []);
});

test('pagamento aprovado avança; negado fecha a inscrição', async () => {
  for (const [type, expected] of [['payment.confirmed', 'advance'], ['payment.declined', 'declined']]) {
    const { row, calls, repo, registrations } = fixture();
    // O repositório retorna um novo valor ao reler, como faz o Prisma.
    repo.findRegistration = async () => ({ ...row });
    await new PaymentResultsService(repo, registrations).consume({}, type, {
      registrationId: row.id, paymentId: randomUUID(), amountCents: 1000, currency: 'BRL',
    });
    assert.deepEqual(calls, ['payment', expected]);
  }
});

test('aceita o payload completo publicado pelo Payment', async () => {
  const { row, calls, repo, registrations } = fixture();
  repo.findRegistration = async () => ({ ...row, price: '10.00' });
  await new PaymentResultsService(repo, registrations).consume({}, 'payment.confirmed', {
    paymentId: randomUUID(), registrationId: row.id, userId: row.user_id, activityId: null, eventId: row.event_id,
    orgId: randomUUID(), amountCents: 1000, currency: 'BRL', status: 'CONFIRMED',
    confirmedAt: new Date().toISOString(), late: false,
  });
  assert.deepEqual(calls, ['payment', 'advance']);
});

test('pagamento tardio solicita reembolso, sem reativar inscrição cancelada', async () => {
  const { row, calls, repo, registrations } = fixture('cancelled');
  repo.findRegistration = async () => ({ ...row });
  await new PaymentResultsService(repo, registrations).consume({}, 'payment.confirmed', {
    registrationId: row.id, paymentId: randomUUID(), amountCents: 1000, currency: 'BRL',
  });
  assert.deepEqual(calls, ['payment', 'registration.refund_requested']);
});

test('resposta com correlação antiga não confirma inscrição', async () => {
  const { row, calls, repo, registrations } = fixture('pending_catalog');
  await new ConfirmationService(repo, registrations).consume({}, 'catalog.registration.accepted', {
    registrationId: row.id, requestId: randomUUID(),
  });
  assert.equal(row.status, 'pending_catalog');
  assert.deepEqual(calls, []);
});

test('somente resposta correlacionada do Catalog confirma', async () => {
  const { row, calls, repo, registrations } = fixture('pending_catalog');
  await new ConfirmationService(repo, registrations).consume({}, 'catalog.registration.accepted', {
    registrationId: row.id, requestId: row.request_id,
  });
  assert.equal(row.status, 'confirmed');
  assert.deepEqual(calls, ['registration.confirmed']);
});

test('resposta correlacionada após o prazo expira em vez de confirmar', async () => {
  const { row, calls, repo, registrations } = fixture('pending_catalog');
  row.expires_at = new Date(Date.now() - 1000);
  await new ConfirmationService(repo, registrations).consume({}, 'catalog.registration.accepted', {
    registrationId: row.id, requestId: row.request_id,
  });
  assert.deepEqual(calls, ['expired']);
});

test('pagamento após expiração tenta recuperar vaga; sem vaga, solicita reembolso', async () => {
  for (const available of [true, false]) {
    const { row, calls, repo, registrations } = fixture('expired');
    repo.findRegistration = async () => ({ ...row });
    registrations.recoverExpired = async () => { calls.push('recover'); return available; };
    await new PaymentResultsService(repo, registrations).consume({}, 'payment.confirmed', {
      registrationId: row.id, paymentId: randomUUID(), amountCents: 1000, currency: 'BRL',
    });
    assert.deepEqual(calls, available ? ['payment', 'recover'] : ['payment', 'recover', 'registration.refund_requested']);
  }
});
