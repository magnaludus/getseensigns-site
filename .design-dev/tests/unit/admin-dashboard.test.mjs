// Overview counts, paid revenue, the orders list filters, and the signup CSV.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as overviewRoute from '../../../functions/api/admin/overview.js';
import * as ordersRoute from '../../../functions/api/admin/orders.js';
import * as signupsRoute from '../../../functions/api/admin/email-signups.js';
import { getDb } from '../../../functions/_lib/db.js';
import { periodStarts } from '../../../functions/_lib/admin-dashboard.js';
import { adminReq, makeEnv } from './orders-helpers.mjs';

const NOW = new Date('2026-10-27T18:30:00.000Z');
const ITEMS = JSON.stringify([{ sku: 'banner-13oz-3x6', name: '3x6 vinyl banner', quantity: 2, unit_amount_cents: 7900 }]);

let env;

beforeEach(() => {
  env = makeEnv();
});

function order(row) {
  return getDb(env).then((db) => db.prepare(
    'INSERT INTO orders (id, token, customer_email, customer_name, status, line_items_json, subtotal_cents, amount_total_cents, paid_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(row.id, row.token, row.email, row.name, row.status, row.items || ITEMS, row.subtotal, row.total, row.paid || null, row.created, row.updated || row.created).run());
}

test('week and month boundaries are Eastern time, Monday and the 1st', () => {
  assert.deepEqual(periodStarts(NOW), {
    weekStart: '2026-10-26T04:00:00.000Z',
    monthStart: '2026-10-01T04:00:00.000Z',
    timeZone: 'America/New_York',
  });
  assert.deepEqual(periodStarts(new Date('2026-01-15T18:00:00.000Z')), {
    weekStart: '2026-01-12T05:00:00.000Z',
    monthStart: '2026-01-01T05:00:00.000Z',
    timeZone: 'America/New_York',
  });
});

test('overview counts status, paid revenue, and what needs action', async () => {
  const periods = periodStarts(NOW);
  await order({ id: 'GS-NEW00001', token: 't-new-0001', email: 'new@example.com', name: 'New Customer', status: 'awaiting_proof', subtotal: 5000, total: null, created: '2026-10-20T12:00:00.000Z' });
  await order({ id: 'GS-SENT0001', token: 't-sent-001', email: 'jordan@example.com', name: 'Jordan Hale', status: 'proof_sent', subtotal: 15800, total: null, created: '2026-10-21T12:00:00.000Z' });
  await order({ id: 'GS-REV00001', token: 't-rev-0001', email: 'rev@example.com', name: 'Rev Customer', status: 'revision_requested', subtotal: 4000, total: null, created: '2026-10-22T12:00:00.000Z' });
  await order({ id: 'GS-APPR0001', token: 't-appr-001', email: 'appr@example.com', name: 'Approved Customer', status: 'approved', subtotal: 9000, total: null, created: '2026-10-23T12:00:00.000Z' });
  await order({ id: 'GS-PAYD0001', token: 't-pay-0001', email: 'pay@example.com', name: 'Paid Customer', status: 'paid', subtotal: 10000, total: 10000, paid: periods.weekStart, created: '2026-10-26T12:00:00.000Z' });
  await order({ id: 'GS-PAYD0002', token: 't-pay-0002', email: 'month@example.com', name: 'Month Customer', status: 'paid', subtotal: 5000, total: 5000, paid: periods.monthStart, created: '2026-10-02T12:00:00.000Z' });
  await order({ id: 'GS-TRACK001', token: 't-track-01', email: 'ship@example.com', name: 'Shipped Customer', status: 'shipped', subtotal: 3000, total: 3000, paid: '2026-10-10T12:00:00.000Z', created: '2026-10-04T12:00:00.000Z' });
  await order({ id: 'GS-DROP0001', token: 't-drop-001', email: 'done@example.com', name: 'Delivered Customer', status: 'shipped', subtotal: 2500, total: 2500, paid: '2026-09-15T12:00:00.000Z', created: '2026-09-10T12:00:00.000Z' });
  await order({ id: 'GS-AFTER001', token: 't-after-01', email: 'later@example.com', name: 'Future Customer', status: 'paid', subtotal: 99999, total: 99999, paid: '2026-12-01T12:00:00.000Z', created: '2026-10-27T12:00:00.000Z' });
  const db = await getDb(env);
  await db.prepare("INSERT INTO order_messages (order_id, author, body, created_at) VALUES (?, 'customer', ?, ?)").bind('GS-SENT0001', 'Can the phone number be bigger?', '2026-10-25T15:00:00.000Z').run();
  await db.prepare('INSERT INTO shipments (order_id, carrier, tracking_number, created_at) VALUES (?, ?, ?, ?)').bind('GS-PAYD0002', 'UPS', '1Z999', '2026-10-03T12:00:00.000Z').run();
  await db.prepare('INSERT INTO shipments (order_id, carrier, tracking_number, created_at) VALUES (?, ?, ?, ?)').bind('GS-TRACK001', 'USPS', '9400', '2026-10-11T12:00:00.000Z').run();
  await db.prepare("INSERT INTO emails (order_id, kind, to_email, status, created_at) VALUES (?, 'delivered', ?, 'logged', ?)").bind('GS-DROP0001', 'done@example.com', '2026-09-20T12:00:00.000Z').run();
  await db.prepare('INSERT INTO email_signups (email, created_at, updated_at, source) VALUES (?, ?, ?, ?)').bind('fan@example.com', '2026-10-27T12:00:00.000Z', '2026-10-27T12:00:00.000Z', 'footer').run();
  await db.prepare('INSERT INTO quote_requests (ref, created_at, customer_name, customer_email, product, shop_email) VALUES (?, ?, ?, ?, ?, ?)').bind('QR-OPEN0001', '2026-10-27T12:00:00.000Z', 'Quote Person', 'quote@example.com', 'Feather flag', 'failed').run();

  const res = await overviewRoute.onRequestGet({ request: adminReq('GET', '/api/admin/overview'), env, now: NOW });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body.counts, {
    awaiting_proof: 1,
    proof_sent: 1,
    revision_requested: 1,
    approved: 1,
    paid: 3,
    shipped: 1,
    delivered: 1,
  });
  assert.equal(body.revenue.week_cents, 10000);
  assert.equal(body.revenue.month_cents, 18000);
  assert.equal(body.revenue.all_time_cents, 20500);
  assert.deepEqual(body.needs_action.new_without_proof.map((row) => row.id), ['GS-NEW00001']);
  assert.equal(body.needs_action.messages_awaiting_reply[0].id, 'GS-SENT0001');
  assert.match(body.needs_action.messages_awaiting_reply[0].snippet, /phone number/);
  assert.deepEqual(body.needs_action.approved_not_paid.map((row) => row.id), ['GS-APPR0001']);
  assert.deepEqual(body.needs_action.paid_no_tracking.map((row) => row.id).sort(), ['GS-AFTER001', 'GS-PAYD0001']);
  assert.equal(body.recent_signups[0].email, 'fan@example.com');
  assert.deepEqual(body.quote_requests, { total: 1, needs_attention: 1, by_status: { new: 1, quoted: 0, won: 0, lost: 0 } });
  assert.equal(body.needs_action.new_without_proof[0].product, '2 × 3x6 vinyl banner');
  const denied = await overviewRoute.onRequestGet({ request: adminReq('GET', '/api/admin/overview', undefined, null), env, now: NOW });
  assert.equal(denied.status, 401);
});

test('the orders list searches, filters, and sorts without exposing the customer token', async () => {
  await order({ id: 'GS-PAYD0001', token: 'secret-token-pay', email: 'pay@example.com', name: 'Paid Customer', status: 'paid', subtotal: 10000, total: 11000, paid: '2026-10-26T12:00:00.000Z', created: '2026-10-26T12:00:00.000Z' });
  await order({ id: 'GS-DROP0001', token: 'secret-token-drop', email: 'done@example.com', name: 'Delivered Customer', status: 'shipped', subtotal: 2500, total: 2500, paid: '2026-09-15T12:00:00.000Z', created: '2026-09-10T12:00:00.000Z' });
  await order({ id: 'GS-TRACK001', token: 'secret-token-track', email: 'ship@example.com', name: 'Shipped Customer', status: 'shipped', subtotal: 3000, total: 3000, created: '2026-10-04T12:00:00.000Z' });
  const db = await getDb(env);
  await db.prepare("INSERT INTO emails (order_id, kind, to_email, status, created_at) VALUES (?, 'delivered', ?, 'logged', ?)").bind('GS-DROP0001', 'done@example.com', '2026-09-20T12:00:00.000Z').run();

  const all = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?sort=created&dir=asc'), env })).json();
  assert.deepEqual(all.orders.map((row) => row.id), ['GS-DROP0001', 'GS-TRACK001', 'GS-PAYD0001']);
  assert.equal(all.orders[2].product, '2 × 3x6 vinyl banner');
  assert.equal(all.orders[2].total_cents, 11000);
  assert.equal('token' in all.orders[0], false);
  assert.equal('line_items_json' in all.orders[0], false);

  const found = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?q=' + encodeURIComponent('Paid')), env })).json();
  assert.deepEqual(found.orders.map((row) => row.id), ['GS-PAYD0001']);
  const literal = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?q=' + encodeURIComponent('%')), env })).json();
  assert.equal(literal.orders.length, 0);
  const delivered = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?status=delivered'), env })).json();
  assert.deepEqual(delivered.orders.map((row) => row.id), ['GS-DROP0001']);
  const shipped = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?status=shipped'), env })).json();
  assert.deepEqual(shipped.orders.map((row) => row.id), ['GS-TRACK001']);
  const dated = await (await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?from=2026-10-01&to=2026-10-04'), env })).json();
  assert.deepEqual(dated.orders.map((row) => row.id), ['GS-TRACK001']);
  const bad = await ordersRoute.onRequestGet({ request: adminReq('GET', '/api/admin/orders?status=nope'), env });
  assert.equal(bad.status, 400);
});

test('email signups download as CSV and the JSON list is unchanged', async () => {
  const db = await getDb(env);
  await db.prepare('INSERT INTO email_signups (email, created_at, updated_at, status, source, brevo_status, welcome_status, promo_code, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind('fan@example.com', '2026-10-27T12:00:00.000Z', '2026-10-27T12:00:00.000Z', 'subscribed', 'footer, home', 'not_configured', 'sent', '', '').run();
  await db.prepare('INSERT INTO email_signups (email, created_at, updated_at, status, source, brevo_status, welcome_status, promo_code, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind('coded@example.com', '2026-10-26T12:00:00.000Z', '2026-10-26T12:00:00.000Z', 'subscribed', '=cmd', 'synced', 'sent', 'SAVE10', '').run();

  const json = await (await signupsRoute.onRequestGet({ request: adminReq('GET', '/api/admin/email-signups'), env })).json();
  assert.equal(json.signups.length, 2);
  assert.equal(json.signups[0].email, 'fan@example.com');

  const csv = await signupsRoute.onRequestGet({ request: adminReq('GET', '/api/admin/email-signups?format=csv'), env });
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(csv.headers.get('content-disposition'), /email-signups\.csv/);
  const bytes = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xEF, 0xBB, 0xBF]);
  const text = new TextDecoder().decode(bytes.subarray(3));
  assert.match(text, /email,created_at/);
  assert.match(text, /"footer, home"/);
  assert.match(text, /'=cmd/);

  const waiting = await signupsRoute.onRequestGet({ request: adminReq('GET', '/api/admin/email-signups?no_code=1&format=csv'), env });
  const waitingText = await waiting.text();
  assert.match(waitingText, /fan@example.com/);
  assert.doesNotMatch(waitingText, /coded@example.com/);
});

test('the overview uses the device time zone sent as ?tz=, and falls back to Eastern for a missing or bad value', async () => {
  const get = async (q) => (await overviewRoute.onRequestGet({ request: adminReq('GET', '/api/admin/overview' + q), env, now: NOW })).json();
  assert.equal((await get('')).timezone, 'America/New_York');
  assert.equal((await get('?tz=America%2FChicago')).timezone, 'America/Chicago');
  assert.equal((await get('?tz=America%2FChicago')).revenue.week_start, '2026-10-26T05:00:00.000Z');
  assert.equal((await get('?tz=Not%2FA_Zone')).timezone, 'America/New_York');
  assert.equal((await get('?tz=%3Cscript%3E')).timezone, 'America/New_York');
});
