// Admin: one quote request, reorder request or email signup, with its follow-up status and private notes.
//   GET  /api/admin/records/<kind>/<ref>   kind: quote (QR-...), reorder (RO-...), or signup (the email address)
//        Answers { ok, kind, record, meta: { status, quoted_cents, archived_at }, notes: [..], orders: [..] }.
//        `orders` lists orders with the same customer email, newest first.
//   POST /api/admin/records/<kind>/<ref>   body { status?, quoted_dollars?, archived? } changes the follow-up record.
// Nothing is emailed. Every change is written to the admin log.

import { guarded, readJsonBody } from '../../../../_lib/admin.js';
import { getDb, all, one } from '../../../../_lib/db.js';
import { getMeta, listNotes, logAction, updateMeta } from '../../../../_lib/admin-work.js';
import { json } from '../../../../_lib/util.js';

const LOOKUP = {
  quote: { table: 'quote_requests', key: 'ref' },
  reorder: { table: 'reorder_requests', key: 'ref' },
  signup: { table: 'email_signups', key: 'email' },
};

async function find(db, context) {
  const kind = String((context.params && context.params.kind) || '');
  const spec = LOOKUP[kind];
  if (!spec) return { error: json({ ok: false, error: 'kind must be quote, reorder or signup' }, 404) };
  let ref = String((context.params && context.params.ref) || '').trim();
  ref = kind === 'signup' ? ref.toLowerCase() : ref.toUpperCase();
  if (!ref || ref.length > 200) return { error: json({ ok: false, error: 'not found' }, 404) };
  const record = await one(db, 'SELECT * FROM ' + spec.table + ' WHERE ' + spec.key + ' = ?', [ref]);
  if (!record) return { error: json({ ok: false, error: 'not found' }, 404) };
  return { kind, ref, record };
}

export async function getHandler(request, env, now, context) {
  const db = await getDb(env);
  const found = await find(db, context);
  if (found.error) return found.error;
  const email = String(found.record.customer_email || found.record.email || '').toLowerCase();
  const orders = email
    ? await all(db, 'SELECT id, status, created_at, COALESCE(amount_total_cents, subtotal_cents) AS total_cents FROM orders WHERE lower(customer_email) = ? ORDER BY created_at DESC LIMIT 20', [email])
    : [];
  return json({ ok: true, kind: found.kind, record: found.record, meta: await getMeta(db, found.kind, found.ref), notes: found.kind === 'signup' ? [] : await listNotes(db, found.kind, found.ref), orders });
}

export async function postHandler(request, env, now, context) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const db = await getDb(env);
  const found = await find(db, context);
  if (found.error) return found.error;
  const done = await updateMeta(db, found.kind, found.ref, parsed.body, now);
  if (done.error) return json({ ok: false, error: done.error }, 400);
  if (done.changed.length) await logAction(db, context, now, 'update', found.kind, found.ref, done.changed.join(', '));
  return json({ ok: true, meta: done.meta });
}

export const onRequestGet = guarded(getHandler);
export const onRequestPost = guarded(postHandler);
