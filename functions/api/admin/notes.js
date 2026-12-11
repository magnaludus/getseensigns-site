// Admin: POST /api/admin/notes adds a private note to an order, quote request or reorder request.
// Body { kind: "order" | "quote" | "reorder", ref, body (2000 characters) }. Answers { ok, notes } (newest first).
// Notes are never shown or sent to customers. Each note is written to the admin log.

import { guarded, readJsonBody } from '../../_lib/admin.js';
import { getDb, one } from '../../_lib/db.js';
import { NOTE_KINDS, addNote, logAction } from '../../_lib/admin-work.js';
import { json } from '../../_lib/util.js';

const TABLE = { order: ['orders', 'id'], quote: ['quote_requests', 'ref'], reorder: ['reorder_requests', 'ref'] };

export async function noteHandler(request, env, now, context) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const kind = String(parsed.body.kind || '');
  if (!NOTE_KINDS.has(kind)) return json({ ok: false, error: 'kind must be order, quote or reorder' }, 400);
  const ref = String(parsed.body.ref || '').trim().toUpperCase();
  const [table, key] = TABLE[kind];
  if (!ref || !(await one(await getDb(env), 'SELECT 1 AS x FROM ' + table + ' WHERE ' + key + ' = ?', [ref]))) return json({ ok: false, error: 'not found' }, 404);
  const db = await getDb(env);
  const added = await addNote(db, context, kind, ref, parsed.body.body, now);
  if (added.error) return json({ ok: false, error: added.error }, 400);
  await logAction(db, context, now, 'note', kind, ref, String(parsed.body.body).trim().slice(0, 80));
  return json({ ok: true, notes: added.notes });
}

export const onRequestPost = guarded(noteHandler);
