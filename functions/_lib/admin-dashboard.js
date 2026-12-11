// Read models for the shop dashboard: overview counts, the orders list, and paid revenue.
// Archived orders (a row in order_archive) are left out of every count, list and revenue total. The orders
// list shows them only when asked with ?archived=1.
// Week and month boundaries are America/New_York (Scott's part of Alabama runs on Eastern time), Monday 00:00 for the week
// and the 1st 00:00 for the month, through `now`.

import { all, one } from './db.js';
import { metaColumns, metaNotArchived } from './admin-work.js';

export const DASHBOARD_ZONE = 'America/New_York';

// The time zone the dashboard was asked to use (?tz=, sent by the browser from the device's own setting), or
// DASHBOARD_ZONE when it is missing or not a real IANA zone name.
export function zoneFrom(request) {
  let tz = '';
  try {
    tz = (new URL(request.url).searchParams.get('tz') || '').trim();
  } catch (_) {
    tz = '';
  }
  if (!tz || tz.length > 64 || !/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$|^UTC$/.test(tz)) return DASHBOARD_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch (_) {
    return DASHBOARD_ZONE;
  }
}

const STATUSES = ['awaiting_proof', 'proof_sent', 'revision_requested', 'approved', 'paid', 'shipped', 'delivered'];
const STATUS_SET = new Set(STATUSES);

const SORTS = {
  created: 'o.created_at',
  updated: 'o.updated_at',
  activity: 'last_activity',
  total: 'total_cents',
  status: 'o.status',
  customer: 'o.customer_name',
};

// SQL for "this order is not archived", with the orders table aliased as o (or the alias given).
export function notArchived(alias) {
  return 'NOT EXISTS (SELECT 1 FROM order_archive a WHERE a.order_id = ' + (alias || 'o') + '.id)';
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const LIST_SELECT = `
  o.id, o.status, o.customer_email, o.customer_name, o.subtotal_cents, o.amount_total_cents,
  o.revisions_used, o.created_at, o.updated_at, o.paid_at, o.line_items_json,
  COALESCE(o.amount_total_cents, o.subtotal_cents) AS total_cents,
  (
    SELECT MAX(ts) FROM (
      SELECT o.updated_at AS ts
      UNION ALL SELECT MAX(created_at) FROM order_messages WHERE order_id = o.id
      UNION ALL SELECT MAX(created_at) FROM proofs WHERE order_id = o.id
      UNION ALL SELECT MAX(created_at) FROM shipments WHERE order_id = o.id
      UNION ALL SELECT MAX(created_at) FROM emails WHERE order_id = o.id
    )
  ) AS last_activity,
  (
    SELECT created_at FROM emails WHERE order_id = o.id AND kind = 'delivered' ORDER BY id LIMIT 1
  ) AS delivered_at,
  (SELECT archived_at FROM order_archive WHERE order_id = o.id) AS archived_at
`;

export function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || DASHBOARD_ZONE,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: map.weekday,
  };
}

// UTC instant of local midnight on that calendar day. Noon is used for the offset so a 2am
// daylight-saving change does not pick the other offset.
export function zonedMidnightUtc(year, month, day, timeZone) {
  const zone = timeZone || DASHBOARD_ZONE;
  const noon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const parts = zonedParts(noon, zone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offset = asUtc - noon.getTime();
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - offset);
}

export function periodStarts(now, timeZone) {
  const zone = timeZone || DASHBOARD_ZONE;
  const instant = now instanceof Date ? now : new Date(now);
  const parts = zonedParts(instant, zone);
  const monthStart = zonedMidnightUtc(parts.year, parts.month, 1, zone);
  const sinceMonday = (WEEKDAYS[parts.weekday] + 6) % 7;
  const weekDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  weekDate.setUTCDate(weekDate.getUTCDate() - sinceMonday);
  const weekStart = zonedMidnightUtc(weekDate.getUTCFullYear(), weekDate.getUTCMonth() + 1, weekDate.getUTCDate(), zone);
  return { weekStart: weekStart.toISOString(), monthStart: monthStart.toISOString(), timeZone: zone };
}

export function productLabel(lineItemsJson) {
  let items = [];
  try {
    items = JSON.parse(lineItemsJson || '[]');
  } catch (_) {
    items = [];
  }
  if (!Array.isArray(items)) return '';
  const names = [];
  for (const item of items) {
    if (!item || item.sku === 'shipping') continue;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : typeof item.sku === 'string' && item.sku ? item.sku : 'Item';
    const qty = Number(item.quantity) > 1 ? String(item.quantity) + ' × ' : '';
    names.push(qty + name);
  }
  if (!names.length) return 'Custom';
  if (names.length === 1) return names[0].slice(0, 120);
  return (names[0] + ' +' + (names.length - 1)).slice(0, 140);
}

function isoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const [year, month, day] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return '';
  return value;
}

function nextDay(day) {
  const [year, month, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function likePattern(value) {
  return '%' + value.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';
}

function publicOrder(row) {
  return {
    id: row.id,
    status: row.status,
    customer_email: row.customer_email,
    customer_name: row.customer_name,
    subtotal_cents: row.subtotal_cents,
    amount_total_cents: row.amount_total_cents,
    total_cents: row.total_cents,
    revisions_used: row.revisions_used,
    created_at: row.created_at,
    updated_at: row.updated_at,
    paid_at: row.paid_at,
    last_activity: row.last_activity,
    delivered_at: row.delivered_at || null,
    archived_at: row.archived_at || null,
    product: productLabel(row.line_items_json),
  };
}

function snippet(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

// Filters from the query string. Returns { error } or { where, params, sort, dir, limit }.
export function orderListQuery(url) {
  const params = url.searchParams;
  const where = [];
  const bound = [];
  const archived = (params.get('archived') || '').trim();
  if (archived && archived !== '1') return { error: 'archived must be 1 or left out' };
  where.push(archived === '1' ? 'NOT (' + notArchived('o') + ')' : notArchived('o'));
  const status = (params.get('status') || '').trim();
  if (status && !STATUS_SET.has(status)) return { error: 'status must be a known order status' };
  if (status === 'delivered') {
    where.push("EXISTS (SELECT 1 FROM emails e WHERE e.order_id = o.id AND e.kind = 'delivered')");
  } else if (status === 'shipped') {
    where.push("o.status = 'shipped'");
    where.push("NOT EXISTS (SELECT 1 FROM emails e WHERE e.order_id = o.id AND e.kind = 'delivered')");
  } else if (status) {
    where.push('o.status = ?');
    bound.push(status);
  }
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  if (from && !isoDay(from)) return { error: 'from must be a date like 2026-10-01' };
  if (to && !isoDay(to)) return { error: 'to must be a date like 2026-10-31' };
  if (from && to && from > to) return { error: 'from must be on or before to' };
  if (from) {
    where.push('o.created_at >= ?');
    bound.push(from);
  }
  if (to) {
    where.push('o.created_at < ?');
    bound.push(nextDay(to));
  }
  const q = (params.get('q') || '').trim().slice(0, 80);
  if (q) {
    const pattern = likePattern(q);
    where.push("(o.id LIKE ? ESCAPE '\\' OR o.customer_email LIKE ? ESCAPE '\\' OR o.customer_name LIKE ? ESCAPE '\\' OR o.line_items_json LIKE ? ESCAPE '\\')");
    bound.push(pattern, pattern, pattern, pattern);
  }
  const sortKey = (params.get('sort') || 'created').trim();
  if (!SORTS[sortKey]) return { error: 'sort must be created, updated, activity, total, status, or customer' };
  const dir = (params.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  if (params.get('dir') && !/^(asc|desc)$/i.test(params.get('dir').trim())) return { error: 'dir must be asc or desc' };
  let limit = 100;
  if (params.get('limit')) {
    limit = Number(params.get('limit'));
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return { error: 'limit must be a whole number from 1 to 500' };
  }
  return { where, params: bound, orderBy: SORTS[sortKey] + ' ' + dir + ', o.id ' + dir, limit, sort: sortKey, dir: dir.toLowerCase() };
}

export async function listOrders(db, request) {
  const parsed = orderListQuery(new URL(request.url));
  if (parsed.error) return parsed;
  const whereSql = parsed.where.length ? ' WHERE ' + parsed.where.join(' AND ') : '';
  const [counted, rows] = await Promise.all([
    one(db, 'SELECT COUNT(*) AS n FROM orders o' + whereSql, parsed.params),
    all(db, 'SELECT ' + LIST_SELECT + ' FROM orders o' + whereSql + ' ORDER BY ' + parsed.orderBy + ' LIMIT ?', parsed.params.concat([parsed.limit])),
  ]);
  return {
    orders: rows.map(publicOrder),
    match_count: Number(counted && counted.n) || 0,
    sort: parsed.sort,
    dir: parsed.dir,
    archived: new URL(request.url).searchParams.get('archived') === '1',
  };
}

async function sumPaid(db, fromIso, toIso) {
  const row = await one(
    db,
    "SELECT COALESCE(SUM(COALESCE(amount_total_cents, subtotal_cents)), 0) AS cents FROM orders o WHERE paid_at IS NOT NULL AND paid_at != '' AND paid_at >= ? AND paid_at <= ? AND " + notArchived('o'),
    [fromIso, toIso]
  );
  return Number(row && row.cents) || 0;
}

function actionRow(row) {
  return {
    id: row.id,
    customer_name: row.customer_name,
    customer_email: row.customer_email,
    status: row.status,
    created_at: row.created_at,
    product: productLabel(row.line_items_json),
  };
}

export async function dashboardOverview(db, now, timeZone) {
  const zone = timeZone || DASHBOARD_ZONE;
  const instant = now instanceof Date ? now : new Date();
  const stamp = instant.toISOString();
  const periods = periodStarts(instant, zone);
  const groupedP = all(db, 'SELECT status, COUNT(*) AS n FROM orders o WHERE ' + notArchived('o') + ' GROUP BY status', []);
  const deliveredRowP = one(db, "SELECT COUNT(*) AS n FROM orders o WHERE o.status = 'shipped' AND EXISTS (SELECT 1 FROM emails e WHERE e.order_id = o.id AND e.kind = 'delivered') AND " + notArchived('o'), []);

  const newRowsP = all(
    db,
    "SELECT o.id, o.customer_name, o.customer_email, o.status, o.created_at, o.line_items_json FROM orders o WHERE o.status = 'awaiting_proof' AND NOT EXISTS (SELECT 1 FROM proofs p WHERE p.order_id = o.id) AND " + notArchived('o') + " ORDER BY o.created_at LIMIT 25",
    []
  );
  const replyRowsP = all(
    db,
    `SELECT o.id, o.customer_name, o.customer_email, o.status, m.created_at AS created_at, m.body, o.line_items_json
     FROM orders o
     JOIN order_messages m ON m.id = (SELECT id FROM order_messages WHERE order_id = o.id ORDER BY created_at DESC, id DESC LIMIT 1)
     WHERE m.author = 'customer' AND ${notArchived('o')}
     ORDER BY m.created_at LIMIT 25`,
    []
  );
  const approvedRowsP = all(
    db,
    "SELECT o.id, o.customer_name, o.customer_email, o.status, o.created_at, o.line_items_json FROM orders o WHERE o.status = 'approved' AND " + notArchived('o') + " ORDER BY o.created_at LIMIT 25",
    []
  );
  const untrackedRowsP = all(
    db,
    "SELECT o.id, o.customer_name, o.customer_email, o.status, o.created_at, o.line_items_json FROM orders o WHERE o.status = 'paid' AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id) AND " + notArchived('o') + " ORDER BY o.created_at LIMIT 25",
    []
  );
  const today = zonedParts(instant, zone);
  const todayIso = today.year + '-' + String(today.month).padStart(2, '0') + '-' + String(today.day).padStart(2, '0');
  const lateRowsP = all(
    db,
    "SELECT o.id, o.customer_name, o.customer_email, o.status, o.created_at, o.line_items_json, s.supplier, s.ship_by FROM orders o JOIN order_supplier s ON s.order_id = o.id WHERE o.status IN ('approved', 'paid') AND s.ship_by != '' AND s.ship_by < ? AND NOT EXISTS (SELECT 1 FROM shipments x WHERE x.order_id = o.id) AND " + notArchived('o') + ' ORDER BY s.ship_by LIMIT 25',
    [todayIso]
  );
  const unsourcedRowsP = all(
    db,
    "SELECT o.id, o.customer_name, o.customer_email, o.status, o.created_at, o.line_items_json FROM orders o WHERE o.status = 'paid' AND NOT EXISTS (SELECT 1 FROM order_supplier s WHERE s.order_id = o.id AND s.supplier != '') AND " + notArchived('o') + ' ORDER BY o.created_at LIMIT 25',
    []
  );
  const signupsP = all(db, 'SELECT email, created_at, source, welcome_status, promo_code FROM email_signups ORDER BY created_at DESC LIMIT 8', []);
  const quoteLive = metaNotArchived('quote', 'quote_requests.ref');
  const quoteTotalP = one(db, 'SELECT COUNT(*) AS n FROM quote_requests WHERE ' + quoteLive, []);
  const quoteOpenP = one(db, "SELECT COUNT(*) AS n FROM quote_requests WHERE shop_email != 'sent' AND " + quoteLive, []);
  // Quotes still marked new (nobody answered) more than a day after they came in, and reorders still new.
  const dayAgo = new Date(instant.getTime() - 24 * 3600 * 1000).toISOString();
  const waitingQuotesP = all(
    db,
    'SELECT * FROM (SELECT ref, created_at, customer_name, customer_email, product, ' + metaColumns('quote', 'quote_requests.ref') + ' FROM quote_requests WHERE ' + quoteLive + ") WHERE follow_status = 'new' AND created_at <= ? ORDER BY created_at LIMIT 25",
    [dayAgo]
  );
  const waitingReordersP = all(
    db,
    'SELECT * FROM (SELECT ref, created_at, customer_name, customer_email, org_name, ' + metaColumns('reorder', 'reorder_requests.ref') + ' FROM reorder_requests WHERE ' + metaNotArchived('reorder', 'reorder_requests.ref') + ") WHERE follow_status = 'new' ORDER BY created_at LIMIT 25",
    []
  );
  const quoteStatusP = all(db, 'SELECT follow_status, COUNT(*) AS n FROM (SELECT ' + metaColumns('quote', 'quote_requests.ref') + ' FROM quote_requests WHERE ' + quoteLive + ') GROUP BY follow_status', []);
  const archivedRowP = one(db, 'SELECT COUNT(*) AS n FROM order_archive', []);
  const earliest = '1970-01-01T00:00:00.000Z';
  const weekP = sumPaid(db, periods.weekStart, stamp);
  const monthP = sumPaid(db, periods.monthStart, stamp);
  const allTimeP = sumPaid(db, earliest, stamp);
  // Every query above is already running; wait for them together instead of one after another (one round trip
  // each to D1, so 18 in a row took most of a second).
  const [grouped, deliveredRow, newRows, replyRows, approvedRows, untrackedRows, lateRows, unsourcedRows, signups, quoteTotal, quoteOpen, waitingQuotes, waitingReorders, quoteStatus, archivedRow, weekCents, monthCents, allTimeCents] = await Promise.all([groupedP, deliveredRowP, newRowsP, replyRowsP, approvedRowsP, untrackedRowsP, lateRowsP, unsourcedRowsP, signupsP, quoteTotalP, quoteOpenP, waitingQuotesP, waitingReordersP, quoteStatusP, archivedRowP, weekP, monthP, allTimeP]);
  const counts = { awaiting_proof: 0, proof_sent: 0, revision_requested: 0, approved: 0, paid: 0, shipped: 0, delivered: 0 };
  for (const row of grouped) if (row.status in counts) counts[row.status] = Number(row.n) || 0;
  counts.delivered = Number(deliveredRow && deliveredRow.n) || 0;
  counts.shipped = Math.max(0, counts.shipped - counts.delivered);
  const byStatus = { new: 0, quoted: 0, won: 0, lost: 0 };
  for (const row of quoteStatus) if (row.follow_status in byStatus) byStatus[row.follow_status] = Number(row.n) || 0;


  return {
    ok: true,
    generated_at: stamp,
    timezone: zone,
    counts,
    revenue: {
      week_cents: weekCents,
      month_cents: monthCents,
      all_time_cents: allTimeCents,
      week_start: periods.weekStart,
      month_start: periods.monthStart,
    },
    needs_action: {
      new_without_proof: newRows.map(actionRow),
      messages_awaiting_reply: replyRows.map((row) => Object.assign(actionRow(row), { created_at: row.created_at, snippet: snippet(row.body) })),
      approved_not_paid: approvedRows.map(actionRow),
      paid_no_tracking: untrackedRows.map(actionRow),
      supplier_late: lateRows.map((row) => Object.assign(actionRow(row), { snippet: (row.supplier || 'Supplier') + ' was due to ship ' + row.ship_by })),
      paid_no_supplier: unsourcedRows.map(actionRow),
    },
    recent_signups: signups,
    archived_orders: Number(archivedRow && archivedRow.n) || 0,
    quote_requests: { total: Number(quoteTotal && quoteTotal.n) || 0, needs_attention: Number(quoteOpen && quoteOpen.n) || 0, by_status: byStatus },
    quotes_waiting: waitingQuotes.map((q) => ({ ref: q.ref, created_at: q.created_at, customer_name: q.customer_name, customer_email: q.customer_email, product: q.product })),
    reorders_new: waitingReorders.map((r) => ({ ref: r.ref, created_at: r.created_at, customer_name: r.customer_name || r.org_name, customer_email: r.customer_email, product: r.org_name })),
  };
}
