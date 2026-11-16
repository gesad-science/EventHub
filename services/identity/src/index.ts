import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { seedDemoUsers } from './seed.js';
import { createTokenService } from './tokens.js';
import { publishProfiles, replayProfiles } from './profile-publisher.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
await migrate(pool);

const tokens = await createTokenService(config.jwt);
const app = await buildApp({ pool, tokens });

if (config.demoUsersPassword) await seedDemoUsers(pool, config.demoUsersPassword, app.log);
const rabbitmqUrl = process.env.RABBITMQ_URL;
if (!rabbitmqUrl) throw new Error('RABBITMQ_URL é obrigatória para publicar os perfis.');
await replayProfiles(pool);
const stopProfiles = publishProfiles(pool, rabbitmqUrl, app.log);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    await app.close();
    await stopProfiles();
    await pool.end();
    process.exit(0);
  });
}

await app.listen({ host: '0.0.0.0', port: config.port });
