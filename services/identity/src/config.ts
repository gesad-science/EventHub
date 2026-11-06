import { readFileSync } from 'node:fs';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`variável de ambiente ${name} não definida`);
  return value;
}

// A chave privada vem de um arquivo montado a partir de um Secret do Kubernetes.
// JWT_PRIVATE_KEY (PEM inline) é aceito para rodar fora do cluster.
function privateKeyPem(): string {
  if (process.env.JWT_PRIVATE_KEY) return process.env.JWT_PRIVATE_KEY;
  return readFileSync(required('JWT_PRIVATE_KEY_FILE'), 'utf8');
}

export function loadConfig() {
  return {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    jwt: {
      privateKeyPem: privateKeyPem(),
      issuer: process.env.JWT_ISSUER ?? 'eventhub-identity',
      audience: process.env.JWT_AUDIENCE ?? 'eventhub',
      ttlSeconds: Number(process.env.JWT_TTL_SECONDS ?? 3600),
    },
    // Usuários de demonstração (organizer e staff), já que o cadastro público só cria participantes.
    demoUsersPassword: process.env.DEMO_USERS_PASSWORD,
  };
}

export type Config = ReturnType<typeof loadConfig>;
