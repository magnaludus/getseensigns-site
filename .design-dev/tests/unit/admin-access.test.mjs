// Cloudflare Access JWTs on /api/admin/*, and the bearer token when Access is not configured.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import * as adminOrders from '../../../functions/api/admin/orders.js';
import * as sessionRoute from '../../../functions/api/admin/session.js';
import { clearAccessCertCache, accessTeamHost } from '../../../functions/_lib/access.js';
import { ADMIN, BASE, makeEnv } from './orders-helpers.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' });
const AUD = 'aud-test-0123456789';
const HOST = 'testteam.cloudflareaccess.com';
const CERTS = 'https://' + HOST + '/cdn-cgi/access/certs';

let fetchCalls;
let realFetch;

function b64url(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buf.toString('base64url');
}

function signJwt(claims, kid = 'k1') {
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = b64url(JSON.stringify(claims));
  const data = header + '.' + payload;
  const sig = createSign('RSA-SHA256').update(data).sign(privateKey);
  return data + '.' + b64url(sig);
}

function claims(extra) {
  const now = Math.floor(Date.now() / 1000);
  return Object.assign({
    iss: 'https://' + HOST,
    aud: AUD,
    email: 'sales@getseensignsco.com',
    exp: now + 3600,
    nbf: now - 30,
    iat: now,
  }, extra);
}

function accessEnv(extra) {
  return makeEnv(Object.assign({
    CF_ACCESS_TEAM_DOMAIN: 'testteam',
    CF_ACCESS_AUD: AUD,
    ADMIN_EMAILS: 'sales@getseensignsco.com, Owner@Example.com',
  }, extra));
}

function jwtRequest(token, bearer) {
  const headers = {};
  if (token) headers['Cf-Access-Jwt-Assertion'] = token;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  return new Request(BASE + '/api/admin/orders', { headers });
}

beforeEach(() => {
  clearAccessCertCache();
  fetchCalls = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    if (String(url) === CERTS) {
      return Response.json({ keys: [{ kid: 'k1', kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] });
    }
    return new Response('not found', { status: 404 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('the team domain is only the Access host', () => {
  assert.equal(accessTeamHost('testteam'), HOST);
  assert.equal(accessTeamHost('TestTeam.cloudflareaccess.com'), HOST);
  assert.equal(accessTeamHost('https://testteam.cloudflareaccess.com'), '');
  assert.equal(accessTeamHost('evil.example'), '');
});

test('a valid Access JWT for an allowed email is admin, without a bearer token', async () => {
  const env = accessEnv();
  const res = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims())), env });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(fetchCalls, [CERTS]);
  const who = await sessionRoute.onRequestGet({ request: jwtRequest(signJwt(claims({ email: 'Sales@GetSeenSignsCo.com' }))), env });
  assert.equal(who.status, 200);
  assert.deepEqual(await who.json(), { ok: true, auth: 'access', email: 'sales@getseensignsco.com' });
});

test('a JWT with the wrong audience is rejected', async () => {
  const res = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims({ aud: 'other-aud-0123456789' }))), env: accessEnv() });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'unauthorized');
});

test('a JWT for an email that is not on the list is rejected', async () => {
  const res = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims({ email: 'stranger@example.com' }))), env: accessEnv() });
  assert.equal(res.status, 401);
});

test('a JWT with a bad signature, the wrong issuer, or an expired exp is rejected', async () => {
  const env = accessEnv();
  const now = Math.floor(Date.now() / 1000);
  const badSig = signJwt(claims()).slice(0, -4) + 'aaaa';
  const cases = [
    badSig,
    signJwt(claims({ iss: 'https://other.cloudflareaccess.com' })),
    signJwt(claims({ exp: now - 120 })),
  ];
  for (const token of cases) {
    const res = await adminOrders.onRequestGet({ request: jwtRequest(token), env });
    assert.equal(res.status, 401);
  }
});

test('when the Access variables are unset, a JWT is ignored and the bearer token decides', async () => {
  const env = makeEnv();
  const onlyJwt = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims())), env });
  assert.equal(onlyJwt.status, 401);
  const token = await adminOrders.onRequestGet({ request: jwtRequest(null, ADMIN), env });
  assert.equal(token.status, 200);
  assert.deepEqual(await sessionRoute.onRequestGet({ request: jwtRequest(null, ADMIN), env }).then((r) => r.json()), { ok: true, auth: 'token', email: null });
  assert.deepEqual(fetchCalls, [], 'certs are not fetched when Access is not configured');
});

test('a valid bearer token still works when Access is configured, including beside a JWT that is not an admin', async () => {
  const env = accessEnv();
  const tokenOnly = await adminOrders.onRequestGet({ request: jwtRequest(null, ADMIN), env });
  assert.equal(tokenOnly.status, 200);
  assert.deepEqual(fetchCalls, []);
  const both = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims({ email: 'bot@example.com' })), ADMIN), env });
  assert.equal(both.status, 200);
});

test('a valid Access JWT is enough even when ADMIN_TOKEN is not configured', async () => {
  const env = accessEnv({ ADMIN_TOKEN: '' });
  const ok = await adminOrders.onRequestGet({ request: jwtRequest(signJwt(claims())), env });
  assert.equal(ok.status, 200);
  const missing = await adminOrders.onRequestGet({ request: jwtRequest(null), env });
  assert.equal(missing.status, 503);
});
