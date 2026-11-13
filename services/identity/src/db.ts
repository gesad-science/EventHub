import pg from 'pg';

const migrations: { id: string; sql: string }[] = [
  {
    id: '001_init',
    sql: `
      CREATE TABLE organizations (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name       text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE users (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email         text NOT NULL,
        name          text NOT NULL,
        password_hash text NOT NULL,
        roles         text[] NOT NULL DEFAULT '{participant}',
        org_id        uuid REFERENCES organizations (id),
        created_at    timestamptz NOT NULL DEFAULT now()
      );

      CREATE UNIQUE INDEX users_email_key ON users (lower(email));
    `,
  },
  {
    id: '002_profile_outbox',
    sql: `
      CREATE TABLE profile_outbox (
        id bigserial PRIMARY KEY,
        envelope jsonb NOT NULL,
        published_at timestamptz
      );
      CREATE INDEX profile_outbox_pending ON profile_outbox(id) WHERE published_at IS NULL;
      CREATE FUNCTION enqueue_identity_profile() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO profile_outbox(envelope) VALUES (jsonb_build_object(
          'eventId', gen_random_uuid(), 'type', 'identity.user.updated', 'version', 1,
          'occurredAt', clock_timestamp(), 'traceparent', NULL,
          'payload', jsonb_build_object('id', NEW.id, 'name', NEW.name,
            'email', NEW.email, 'updatedAt', clock_timestamp())
        ));
        RETURN NEW;
      END $$;
      CREATE TRIGGER identity_profile_changed AFTER INSERT OR UPDATE OF name, email ON users
        FOR EACH ROW EXECUTE FUNCTION enqueue_identity_profile();
    `,
  },
];

export function createPool(connectionString: string) {
  return new pg.Pool({ connectionString, max: 10 });
}

// Roda as migrações pendentes. O advisory lock serializa réplicas que sobem ao mesmo tempo.
export async function migrate(pool: pg.Pool) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['identity_migrations']);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id         text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ id: string }>('SELECT id FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.id));

    for (const m of migrations) {
      if (applied.has(m.id)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['identity_migrations']);
    client.release();
  }
}
