const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { RegistrationService } = require('../dist/registration.service');

// O Payment descarta para a DLQ eventos registration.* sem payload.registrationId.
test('eventos de fechamento levam registrationId para o Payment', async () => {
  for (const status of ['cancelled', 'expired', 'declined']) {
    const published = [];
    const repo = {
      seats: async () => ({ id: randomUUID(), kind: 'event', event_id: randomUUID(), capacity: 2, occupied: 0, reserved: 0, version: 2 }),
      setStatus: async () => {},
      hiddenReservations: async () => 0,
      outbox: async (_, type, payload) => published.push({ type, payload }),
    };
    const row = {
      id: randomUUID(), user_id: randomUUID(), target_id: randomUUID(), event_id: randomUUID(), kind: 'event',
      status: 'pending_payment', price: '10.00', created_at: new Date(), expires_at: new Date(), checked_in: false,
      payment_id: randomUUID(), payment_accepted_at: new Date(), checkout_url: 'http://checkout',
    };
    await new RegistrationService(repo).close({}, row, status);
    const closed = published.find(event => event.type === `registration.${status}`);
    assert.equal(closed.payload.registrationId, row.id);
    assert.equal(closed.payload.status, status);
    const refund = published.find(event => event.type === 'registration.refund_requested');
    assert.equal(refund.payload.registrationId, row.id);
  }
});
