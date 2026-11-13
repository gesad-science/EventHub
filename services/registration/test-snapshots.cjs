const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { RegistrationRepository } = require('./dist/repository');
const { RegistrationService } = require('./dist/registration.service');
const { WaitlistService } = require('./dist/waitlist.service');
const { ConfirmationService } = require('./dist/confirmation.service');

async function main() {
  const repo = new RegistrationRepository();
  const rollback = new Error('Rollback do teste isolado');
  try {
    try {
      await repo.transact(async db => {
        const id = randomUUID();
        const snapshot = {
          id, eventId: id, kind: 'event', orgId: randomUUID(),
          title: 'Primeiro snapshot', price: 0, capacity: 50, occupied: 0,
          status: 'PUBLISHED', endsAt: new Date('2030-01-01T00:00:00Z'),
          opensAt: null, closesAt: null, updatedAt: '2027-01-01T00:00:00.123456Z',
        };
        assert.equal(await repo.saveCatalogSnapshot(db, snapshot, false), 1);
        await repo.configureSeats(db, id, 60, 10);
        assert.equal(await repo.saveCatalogSnapshot(db, {
          ...snapshot, title: 'Snapshot mais novo', price: 5, registrationRequired: false,
          updatedAt: '2027-01-01T00:00:00.123457Z',
        }, true), 1);
        assert.equal(await repo.saveCatalogSnapshot(db, snapshot, true), 0);
        const current = await repo.snapshot(db, id);
        assert.equal(current.title, 'Snapshot mais novo');
        assert.equal(Number(current.price), 5);
        assert.equal(current.capacity, 60);
        assert.equal(current.occupied, 10);
        assert.equal(current.registration_status, 'NOT_REQUIRED');
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    console.log('ok   snapshots preservam capacidade autoritativa e rejeitam versões antigas com precisão de microssegundos');
    try {
      await repo.transact(async db => {
        const eventId = '00000000' + randomUUID().slice(8);
        const otherId = '00000001' + randomUUID().slice(8);
        const activityId = randomUUID(), firstUser = randomUUID(), secondUser = randomUUID();
        const base = {
          orgId: randomUUID(), title: 'Fila isolada', price: 0, capacity: 1,
          startsAt: new Date('2030-01-01T00:00:00Z'), endsAt: new Date('2030-01-02T00:00:00Z'),
          opensAt: null, closesAt: null, updatedAt: '2027-01-01T00:00:00Z', waitlistEnabled: true,
        };
        await repo.saveCatalogSnapshot(db, { ...base, id: eventId, eventId, kind: 'event', status: 'PUBLISHED', occupied: 1 }, false);
        await repo.saveCatalogSnapshot(db, { ...base, id: otherId, eventId: otherId, kind: 'event', status: 'PUBLISHED', occupied: 0 }, false);
        await repo.saveCatalogSnapshot(db, { ...base, id: activityId, eventId, kind: 'activity', status: 'SCHEDULED', occupied: 0 }, false);
        const parent = await repo.snapshot(db, eventId), activity = await repo.snapshot(db, activityId);
        await repo.insert(db, firstUser, parent, 'waitlisted');
        const first = await repo.insert(db, firstUser, activity, 'waitlisted');
        await repo.insert(db, secondUser, parent, 'confirmed');
        const second = await repo.insert(db, secondUser, activity, 'waitlisted');
        const unrelated = await repo.insert(db, randomUUID(), await repo.snapshot(db, otherId), 'waitlisted');
        assert.equal((await repo.lockWaitingEvent(db)).id, otherId);
        const service = new WaitlistService(repo, new RegistrationService(repo));
        await service.promote(db);
        assert.equal((await repo.findRegistration(db, unrelated.id)).status, 'pending_catalog');
        assert.equal((await repo.findRegistration(db, first.id)).status, 'waitlisted');
        assert.equal((await repo.findRegistration(db, second.id)).status, 'waitlisted');
        await repo.setStatus(db, first.id, 'cancelled');
        assert.equal((await repo.lockWaitingEvent(db)).id, eventId);
        await service.promote(db);
        assert.equal((await repo.findRegistration(db, second.id)).status, 'pending_catalog');
        assert.equal((await repo.snapshot(db, activityId)).occupied, 1);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    console.log('ok   fila de atividade bloqueada não permite ultrapassagem nem impede promoção de outro evento');
    try {
      await repo.transact(async db => {
        const eventId = randomUUID(), activityId = randomUUID(), userId = randomUUID();
        const base = {
          eventId, orgId: randomUUID(), title: 'Recuperação isolada', capacity: 1, occupied: 0,
          startsAt: new Date('2030-01-01T00:00:00Z'), endsAt: new Date('2030-01-02T00:00:00Z'),
          opensAt: null, closesAt: null, updatedAt: '2027-01-01T00:00:00Z',
        };
        await repo.saveCatalogSnapshot(db, { ...base, id: eventId, kind: 'event', status: 'PUBLISHED', price: 0 }, false);
        await repo.saveCatalogSnapshot(db, { ...base, id: activityId, kind: 'activity', status: 'SCHEDULED', price: 5 }, false);
        const expired = await repo.insert(db, userId, await repo.snapshot(db, activityId), 'expired');
        const registrations = new RegistrationService(repo), confirmations = new ConfirmationService(repo, registrations);
        assert.equal(await registrations.recoverExpired(db, expired, randomUUID()), true);
        let activity = await repo.findRegistration(db, expired.id);
        assert.equal(activity.status, 'pending_payment');
        assert.ok(activity.payment_accepted_at);
        assert.equal((await repo.snapshot(db, activityId)).reserved, 1);
        const parent = await repo.active(db, userId, eventId);
        assert.equal(parent.status, 'pending_catalog');
        await confirmations.consume(db, 'catalog.registration.accepted', { registrationId: parent.id, requestId: parent.request_id });
        activity = await repo.findRegistration(db, expired.id);
        assert.equal(activity.status, 'pending_catalog');
        assert.equal((await repo.snapshot(db, activityId)).reserved, 0);
        assert.equal((await repo.snapshot(db, activityId)).occupied, 1);
        await confirmations.consume(db, 'catalog.registration.accepted', { registrationId: activity.id, requestId: activity.request_id });
        assert.equal((await repo.findRegistration(db, activity.id)).status, 'confirmed');
        const competing = await repo.insert(db, randomUUID(), await repo.snapshot(db, activityId), 'expired');
        assert.equal(await registrations.recoverExpired(db, competing, randomUUID()), false);
        assert.equal((await repo.findRegistration(db, competing.id)).status, 'expired');
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    console.log('ok   recuperação tardia de atividade respeita capacidade e aguarda confirmação do evento pai');
    const id = randomUUID();
    const snapshot = {
      id, eventId: id, kind: 'event', orgId: randomUUID(), title: 'Snapshot concorrente',
      price: 0, capacity: 50, occupied: 0, status: 'PUBLISHED',
      endsAt: new Date('2030-01-01T00:00:00Z'), opensAt: null, closesAt: null,
    };
    try {
      await Promise.all([1, 2, 3].map(version => repo.transact(async db => {
        await repo.lockCatalogEvent(db, id);
        const current = await repo.snapshot(db, id);
        await repo.saveCatalogSnapshot(db, {
          ...snapshot, price: version, updatedAt: `2027-01-01T00:00:00.12345${version}Z`,
        }, Boolean(current));
      })));
      assert.equal(Number((await repo.snapshot(repo, id)).price), 3);
      console.log('ok   criação inicial concorrente de snapshots não causa violação de chave única');
    } finally {
      await repo.$executeRaw`DELETE FROM snapshots WHERE id = ${id}::uuid`;
    }
  } finally {
    await repo.$disconnect();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
