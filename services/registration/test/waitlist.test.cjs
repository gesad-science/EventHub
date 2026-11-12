const assert = require('node:assert/strict');
const { test } = require('node:test');
const { WaitlistService } = require('../dist/waitlist.service');

test('primeiro da fila com evento pai em espera bloqueia ultrapassagem no mesmo destino', async () => {
  const promoted = [];
  const event = { id: 'event' }, target = { id: 'activity' };
  const rows = [
    { id: 'first', kind: 'activity', user_id: 'first-user', target_id: target.id },
    { id: 'second', kind: 'activity', user_id: 'second-user', target_id: target.id },
  ];
  const repo = {
    lockWaitingEvent: async () => event,
    snapshot: async (_, id) => id === event.id ? event : target,
    waiting: async () => rows,
    active: async (_, user) => ({ status: user === 'first-user' ? 'waitlisted' : 'confirmed' }),
  };
  const registrations = {
    isOpen: () => true,
    hasSeat: () => true,
    ensure: async (_, user) => { promoted.push(user); },
  };
  await new WaitlistService(repo, registrations).promote({});
  assert.deepEqual(promoted, []);
});
