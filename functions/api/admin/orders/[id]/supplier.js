// Admin: POST /api/admin/orders/<id>/supplier saves who makes the order and what it cost us.
// Body { supplier, supplier_order, cost_dollars, ship_by: "YYYY-MM-DD" or "" }. Nothing is emailed.
// The cost feeds the Money page; ship_by puts the order on the overview's "Supplier running late" list once it passes.

import { guarded, readJsonBody } from '../../../../_lib/admin.js';
import { getDb } from '../../../../_lib/db.js';
import { getOrderById } from '../../../../_lib/orders.js';
import { logAction, saveSupplier } from '../../../../_lib/admin-work.js';
import { json } from '../../../../_lib/util.js';

export async function supplierHandler(request, env, now, context) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  const saved = await saveSupplier(db, order.id, parsed.body, now);
  if (saved.error) return json({ ok: false, error: saved.error }, 400);
  const s = saved.supplier;
  await logAction(db, context, now, 'supplier', 'order', order.id, [s.supplier, s.supplier_order, s.cost_cents != null ? '$' + (s.cost_cents / 100).toFixed(2) : '', s.ship_by ? 'ship by ' + s.ship_by : ''].filter(Boolean).join(', '));
  return json({ ok: true, supplier: s });
}

export const onRequestPost = guarded(supplierHandler);
