// Shop workflow for /admin/: record status and archive (quotes, reorders, signups), private notes, the admin log,
// and supplier details on orders. Tables are in WORK_SCHEMA (db.js).

import { all, one, run } from './db.js';
import { actorOf } from './admin.js';

export const META_KINDS = { quote: 'quote_requests', reorder: 'reorder_requests', signup: 'email_signups' };
export const NOTE_KINDS = new Set(['order', 'quote', 'reorder']);
// Quote and reorder follow-up: new (not answered yet), quoted (price sent), won (became an order), lost.
export const FOLLOW_STATUSES = ['new', 'quoted', 'won', 'lost'];
export const SUPPLIERS = ['CFM', 'B2Sign', 'Other'];

export async function logAction(db, context, now, action, kind, ref, detail) {
  await run(db, 'INSERT INTO admin_log (at, actor, action, kind, ref, detail) VALUES (?, ?, ?, ?, ?, ?)', [
    now.toISOString(),
    actorOf(context),
    action,
    kind || '',
    ref || '',
    String(detail || '').slice(0, 300),
  ]);
}

export async function recentLog(db, limit) {
  return all(db, 'SELECT at, actor, action, kind, ref, detail FROM admin_log ORDER BY id DESC LIMIT ?', [limit || 200]);
}

// SQL for "row of <table alias> with key column <col> is not archived" for a meta kind.
export function metaNotArchived(kind, keyExpr) {
  return "NOT EXISTS (SELECT 1 FROM record_meta m WHERE m.kind = '" + kind + "' AND m.ref = " + keyExpr + ' AND m.archived_at IS NOT NULL)';
}
export function metaArchived(kind, keyExpr) {
  return "EXISTS (SELECT 1 FROM record_meta m WHERE m.kind = '" + kind + "' AND m.ref = " + keyExpr + ' AND m.archived_at IS NOT NULL)';
}

// Columns to add to a list query: follow-up status, quoted price, archived time.
export function metaColumns(kind, keyExpr) {
  const sub = (col) => "(SELECT " + col + " FROM record_meta m WHERE m.kind = '" + kind + "' AND m.ref = " + keyExpr + ')';
  return "COALESCE(" + sub('status') + ", 'new') AS follow_status, " + sub('quoted_cents') + ' AS quoted_cents, ' + sub('archived_at') + ' AS archived_at';
}

export async function getMeta(db, kind, ref) {
  return (await one(db, 'SELECT status, quoted_cents, archived_at, updated_at FROM record_meta WHERE kind = ? AND ref = ?', [kind, ref])) || { status: 'new', quoted_cents: null, archived_at: null, updated_at: null };
}

// Applies { status, quoted_dollars, archived } to a record. Returns { error } or { meta, changed: [..] }.
export async function updateMeta(db, kind, ref, body, now) {
  const current = await getMeta(db, kind, ref);
  const next = { status: current.status || 'new', quoted_cents: current.quoted_cents, archived_at: current.archived_at };
  const changed = [];
  if (body.status !== undefined) {
    if (kind === 'signup') return { error: 'signups have no status' };
    if (!FOLLOW_STATUSES.includes(body.status)) return { error: 'status must be new, quoted, won or lost' };
    if (body.status !== next.status) changed.push('status ' + next.status + ' to ' + body.status);
    next.status = body.status;
  }
  if (body.quoted_dollars !== undefined) {
    if (kind === 'signup') return { error: 'signups have no price' };
    if (body.quoted_dollars === null || body.quoted_dollars === '') {
      next.quoted_cents = null;
      changed.push('quoted price cleared');
    } else {
      const dollars = Number(String(body.quoted_dollars).replace(/[$,\s]/g, ''));
      if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1000000) return { error: 'quoted price must be a dollar amount' };
      next.quoted_cents = Math.round(dollars * 100);
      changed.push('quoted $' + (next.quoted_cents / 100).toFixed(2));
    }
  }
  if (body.archived !== undefined) {
    if (typeof body.archived !== 'boolean') return { error: 'archived must be true or false' };
    if (body.archived && !next.archived_at) {
      next.archived_at = now.toISOString();
      changed.push('archived');
    } else if (!body.archived && next.archived_at) {
      next.archived_at = null;
      changed.push('restored');
    }
  }
  await run(
    db,
    'INSERT INTO record_meta (kind, ref, status, quoted_cents, archived_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (kind, ref) DO UPDATE SET status = excluded.status, quoted_cents = excluded.quoted_cents, archived_at = excluded.archived_at, updated_at = excluded.updated_at',
    [kind, ref, next.status, next.quoted_cents, next.archived_at, now.toISOString()]
  );
  return { meta: await getMeta(db, kind, ref), changed };
}

export async function listNotes(db, kind, ref) {
  return all(db, 'SELECT id, body, author, created_at FROM admin_notes WHERE kind = ? AND ref = ? ORDER BY created_at DESC, id DESC', [kind, ref]);
}

export async function addNote(db, context, kind, ref, body, now) {
  const text = String(body || '').trim();
  if (!text) return { error: 'write a note first' };
  if (text.length > 2000) return { error: 'notes are 2000 characters at most' };
  await run(db, 'INSERT INTO admin_notes (kind, ref, body, author, created_at) VALUES (?, ?, ?, ?, ?)', [kind, ref, text, actorOf(context), now.toISOString()]);
  return { notes: await listNotes(db, kind, ref) };
}

export async function getSupplier(db, orderId) {
  return one(db, 'SELECT supplier, supplier_order, cost_cents, ship_by, updated_at FROM order_supplier WHERE order_id = ?', [orderId]);
}

// Body { supplier, supplier_order, cost_dollars, ship_by (YYYY-MM-DD or '') }. Returns { error } or { supplier }.
export async function saveSupplier(db, orderId, body, now) {
  const supplier = String(body.supplier || '').trim().slice(0, 60);
  const supplierOrder = String(body.supplier_order || '').trim().slice(0, 80);
  const shipBy = String(body.ship_by || '').trim();
  if (shipBy && !/^\d{4}-\d{2}-\d{2}$/.test(shipBy)) return { error: 'ship by must be a date like 2026-12-20' };
  let cost = null;
  if (body.cost_dollars !== undefined && body.cost_dollars !== null && String(body.cost_dollars).trim() !== '') {
    const dollars = Number(String(body.cost_dollars).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1000000) return { error: 'cost must be a dollar amount' };
    cost = Math.round(dollars * 100);
  }
  await run(
    db,
    'INSERT INTO order_supplier (order_id, supplier, supplier_order, cost_cents, ship_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (order_id) DO UPDATE SET supplier = excluded.supplier, supplier_order = excluded.supplier_order, cost_cents = excluded.cost_cents, ship_by = excluded.ship_by, updated_at = excluded.updated_at',
    [orderId, supplier, supplierOrder, cost, shipBy, now.toISOString()]
  );
  return { supplier: await getSupplier(db, orderId) };
}
