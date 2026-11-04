import { createRemoteJWKSet } from 'jose';
import { buildApp } from './app.js';

const jwksUrl = process.env.JWKS_URL;
if (!jwksUrl) throw new Error('variável de ambiente JWKS_URL não definida');

// O jose guarda as chaves em cache e só busca de novo quando aparece um kid desconhecido
// (respeitando o cooldown), então o identity não é chamado a cada requisição.
const keys = createRemoteJWKSet(new URL(jwksUrl), { timeoutDuration: 2000, cooldownDuration: 30_000 });

const app = await buildApp({
  keys,
  issuer: process.env.JWT_ISSUER ?? 'eventhub-identity',
  audience: process.env.JWT_AUDIENCE ?? 'eventhub',
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
}

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
