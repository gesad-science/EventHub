import { createPrivateKey, createPublicKey } from 'node:crypto';
import { SignJWT, calculateJwkThumbprint, exportJWK, type JWK } from 'jose';
import type { Config } from './config.js';

export interface TokenSubject {
  id: string;
  email: string;
  name: string;
  roles: string[];
  orgId: string | null;
}

export async function createTokenService(jwt: Config['jwt']) {
  const privateKey = createPrivateKey(jwt.privateKeyPem);
  const publicJwk: JWK = await exportJWK(createPublicKey(privateKey));
  // O kid é o thumbprint da chave pública: muda sozinho quando a chave é trocada.
  const kid = await calculateJwkThumbprint(publicJwk);
  const jwks = { keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }] };

  return {
    jwks,
    ttlSeconds: jwt.ttlSeconds,
    sign(user: TokenSubject): Promise<string> {
      return new SignJWT({
        email: user.email,
        name: user.name,
        roles: user.roles,
        ...(user.orgId ? { org_id: user.orgId } : {}),
      })
        .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
        .setSubject(user.id)
        .setIssuer(jwt.issuer)
        .setAudience(jwt.audience)
        .setIssuedAt()
        .setExpirationTime(`${jwt.ttlSeconds}s`)
        .sign(privateKey);
    },
  };
}

export type TokenService = Awaited<ReturnType<typeof createTokenService>>;
