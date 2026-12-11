// Archiving test orders, deleting them for good (with guards), and the quote request detail page.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as overviewRoute from '../../../functions/api/admin/overview.js';
import * as ordersRoute from '../../../functions/api/admin/orders.js';
import * as detailRoute from '../../../functions/api/admin/orders/[id].js';
import * as archiveRoute from '../../../functions/api/admin/orders/[id]/archive.js';
import * as quoteRoute from '../../../functions/api/admin/quote-requests/[ref].js';
import { getDb } from '../../../functions/_lib/db.js';
import { adminReq, makeEnv } from './orders-helpers.mjs';

const NOW = new Date('2026-12-11T18:00:00.000Z');
const ITEMS = JSON.stringify([{ sku: 'tent', name: '10x10 canopy tent', quantity: 1, unit_amount_cents: 59900 }]);
const root = new URL('../../../', import.meta.url);

let env;
let deleted;
beforeEach(() => {
  deleted = [];
  env = makeEnv({
    ORDER_PROOFS: {
      async get() { return null; },
      async put() {},
      async delete(keys) { deleted.push(...[].concat(keys)); },
    },
  });
});

async function order(row) {
  const db = await getDb(env);
  await db.prepare(
    'INSERT INTO orders (id, token, customer_email, customer_name, status, line_items_json, subtotal_cents, amount_total_cents, paid_at, payment_intent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(row.id, 't-' + row.id, row.email || 'test@example.com', row.name || 'Test', row.status, ITEMS, 59900, row.total || null, row.paid || null, row.pi || null, '2026-12-01T12:00:00.000Z', '2026-12-01T12:00:00.000Z').run();
  return db;
}

const call = (route, method, path, id, body) => route['onRequest' + method[0] + method.slice(1).toLowerCase()]({ request: adminReq(method, path, body), env, now: NOW, params: { id } });

test('archiving hides an order from the list, the counts and revenue, and restoring brings it back', async () => {
  await order({ id: 'GS-TEST0001', status: 'paid', total: 59900, paid: '2026-12-08T12:00:00.000Z', pi: 'pi_test' });
  await order({ id: 'GS-RE4L0001', status: 'awaiting_proof', name: 'Real Customer' });

  let res = await call(archiveRoute, 'POST', '/api/admin/orders/GS-TEST0001/archive', 'GS-TEST0001', { archived: true });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).archived, true);

  let list = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders'), env, now: NOW })).json();
  assert.deepEqual(list.orders.map((o) => o.id), ['GS-RE4L0001']);
  const archived = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?archived=1'), env, now: NOW })).json();
  assert.deepEqual(archived.orders.map((o) => o.id), ['GS-TEST0001']);
  assert.ok(archived.orders[0].archived_at);

  const over = await (await overviewRoute.onRequestGet({ request: adminReq('GET', '/api/admin/overview'), env, now: NOW })).json();
  assert.equal(over.counts.paid, 0);
  assert.equal(over.revenue.all_time_cents, 0);
  assert.equal(over.archived_orders, 1);
  assert.deepEqual(over.needs_action.paid_no_tracking, []);

  res = await call(archiveRoute, 'POST', '/api/admin/orders/GS-TEST0001/archive', 'GS-TEST0001', { archived: false });
  assert.equal((await res.json()).archived, false);
  list = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders'), env, now: NOW })).json();
  assert.equal(list.orders.length, 2);
});

test('delete needs the order archived, unpaid and unapproved, and the order number typed back', async () => {
  const db = await order({ id: 'GS-TEST0002', status: 'proof_sent', email: 'magnaludus@example.com' });
  await db.prepare('INSERT INTO proofs (order_id, version, files_json, proof_hash, created_at) VALUES (?, 1, ?, ?, ?)')
    .bind('GS-TEST0002', JSON.stringify([{ url: 'https://getseensignsco.com/proof-files/0123456789abcdef0123456789abcdef/GS-TEST0002.png' }]), 'h', '2026-12-01T12:00:00.000Z').run();
  await db.prepare("INSERT INTO order_messages (order_id, author, body, created_at) VALUES (?, 'customer', 'hi', ?)").bind('GS-TEST0002', '2026-12-02T12:00:00.000Z').run();
  await db.prepare("INSERT INTO emails (order_id, kind, to_email, status, created_at) VALUES (?, 'proof_ready', 'x@example.com', 'sent', ?)").bind('GS-TEST0002', '2026-12-01T12:00:00.000Z').run();

  let res = await call(detailRoute, 'DELETE', '/api/admin/orders/GS-TEST0002', 'GS-TEST0002', { confirm: 'GS-TEST0002' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /Archive the order first/);

  await call(archiveRoute, 'POST', '/api/admin/orders/GS-TEST0002/archive', 'GS-TEST0002', { archived: true });
  const detail = await (await call(detailRoute, 'GET', '/api/admin/orders/GS-TEST0002', 'GS-TEST0002')).json();
  assert.ok(detail.archived);
  assert.equal(detail.can_delete, true);

  res = await call(detailRoute, 'DELETE', '/api/admin/orders/GS-TEST0002', 'GS-TEST0002', { confirm: 'GS-WRONG001' });
  assert.equal(res.status, 400);

  res = await call(detailRoute, 'DELETE', '/api/admin/orders/GS-TEST0002', 'GS-TEST0002', { confirm: 'gs-test0002' });
  assert.equal(res.status, 200);
  for (const table of ['orders WHERE id', 'proofs WHERE order_id', 'order_messages WHERE order_id', 'emails WHERE order_id', 'order_archive WHERE order_id']) {
    const row = await db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' = ?').bind('GS-TEST0002').first();
    assert.equal(row.n, 0, table);
  }
  assert.deepEqual(deleted, ['order-proofs/0123456789abcdef0123456789abcdef/GS-TEST0002.png']);
});

test('a paid or approved order can be archived but never deleted', async () => {
  const db = await order({ id: 'GS-PAYD0003', status: 'paid', total: 59900, paid: '2026-12-08T12:00:00.000Z', pi: 'pi_live' });
  await call(archiveRoute, 'POST', '/api/admin/orders/GS-PAYD0003/archive', 'GS-PAYD0003', { archived: true });
  const detail = await (await call(detailRoute, 'GET', '/api/admin/orders/GS-PAYD0003', 'GS-PAYD0003')).json();
  assert.equal(detail.can_delete, false);
  const res = await call(detailRoute, 'DELETE', '/api/admin/orders/GS-PAYD0003', 'GS-PAYD0003', { confirm: 'GS-PAYD0003' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /paid/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orders WHERE id = ?').bind('GS-PAYD0003').first()).n, 1);
});

test('archive needs a true or false flag and a real order', async () => {
  await order({ id: 'GS-TEST0004', status: 'proof_sent' });
  assert.equal((await call(archiveRoute, 'POST', '/x', 'GS-TEST0004', { archived: 'yes' })).status, 400);
  assert.equal((await call(archiveRoute, 'POST', '/x', 'GS-NOPE0004', { archived: true })).status, 404);
});

test('a quote request opens on its own page with every field, and an unknown one is 404', async () => {
  const db = await getDb(env);
  await db.prepare('INSERT INTO quote_requests (ref, created_at, customer_name, customer_email, product, quantity, size, needed_by, details, shop_email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('QR-ABCD2345', '2026-12-05T12:00:00.000Z', 'Pat Vendor', 'pat@example.com', 'Canopy tent', '2', '10x10', '2027-03-01', 'Logo on all sides', 'sent').run();
  let res = await quoteRoute.onRequestGet({ request: adminReq('GET', '/api/admin/quote-requests/QR-ABCD2345'), env, now: NOW, params: { ref: 'QR-ABCD2345' } });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.request.details, 'Logo on all sides');
  assert.equal(body.request.needed_by, '2027-03-01');
  res = await quoteRoute.onRequestGet({ request: adminReq('GET', '/api/admin/quote-requests/QR-ZZZZ9999'), env, now: NOW, params: { ref: 'QR-ZZZZ9999' } });
  assert.equal(res.status, 404);
  res = await quoteRoute.onRequestGet({ request: adminReq('GET', '/x', undefined, null), env, now: NOW, params: { ref: 'QR-ABCD2345' } });
  assert.equal(res.status, 401);
});

test('the admin page links quote rows to their own page and offers archive, restore and a typed-confirm delete', () => {
  const js = readFileSync(new URL('admin/admin.js', root), 'utf8');
  assert.match(js, /'#' \+ spec\.path \+ '\/' \+ encodeURIComponent\(row\.ref\)/);
  assert.match(js, /quote: \{ path: '\/quotes'/);
  assert.match(js, /'\/api\/admin\/records\/' \+ kind \+ '\/'/);
  assert.match(js, /Archive \(hide test order\)/);
  assert.match(js, /Restore to orders/);
  assert.match(js, /window\.prompt\('Delete '/);
  assert.match(js, /Archived orders only/);
});
