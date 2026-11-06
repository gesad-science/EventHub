import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { buildApp } from './app.js';

const issuer = 'eventhub-identity';
const audience = 'eventhub';

let privateKey: CryptoKey;
let app: Awaited<ReturnType<typeof buildApp>>;

function token(claims: Record<string, unknown> = {}, opts: { exp?: string; key?: CryptoKey; aud?: string } = {}) {
  return new SignJWT({ email: 'ana@example.com', roles: ['participant'], ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('11111111-1111-4111-8111-111111111111')
    .setIssuer(issuer)
    .setAudience(opts.aud ?? audience)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '5m')
    .sign(opts.key ?? privateKey);
}

const verify = (authorization?: string, query = '') =>
  app.inject({ method: 'GET', url: `/verify${query}`, headers: authorization ? { authorization } : {} });

describe('GET /verify', () => {
  before(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
    app = await buildApp({ keys: createLocalJWKSet({ keys: [jwk] }), issuer, audience });
  });

  it('libera token válido e devolve a identidade nos headers', async () => {
    const res = await verify(`Bearer ${await token({ org_id: 'org-1', roles: ['organizer'] })}`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-user-id'], '11111111-1111-4111-8111-111111111111');
    assert.equal(res.headers['x-user-email'], 'ana@example.com');
    assert.equal(res.headers['x-user-roles'], 'organizer');
    assert.equal(res.headers['x-org-id'], 'org-1');
  });

  it('não envia x-org-id quando o token não tem org_id', async () => {
    const res = await verify(`Bearer ${await token()}`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-org-id'], undefined);
  });

  it('recusa requisição sem token', async () => {
    const res = await verify();
    assert.equal(res.statusCode, 401);
    assert.equal(res.headers['content-type'], 'application/problem+json; charset=utf-8');
    assert.match(String(res.headers['www-authenticate']), /^Bearer/);
  });

  it('recusa token expirado', async () => {
    const res = await verify(`Bearer ${await token({}, { exp: '-1m' })}`);
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().detail, 'token expirado');
  });

  it('recusa token assinado por outra chave', async () => {
    const other = await generateKeyPair('RS256');
    const res = await verify(`Bearer ${await token({}, { key: other.privateKey })}`);
    assert.equal(res.statusCode, 401);
  });

  it('recusa token com audience errada', async () => {
    const res = await verify(`Bearer ${await token({}, { aud: 'outro-sistema' })}`);
    assert.equal(res.statusCode, 401);
  });

  it('devolve 403 quando falta o papel exigido', async () => {
    const res = await verify(`Bearer ${await token()}`, '?roles=organizer,staff');
    assert.equal(res.statusCode, 403);
  });

  it('libera quando o usuário tem um dos papéis exigidos', async () => {
    const res = await verify(`Bearer ${await token({ roles: ['staff'] })}`, '?roles=organizer,staff');
    assert.equal(res.statusCode, 200);
  });
});
