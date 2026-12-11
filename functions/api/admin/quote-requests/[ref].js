// Admin: GET /api/admin/quote-requests/<ref> returns one quote request from the site form, every saved field.
// Sends nothing and changes nothing.

import { guarded } from '../../../_lib/admin.js';
import { getDb, one } from '../../../_lib/db.js';
import { json } from '../../../_lib/util.js';

export async function quoteDetailHandler(request, env, now, context) {
  const ref = String((context.params && context.params.ref) || '').trim().toUpperCase();
  if (!/^[A-Z]{2}-[0-9A-Z]{4,16}$/.test(ref)) return json({ ok: false, error: 'quote request not found' }, 404);
  const db = await getDb(env);
  const row = await one(
    db,
    'SELECT ref, created_at, status, customer_name, customer_email, product, quantity, size, needed_by, details, shop_email, customer_email_status, email_error FROM quote_requests WHERE ref = ?',
    [ref]
  );
  if (!row) return json({ ok: false, error: 'quote request not found' }, 404);
  return json({ ok: true, request: row });
}

export const onRequestGet = guarded(quoteDetailHandler);
