const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { RegistrationRepository } = require('./dist/repository');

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
