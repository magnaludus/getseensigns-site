// Cloudflare Access as a second way into /api/admin/*.
//
// When CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are both set, a request may carry
// Cf-Access-Jwt-Assertion (Cloudflare adds it after Access). The JWT is checked against the team
// certs at https://<team>.cloudflareaccess.com/cdn-cgi/access/certs, the aud claim, and the email
// claim against ADMIN_EMAILS. A match is an admin. Anything else falls through to the bearer token
// in admin.js, which is unchanged when these variables are unset.
//
// CF_ACCESS_TEAM_DOMAIN is the team name (the label in <team>.cloudflareaccess.com) or that full host.
// CF_ACCESS_AUD is the application's AUD tag. ADMIN_EMAILS is a comma-separated allowlist.

const CERT_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;
const MAX_JWT_LENGTH = 8192;

const certCache = new Map();

export function clearAccessCertCache() {
  certCache.clear();
}

export function accessTeamHost(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().toLowerCase().replace(/\.$/, '');
  if (!raw || raw.length > 253 || /[^a-z0-9.-]/.test(raw)) return '';
  const host = raw.endsWith('.cloudflareaccess.com') ? raw : raw + '.cloudflareaccess.com';
  const label = host.slice(0, -'.cloudflareaccess.com'.length);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return '';
  return host;
}

export function accessAudience(env) {
  const aud = env && typeof env.CF_ACCESS_AUD === 'string' ? env.CF_ACCESS_AUD.trim() : '';
  if (!aud || aud.length > 200 || /\s/.test(aud)) return '';
  return aud;
}

export function accessConfigured(env) {
  return !!(accessTeamHost(env && env.CF_ACCESS_TEAM_DOMAIN) && accessAudience(env));
}

export function adminEmails(env) {
  const raw = env && typeof env.ADMIN_EMAILS === 'string' ? env.ADMIN_EMAILS : '';
  const out = new Set();
  for (const part of raw.split(/[,;\s]+/)) {
    const email = part.trim().toLowerCase();
    if (email && email.length <= 200) out.add(email);
    if (out.size >= 50) break;
  }
  return out;
}

function b64urlToBytes(segment) {
  const pad = segment.length % 4 === 0 ? '' : '='.repeat(4 - (segment.length % 4));
  const b64 = segment.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJson(segment) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(segment)));
}

function audienceMatches(claim, expected) {
  if (typeof claim === 'string') return claim === expected;
  return Array.isArray(claim) && claim.some((item) => item === expected);
}

async function loadKeys(host, force) {
  const hit = certCache.get(host);
  if (!force && hit && hit.exp > Date.now()) return hit.keys;
  const res = await fetch('https://' + host + '/cdn-cgi/access/certs', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('access certs unavailable');
  const body = await res.json();
  const keys = Array.isArray(body && body.keys) ? body.keys : [];
  certCache.set(host, { exp: Date.now() + CERT_TTL_MS, keys });
  return keys;
}

async function verifySignature(token, header, host) {
  let keys = await loadKeys(host, false);
  let jwk = keys.find((key) => key && key.kid === header.kid);
  if (!jwk) {
    keys = await loadKeys(host, true);
    jwk = keys.find((key) => key && key.kid === header.kid);
  }
  if (!jwk || jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return false;
  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const parts = token.split('.');
  const data = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const sig = b64urlToBytes(parts[2]);
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sig, data);
}

// Returns the allowed email, or '' when the JWT is missing, unverified, or not on the allowlist.
export async function verifiedAccessEmail(token, env, now) {
  if (!accessConfigured(env)) return '';
  if (typeof token !== 'string' || !token || token.length > MAX_JWT_LENGTH) return '';
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part || /[^A-Za-z0-9_-]/.test(part))) return '';
  let header;
  let claims;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch (_) {
    return '';
  }
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 200) return '';
  const host = accessTeamHost(env.CF_ACCESS_TEAM_DOMAIN);
  const aud = accessAudience(env);
  const clock = now instanceof Date ? now.getTime() : Date.now();
  if (!claims || typeof claims.exp !== 'number' || claims.exp * 1000 <= clock - CLOCK_SKEW_MS) return '';
  if (typeof claims.nbf === 'number' && claims.nbf * 1000 > clock + CLOCK_SKEW_MS) return '';
  if (claims.iss !== 'https://' + host) return '';
  if (!audienceMatches(claims.aud, aud)) return '';
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email || !adminEmails(env).has(email)) return '';
  let signed = false;
  try {
    signed = await verifySignature(token, header, host);
  } catch (_) {
    return '';
  }
  return signed ? email : '';
}

// { configured, allow, email }. allow is true only for a verified email on the allowlist.
// When Access is not configured this does not read the JWT and does not call the certs URL.
export async function accessAdmin(request, env, now) {
  if (!accessConfigured(env)) return { configured: false, allow: false, email: null };
  const token = (request.headers.get('Cf-Access-Jwt-Assertion') || '').trim();
  if (!token) return { configured: true, allow: false, email: null };
  const email = await verifiedAccessEmail(token, env, now);
  if (!email) return { configured: true, allow: false, email: null };
  return { configured: true, allow: true, email };
}
