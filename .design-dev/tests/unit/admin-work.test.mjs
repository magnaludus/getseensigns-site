// Quote and reorder follow-up, archive for signups, private notes, the admin log, supplier details, money,
// customers and search.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as recordRoute from '../../../functions/api/admin/records/[kind]/[ref].js';
import * as notesRoute from '../../../functions/api/admin/notes.js';
import * as logRoute from '../../../functions/api/admin/log.js';
import * as quotesRoute from '../../../functions/api/admin/quote-requests.js';
import * as signupsRoute from '../../../functions/api/admin/email-signups.js';
import * as overviewRoute from '../../../functions/api/admin/overview.js';
import * as supplierRoute from '../../../functions/api/admin/orders/[id]/supplier.js';
import * as detailRoute from '../../../functions/api/admin/orders/[id].js';
import * as moneyRoute from '../../../functions/api/admin/money.js';
import * as customersRoute from '../../../functions/api/admin/customers.js';
import * as searchRoute from '../../../functions/api/admin/search.js';
import { getDb } from '../../../functions/_lib/db.js';
import { adminReq, makeEnv } from './orders-helpers.mjs';

const NOW = new Date('2026-12-11T18:00:00.000Z');
const root = new URL('../../../', import.meta.url);
let env;
let db;
beforeEach(async () => {
  env = makeEnv();
  db = await getDb(env);
});

const get = (route, path, params) => route.onRequestGet({ request: adminReq('GET', path), env, now: NOW, params: params || {} }).then((r) => r.json().then((body) => ({ status: r.status, body })));
const post = (route, path, body, params) => route.onRequestPost({ request: adminReq('POST', path, body), env, now: NOW, params: params || {} }).then((r) => r.json().then((b) => ({ status: r.status, body: b })));

async function quote(ref, created, email) {
  await db.prepare('INSERT INTO quote_requests (ref, created_at, customer_name, customer_email, product, shop_email) VALUES (?, ?, ?, ?, ?, ?)').bind(ref, created, 'Pat Vendor', email || 'pat@example.com', 'Canopy tent', 'sent').run();
}
async function order(id, fields) {
  const f = Object.assign({ email: 'pat@example.com', status: 'paid', total: 59900, tax: 0, paid: '2026-12-05T15:00:00.000Z' }, fields);
  await db.prepare('INSERT INTO orders (id, token, customer_email, customer_name, status, line_items_json, subtotal_cents, amount_total_cents, amount_tax_cents, paid_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, 't' + id, f.email, 'Pat Vendor', f.status, '[{"name":"Tent","quantity":1,"unit_amount_cents":59900}]', 59900, f.paid ? f.total : null, f.tax, f.paid, '2026-12-04T15:00:00.000Z', '2026-12-04T15:00:00.000Z').run();
}

test('a quote moves new to quoted to won with a price, shows on the overview until answered, and every change is logged', async () => {
  await quote('QR-ABCD2345', '2026-12-09T12:00:00.000Z');
  await quote('QR-NEWW2345', '2026-12-11T12:00:00.000Z');
  let over = (await get(overviewRoute, '/api/admin/overview')).body;
  assert.deepEqual(over.quotes_waiting.map((q) => q.ref), ['QR-ABCD2345'], 'only quotes older than a day count as waiting');
  assert.equal(over.quote_requests.by_status.new, 2);

  let res = await post(recordRoute, '/x', { status: 'quoted', quoted_dollars: '$1,249.00' }, { kind: 'quote', ref: 'QR-ABCD2345' });
  assert.equal(res.status, 200);
  assert.equal(res.body.meta.status, 'quoted');
  assert.equal(res.body.meta.quoted_cents, 124900);
  over = (await get(overviewRoute, '/api/admin/overview')).body;
  assert.deepEqual(over.quotes_waiting, []);

  assert.equal((await post(recordRoute, '/x', { status: 'maybe' }, { kind: 'quote', ref: 'QR-ABCD2345' })).status, 400);
  const list = (await get(quotesRoute, '/api/admin/quote-requests?status=quoted')).body;
  assert.deepEqual(list.requests.map((r) => [r.ref, r.follow_status, r.quoted_cents]), [['QR-ABCD2345', 'quoted', 124900]]);

  const detail = (await get(recordRoute, '/x', { kind: 'quote', ref: 'qr-abcd2345' })).body;
  assert.equal(detail.record.product, 'Canopy tent');
  assert.equal(detail.meta.status, 'quoted');

  const log = (await get(logRoute, '/api/admin/log')).body;
  assert.equal(log.entries[0].action, 'update');
  assert.equal(log.entries[0].ref, 'QR-ABCD2345');
  assert.match(log.entries[0].detail, /status new to quoted, quoted \$1249\.00/);
  assert.equal(log.entries[0].actor, 'admin token');
});

test('archived quotes and signups drop out of the lists and counts, and come back on restore', async () => {
  await quote('QR-SPAM2345', '2026-12-01T12:00:00.000Z');
  await db.prepare('INSERT INTO email_signups (email, created_at, updated_at, source) VALUES (?, ?, ?, ?)').bind('bot@spam.example', NOW.toISOString(), NOW.toISOString(), 'footer').run();
  await post(recordRoute, '/x', { archived: true }, { kind: 'quote', ref: 'QR-SPAM2345' });
  await post(recordRoute, '/x', { archived: true }, { kind: 'signup', ref: 'bot@spam.example' });
  assert.equal((await get(quotesRoute, '/api/admin/quote-requests')).body.requests.length, 0);
  assert.equal((await get(quotesRoute, '/api/admin/quote-requests?archived=1')).body.requests.length, 1);
  assert.equal((await get(signupsRoute, '/api/admin/email-signups')).body.signups.length, 0);
  assert.equal((await get(signupsRoute, '/api/admin/email-signups?archived=1')).body.signups.length, 1);
  assert.equal((await get(overviewRoute, '/api/admin/overview')).body.quote_requests.total, 0);
  await post(recordRoute, '/x', { archived: false }, { kind: 'signup', ref: 'bot@spam.example' });
  assert.equal((await get(signupsRoute, '/api/admin/email-signups')).body.signups.length, 1);
  assert.equal((await post(recordRoute, '/x', { status: 'won' }, { kind: 'signup', ref: 'bot@spam.example' })).status, 400);
});

test('private notes save on orders and quotes, newest first, and need a real record', async () => {
  await quote('QR-NOTE2345', '2026-12-01T12:00:00.000Z');
  await order('GS-N0TE2345');
  let res = await post(notesRoute, '/api/admin/notes', { kind: 'quote', ref: 'QR-NOTE2345', body: 'Called, wants navy.' });
  assert.equal(res.status, 200);
  res = await post(notesRoute, '/api/admin/notes', { kind: 'quote', ref: 'QR-NOTE2345', body: 'Sent price.' });
  assert.deepEqual(res.body.notes.map((n) => n.body), ['Sent price.', 'Called, wants navy.']);
  assert.equal((await post(notesRoute, '/api/admin/notes', { kind: 'order', ref: 'GS-N0TE2345', body: '  ' })).status, 400);
  assert.equal((await post(notesRoute, '/api/admin/notes', { kind: 'order', ref: 'GS-ZZZZ2345', body: 'x' })).status, 404);
  await post(notesRoute, '/api/admin/notes', { kind: 'order', ref: 'GS-N0TE2345', body: 'Rush.' });
  const detail = (await get(detailRoute, '/x', { id: 'GS-N0TE2345' })).body;
  assert.deepEqual(detail.notes.map((n) => n.body), ['Rush.']);
});

test('supplier details feed the money page and the overview late and unsourced lists', async () => {
  await order('GS-M0NY2345', { total: 64900, tax: 5000 });
  await order('GS-NC0ST345', { total: 10000 });
  let over = (await get(overviewRoute, '/api/admin/overview')).body;
  assert.deepEqual(over.needs_action.paid_no_supplier.map((r) => r.id).sort(), ['GS-M0NY2345', 'GS-NC0ST345']);

  assert.equal((await post(supplierRoute, '/x', { supplier: 'CFM', cost_dollars: 'lots' }, { id: 'GS-M0NY2345' })).status, 400);
  const saved = await post(supplierRoute, '/x', { supplier: 'CFM', supplier_order: '261110-MD1', cost_dollars: '400.57', ship_by: '2026-12-08' }, { id: 'GS-M0NY2345' });
  assert.equal(saved.body.supplier.cost_cents, 40057);
  over = (await get(overviewRoute, '/api/admin/overview')).body;
  assert.deepEqual(over.needs_action.paid_no_supplier.map((r) => r.id), ['GS-NC0ST345']);
  assert.deepEqual(over.needs_action.supplier_late.map((r) => r.id), ['GS-M0NY2345']);
  assert.match(over.needs_action.supplier_late[0].snippet, /CFM was due to ship 2026-12-08/);

  const money = (await get(moneyRoute, '/api/admin/money')).body;
  const dec = money.months.find((m) => m.month === '2026-12');
  assert.equal(money.months.length, 12);
  assert.equal(dec.orders, 2);
  assert.equal(dec.sales_cents, 74900);
  assert.equal(dec.tax_cents, 5000);
  assert.equal(dec.supplier_cost_cents, 40057);
  assert.equal(dec.orders_missing_cost, 1);
  const fees = Math.round(64900 * 0.029) + 30 + Math.round(10000 * 0.029) + 30;
  assert.equal(dec.stripe_fee_cents, fees);
  assert.equal(dec.profit_cents, 74900 - 5000 - 40057 - fees);
  const csv = await moneyRoute.onRequestGet({ request: adminReq('GET', '/api/admin/money?format=csv'), env, now: NOW, params: {} });
  assert.match(await csv.text(), /2026-12,2,749\.00,50\.00,699\.00,400\.57/);
});

test('customers group everything by email and tag repeat customers; search finds across kinds', async () => {
  await order('GS-C1ST2345', { email: 'Pat@Example.com' });
  await quote('QR-C1ST2345', '2026-11-01T12:00:00.000Z', 'pat@example.com');
  await quote('QR-0THR2345', '2026-11-02T12:00:00.000Z', 'solo@example.com');
  const list = (await get(customersRoute, '/api/admin/customers')).body.customers;
  const pat = list.find((c) => c.email === 'pat@example.com');
  assert.equal(pat.orders, 1);
  assert.equal(pat.quotes, 1);
  assert.equal(pat.repeat, true);
  assert.equal(list.find((c) => c.email === 'solo@example.com').repeat, false);
  const one = (await get(customersRoute, '/api/admin/customers?email=PAT@example.com')).body;
  assert.equal(one.customer.paid_cents, 59900);
  assert.deepEqual(one.orders.map((o) => o.id), ['GS-C1ST2345']);
  assert.equal((await get(customersRoute, '/api/admin/customers?email=nobody@example.com')).status, 404);

  const found = (await get(searchRoute, '/api/admin/search?q=pat@')).body;
  assert.deepEqual(found.orders.map((o) => o.id), ['GS-C1ST2345']);
  assert.deepEqual(found.quotes.map((q) => q.ref), ['QR-C1ST2345']);
  assert.equal((await get(searchRoute, '/api/admin/search?q=p')).status, 400);
});

test('the dashboard has the new pages in the menu, a search box, and no mailto links', () => {
  const html = readFileSync(new URL('admin/index.html', root), 'utf8');
  for (const route of ['/quotes', '/reorders', '/approvals', '/followups', '/customers', '/money', '/signups', '/log']) assert.match(html, new RegExp('data-route="' + route + '"'));
  assert.match(html, /id="top-search"/);
  const js = readFileSync(new URL('admin/admin.js', root), 'utf8');
  assert.match(js, /supplierCard\(id, data\)/);
  assert.match(js, /notesCard\('order', id/);
  assert.doesNotMatch(js + html, /mailto:/);
});
