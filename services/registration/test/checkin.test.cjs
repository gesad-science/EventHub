const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { BrokerService } = require('../dist/broker.service');

test('relay informa se publicou para drenar snapshots sem espera artificial', async () => {
  const marks = [], db = {};
  let pending;
  const repo = {
    transact: work => work(db), pendingOutbox: async () => pending,
    markPublished: async (_, id) => marks.push(id),
  };
  const broker = new BrokerService(repo, {}, {}, {}, {});
  const channel = { publish: (_, __, ___, ____, callback) => callback(null) };
  assert.equal(await broker.publish(channel), false);
  pending = { id: 7, type: 'registration.updated', envelope: { eventId: randomUUID() } };
  assert.equal(await broker.publish(channel), true);
  assert.deepEqual(marks, [7]);
  await assert.rejects(broker.publish({
    publish: (_, __, ___, ____, callback) => callback(new Error('Broker indisponível')),
  }), /Broker indisponível/);
  assert.deepEqual(marks, [7]);
});

test('presença atualiza projeção somente com contrato válido e evento ainda não processado', async () => {
  const projections = [];
  let fresh = true;
  const repo = {
    transact: work => work({}), claimProcessed: async () => fresh,
    projectAttendance: async (_, payload) => projections.push(payload),
  };
  const broker = new BrokerService(repo, {}, {}, {}, {});
  const envelope = {
    eventId: randomUUID(), type: 'attendance.checked_in', occurredAt: new Date().toISOString(),
    payload: { registrationId: randomUUID(), participantId: randomUUID(), targetId: randomUUID(), eventId: randomUUID() },
  };
  await broker.consume(Buffer.from(JSON.stringify(envelope)));
  assert.deepEqual(projections, [envelope.payload]);
  fresh = false;
  await broker.consume(Buffer.from(JSON.stringify(envelope)));
  assert.equal(projections.length, 1);
  fresh = true;
  envelope.payload.registrationId = 'invalid';
  await assert.rejects(broker.consume(Buffer.from(JSON.stringify(envelope))));
  assert.equal(projections.length, 1);
  delete envelope.payload.registrationId;
  await broker.consume(Buffer.from(JSON.stringify(envelope)));
  assert.equal(projections.length, 1);
});
