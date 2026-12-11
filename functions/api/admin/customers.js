// Admin: customers, grouped by email address across orders, quote requests, reorder requests and approval links.
//   GET /api/admin/customers                lists everyone (most recent first) with counts and paid total.
//   GET /api/admin/customers?email=<email>  one customer: every order, quote, reorder and approval link.
// A customer is "repeat" with two or more orders, or an order plus an earlier quote or reorder.
// Archived orders and archived quotes or reorders are left out.

import { guarded } from '../../_lib/admin.js';
import { getDb, all } from '../../_lib/db.js';
import { notArchived } from '../../_lib/admin-dashboard.js';
import { metaColumns, metaNotArchived } from '../../_lib/admin-work.js';
import { json } from '../../_lib/util.js';

const PEOPLE = `
  SELECT lower(customer_email) AS email, customer_name AS name, created_at, 'order' AS kind,
         CASE WHEN paid_at IS NOT NULL AND paid_at != '' THEN COALESCE(amount_total_cents, subtotal_cents) ELSE 0 END AS paid_cents
    FROM orders o WHERE customer_email != '' AND ${notArchived('o')}
  UNION ALL SELECT lower(customer_email), customer_name, created_at, 'quote', 0 FROM quote_requests WHERE customer_email != '' AND ${metaNotArchived('quote', 'quote_requests.ref')}
  UNION ALL SELECT lower(customer_email), COALESCE(NULLIF(customer_name, ''), org_name), created_at, 'reorder', 0 FROM reorder_requests WHERE customer_email != '' AND ${metaNotArchived('reorder', 'reorder_requests.ref')}
  UNION ALL SELECT lower(customer_email), customer_name, created_at, 'approval', 0 FROM proof_approvals WHERE customer_email != ''
`;

export async function customersHandler(request, env) {
  const db = await getDb(env);
  const email = (new URL(request.url).searchParams.get('email') || '').trim().toLowerCase();
  if (!email) {
    const rows = await all(
      db,
      `SELECT email, MAX(name) AS name, MIN(created_at) AS first_seen, MAX(created_at) AS last_seen,
              SUM(kind = 'order') AS orders, SUM(kind = 'quote') AS quotes, SUM(kind = 'reorder') AS reorders, SUM(kind = 'approval') AS approvals,
              SUM(paid_cents) AS paid_cents
         FROM (${PEOPLE}) GROUP BY email ORDER BY last_seen DESC LIMIT 500`,
      []
    );
    return json({
      ok: true,
      customers: rows.map((r) => Object.assign(r, { repeat: r.orders >= 2 || (r.orders >= 1 && r.quotes + r.reorders >= 1) })),
    });
  }
  if (email.length > 200) return json({ ok: false, error: 'email is too long' }, 400);
  const orders = await all(db, 'SELECT id, status, created_at, paid_at, customer_name, line_items_json, COALESCE(amount_total_cents, subtotal_cents) AS total_cents, (SELECT archived_at FROM order_archive a WHERE a.order_id = o.id) AS archived_at FROM orders o WHERE lower(customer_email) = ? ORDER BY created_at DESC', [email]);
  const quotes = await all(db, 'SELECT ref, created_at, customer_name, product, quantity, ' + metaColumns('quote', 'quote_requests.ref') + ' FROM quote_requests WHERE lower(customer_email) = ? ORDER BY created_at DESC', [email]);
  const reorders = await all(db, 'SELECT ref, created_at, customer_name, org_name, ' + metaColumns('reorder', 'reorder_requests.ref') + ' FROM reorder_requests WHERE lower(customer_email) = ? ORDER BY created_at DESC', [email]);
  const approvals = await all(db, 'SELECT ref, created_at, status, customer_name FROM proof_approvals WHERE lower(customer_email) = ? ORDER BY created_at DESC', [email]);
  const signup = await all(db, 'SELECT email, created_at, source FROM email_signups WHERE email = ?', [email]);
  if (!orders.length && !quotes.length && !reorders.length && !approvals.length && !signup.length) return json({ ok: false, error: 'no customer with that email' }, 404);
  const name = (orders[0] && orders[0].customer_name) || (quotes[0] && quotes[0].customer_name) || (reorders[0] && (reorders[0].customer_name || reorders[0].org_name)) || (approvals[0] && approvals[0].customer_name) || '';
  const paid = orders.filter((o) => o.paid_at && !o.archived_at).reduce((sum, o) => sum + (Number(o.total_cents) || 0), 0);
  const liveOrders = orders.filter((o) => !o.archived_at).length;
  return json({
    ok: true,
    customer: { email, name, paid_cents: paid, repeat: liveOrders >= 2 || (liveOrders >= 1 && quotes.length + reorders.length >= 1), signed_up: signup.length ? signup[0].created_at : null },
    orders: orders.map((o) => Object.assign({}, o, { line_items_json: undefined })),
    quotes,
    reorders,
    approvals,
  });
}

export const onRequestGet = guarded(customersHandler);
