// Admin: GET /api/admin/search?q=<text> searches everything at once: orders (number, name, email, items),
// quote and reorder requests (reference, name, email, product or organization, details), approval links and signups.
// 2 to 80 characters. Up to 20 results of each kind. Archived records are included and marked.

import { guarded } from '../../_lib/admin.js';
import { getDb, all } from '../../_lib/db.js';
import { json } from '../../_lib/util.js';

const like = (q) => '%' + q.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';
const L = " LIKE ? ESCAPE '\\'";

export async function searchHandler(request, env) {
  const q = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 80);
  if (q.length < 2) return json({ ok: false, error: 'type at least 2 characters' }, 400);
  const p = like(q);
  const db = await getDb(env);
  const orders = await all(db, 'SELECT id, status, customer_name, customer_email, created_at, (SELECT archived_at FROM order_archive a WHERE a.order_id = o.id) AS archived_at FROM orders o WHERE id' + L + ' OR customer_email' + L + ' OR customer_name' + L + ' OR line_items_json' + L + ' ORDER BY created_at DESC LIMIT 20', [p, p, p, p]);
  const quotes = await all(db, "SELECT ref, customer_name, customer_email, product, created_at, (SELECT archived_at FROM record_meta m WHERE m.kind = 'quote' AND m.ref = quote_requests.ref) AS archived_at FROM quote_requests WHERE ref" + L + ' OR customer_email' + L + ' OR customer_name' + L + ' OR product' + L + ' OR details' + L + ' ORDER BY created_at DESC LIMIT 20', [p, p, p, p, p]);
  const reorders = await all(db, "SELECT ref, customer_name, customer_email, org_name, created_at, (SELECT archived_at FROM record_meta m WHERE m.kind = 'reorder' AND m.ref = reorder_requests.ref) AS archived_at FROM reorder_requests WHERE ref" + L + ' OR customer_email' + L + ' OR customer_name' + L + ' OR org_name' + L + ' OR notes' + L + ' ORDER BY created_at DESC LIMIT 20', [p, p, p, p, p]);
  const approvals = await all(db, 'SELECT ref, customer_name, customer_email, status, created_at FROM proof_approvals WHERE ref' + L + ' OR customer_email' + L + ' OR customer_name' + L + ' OR order_description' + L + ' ORDER BY created_at DESC LIMIT 20', [p, p, p, p]);
  const signups = await all(db, 'SELECT email, created_at, source FROM email_signups WHERE email' + L + ' ORDER BY created_at DESC LIMIT 20', [p]);
  return json({ ok: true, q, orders, quotes, reorders, approvals, signups });
}

export const onRequestGet = guarded(searchHandler);
