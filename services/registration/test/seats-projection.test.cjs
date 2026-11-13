const assert = require('node:assert/strict');
const { test } = require('node:test');
const { RegistrationService } = require('../dist/registration.service');

for (const price of [0, 25.50]) {
  test(`nova inscrição de ${price} publica vagas na mesma transação`, async () => {
    const db = {}, messages = [];
    const target = { id: 'event', event_id: 'event', kind: 'event', capacity: 5, price };
    const seats = { ...target, occupied: price ? 0 : 1, reserved: price ? 1 : 0, version: 1 };
    let registration;
    const repo = {
      active: async () => null,
      seats: async (_, id, occupied, reserved) => {
        assert.equal(id, target.id);
        assert.equal(occupied, price ? 0 : 1);
        assert.equal(reserved, price ? 1 : 0);
        return seats;
      },
      insert: async (_, user, __, status) => {
        registration = { id: 'registration', user_id: user, event_id: target.id,
          target_id: target.id, kind: 'event', price, status };
        return registration;
      },
      hiddenReservations: async () => price ? 1 : 0,
      outbox: async (transaction, type, payload) => {
        assert.equal(transaction, db);
        messages.push({ type, payload });
        return 'request';
      },
      requestCatalog: async () => {},
      findRegistration: async () => registration,
    };
    await new RegistrationService(repo).ensure(db, 'participant', target);
    const projection = messages.find(message => message.type === 'registration.seats.changed');
    assert.deepEqual(projection.payload, {
      targetId: target.id, eventId: target.id, kind: 'event', capacity: 5,
      occupied: seats.occupied, reserved: 0, pendingPayment: price ? 1 : 0,
      available: price ? 5 : 4, revision: 1,
    });
    assert.equal(messages.some(message => message.type === 'registration.catalog.requested'), price === 0);
    // A cobrança é criada por POST /payments fora da transação (CheckoutService), não por evento.
    assert.ok(!messages.some(message => message.type === 'registration.payment.requested'));
  });
}
