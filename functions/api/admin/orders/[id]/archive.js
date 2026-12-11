// Admin: POST /api/admin/orders/<id>/archive hides an order from the dashboard, or brings it back.
// Body (JSON): { archived: true } to archive (optional "note", 200 characters), { archived: false } to restore.
// Archiving changes nothing else: proofs, payments, approvals and emails stay, and nothing is sent.
// Answers { ok, order_id, archived, archived_at }.

import { guarded, readJsonBody } from '../../../../_lib/admin.js';
import { getDb, one, run } from '../../../../_lib/db.js';
import { getOrderById } from '../../../../_lib/orders.js';
import { json, log } from '../../../../_lib/util.js';
import { logAction } from '../../../../_lib/admin-work.js';

export async function archiveHandler(request, env, now, context) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  if (typeof parsed.body.archived !== 'boolean') return json({ ok: false, error: 'archived must be true or false' }, 400);
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  if (parsed.body.archived) {
    const note = typeof parsed.body.note === 'string' ? parsed.body.note.trim().slice(0, 200) : '';
    await run(db, 'INSERT OR IGNORE INTO order_archive (order_id, archived_at, note) VALUES (?, ?, ?)', [order.id, now.toISOString(), note]);
    log('order_archived', { order: order.id });
    await logAction(db, context, now, 'archive', 'order', order.id, note);
  } else {
    await run(db, 'DELETE FROM order_archive WHERE order_id = ?', [order.id]);
    log('order_restored', { order: order.id });
    await logAction(db, context, now, 'restore', 'order', order.id, '');
  }
  const row = await one(db, 'SELECT archived_at FROM order_archive WHERE order_id = ?', [order.id]);
  return json({ ok: true, order_id: order.id, archived: !!row, archived_at: row ? row.archived_at : null });
}

export const onRequestPost = guarded(archiveHandler);
