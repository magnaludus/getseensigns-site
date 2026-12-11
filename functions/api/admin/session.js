// Admin: GET /api/admin/session says who is signed in.
// { ok, auth: "access", email } when a Cloudflare Access JWT matched ADMIN_EMAILS.
// { ok, auth: "token", email: null } when the bearer ADMIN_TOKEN matched.
// 401 or 503 otherwise, same as the other admin routes.

import { adminAuth } from '../../_lib/admin.js';
import { json } from '../../_lib/util.js';

export async function sessionHandler(request, env, now) {
  const auth = await adminAuth(request, env, now);
  if (!auth.ok) return auth.response;
  return json({ ok: true, auth: auth.auth, email: auth.email });
}

export const onRequestGet = async (context) => {
  try {
    return await sessionHandler(context.request, context.env, context.now instanceof Date ? context.now : new Date());
  } catch (err) {
    console.error('admin session failed: ' + err.message);
    return json({ ok: false, error: 'server error' }, 500);
  }
};
