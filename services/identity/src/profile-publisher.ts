import amqp from 'amqplib';
import type pg from 'pg';
import type { FastifyBaseLogger } from 'fastify';

export async function replayProfiles(pool: pg.Pool) {
  await pool.query(`
    INSERT INTO profile_outbox(envelope)
    SELECT jsonb_build_object(
      'eventId', gen_random_uuid(), 'type', 'identity.user.updated', 'version', 1,
      'occurredAt', statement_timestamp(), 'traceparent', NULL,
      'payload', jsonb_build_object('id', id, 'name', name, 'email', email,
        'updatedAt', statement_timestamp()))
    FROM users`);
}

export function publishProfiles(pool: pg.Pool, url: string, log: FastifyBaseLogger) {
  let stopping = false;
  const worker = (async () => {
    while (!stopping) {
      let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
      try {
        connection = await amqp.connect(url, { timeout: 5000 });
        connection.on('error', error => log.error(error, 'identity profile broker connection'));
        const channel = await connection.createConfirmChannel();
        channel.on('error', error => log.error(error, 'identity profile broker channel'));
        while (!stopping) {
          const client = await pool.connect();
          let found = false;
          try {
            await client.query('BEGIN');
            const { rows } = await client.query<{ id: string; envelope: object }>(
              'SELECT id, envelope FROM profile_outbox WHERE published_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1');
            const row = rows[0];
            if (row) {
              found = true;
              await new Promise<void>((resolve, reject) => channel.publish(
                'eventhub.events', 'identity.user.updated', Buffer.from(JSON.stringify(row.envelope)),
                { persistent: true, contentType: 'application/json' },
                error => error ? reject(error) : resolve()));
              await client.query('UPDATE profile_outbox SET published_at = now() WHERE id = $1', [row.id]);
            }
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          } finally {
            client.release();
          }
          if (!found) await new Promise(resolve => setTimeout(resolve, 250));
        }
      } catch (error) {
        log.error(error, 'Falha ao publicar perfis; nova tentativa em um segundo');
      } finally {
        if (connection) {
          try { await connection.close(); } catch (error) { log.warn(error, 'Conexão de perfis encerrada'); }
        }
      }
      if (!stopping) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  })();
  return async () => { stopping = true; await worker; };
}
