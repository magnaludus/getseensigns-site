// Admin endpoints: bearer ADMIN_TOKEN, and Cloudflare Access when that is configured.
// JSON bodies. Access is checked first. A valid Access email is enough on its own. Otherwise the
// bearer token is required, exactly as before. When CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are
// unset, the JWT is ignored and only the token is checked.

import { accessAdmin } from './access.js';
import { json, safeEqual } from './util.js';

const MIN_TOKEN_LENGTH = 16;
const MAX_BODY = 65536;

// Null when the bearer token matches. 503 when ADMIN_TOKEN is missing or shorter than 16 characters.
// 401 otherwise. This is the whole check when Access is not configured.
async function tokenGuard(request, env) {
  const configured = env && env.ADMIN_TOKEN;
  if (typeof configured !== 'string' || configured.length < MIN_TOKEN_LENGTH) return json({ ok: false, error: 'admin is not configured' }, 503);
  const header = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m || !(await safeEqual(m[1].trim(), configured))) return json({ ok: false, error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  return null;
}

// { ok, auth, email } or { ok:false, response }. auth is "access" or "token". email is set only for Access.
export async function adminAuth(request, env, now) {
  const access = await accessAdmin(request, env, now);
  if (access.allow) return { ok: true, auth: 'access', email: access.email };
  const denied = await tokenGuard(request, env);
  if (denied) return { ok: false, response: denied };
  return { ok: true, auth: 'token', email: null };
}

// Returns null when the caller is allowed, otherwise the Response to send.
export async function adminGuard(request, env, now) {
  const auth = await adminAuth(request, env, now);
  return auth.ok ? null : auth.response;
}

export async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return { error: 'body too large' };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body must be a JSON object' };
    return { body };
  } catch (_) {
    return { error: 'body must be valid JSON' };
  }
}

// Who is acting, for the admin log: the Access email, or "admin token".
export function actorOf(context) {
  const admin = context && context.admin;
  return admin && admin.email ? admin.email : 'admin token';
}

export function guarded(handler) {
  return async (context) => {
    try {
      const now = context.now instanceof Date ? context.now : new Date();
      const auth = await adminAuth(context.request, context.env, now);
      if (!auth.ok) return auth.response;
      context.admin = { auth: auth.auth, email: auth.email };
      return await handler(context.request, context.env, now, context);
    } catch (err) {
      console.error('admin handler failed: ' + err.message);
      return json({ ok: false, error: 'server error' }, 500);
    }
  };
}
