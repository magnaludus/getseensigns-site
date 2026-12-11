// Admin: GET /api/admin/orders/<id> returns the order, every proof, the approval evidence record, shipments,
// email log, disputes, and a plain-text evidence packet for Stripe's dispute form.
//        DELETE /api/admin/orders/<id> removes a test order for good. Body: { confirm: "<the order number>" }.
// Delete is refused unless the order is archived first, and refused for any order that was approved, paid,
// or disputed: those records are payment evidence and stay (archive keeps them out of sight instead).

import catalog from '../../../../assets/design/catalog.json' with { type: 'json' };
import { previewPlan, describePieces } from '../../../../assets/design/model/proof-plan.js';
import { guarded, readJsonBody } from '../../../_lib/admin.js';
import { getDb, all, one } from '../../../_lib/db.js';
import { deleteProofKeys, ownProofPath, proofObjectKey } from '../../../_lib/proof-files.js';
import { getOrderById, loadBundle, evidencePacket, evidenceCore, recordHashOf } from '../../../_lib/orders.js';
import { listOrderFiles } from '../../../_lib/order-files.js';
import { listOrderMessages, messageFiles } from '../../../_lib/order-messages.js';
import { json, log } from '../../../_lib/util.js';
import { getSupplier, listNotes, logAction } from '../../../_lib/admin-work.js';

export async function detailHandler(request, env, now, context) {
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  // Everything below depends only on the order, so ask D1 for it all at once instead of one query after another.
  const [bundle, revisions, emails, disputes, intake, files, archive, messageRows, supplier, notes] = await Promise.all([
    loadBundle(db, order),
    all(db, 'SELECT * FROM revisions WHERE order_id = ? ORDER BY id', [order.id]),
    all(db, 'SELECT kind, to_email, status, error, created_at FROM emails WHERE order_id = ? ORDER BY id', [order.id]),
    all(db, 'SELECT id, charge_id, payment_intent_id, amount_cents, currency, reason, status, evidence_due_by, logged_at FROM disputes WHERE order_id = ? ORDER BY logged_at', [order.id]),
    one(db, 'SELECT request_json, files_json, design_json, shop_email, customer_email_status FROM design_proof_requests WHERE ref = ?', [order.id]),
    listOrderFiles(db, order.id),
    one(db, 'SELECT archived_at, note FROM order_archive WHERE order_id = ?', [order.id]),
    listOrderMessages(db, order.id),
    getSupplier(db, order.id),
    listNotes(db, 'order', order.id),
  ]);
  const design = intake && intake.design_json ? JSON.parse(intake.design_json) : null;
  const designEnv = { catalog: catalog, fonts: catalog.fonts };
  const evidence = bundle.approval ? Object.assign(evidenceCore(bundle.approval), { record_hash: bundle.approval.record_hash, record_hash_valid: (await recordHashOf(bundle.approval)) === bundle.approval.record_hash }) : null;
  const messages = messageFiles(messageRows, files);
  return json({
    ok: true,
    archived: archive ? { archived_at: archive.archived_at, note: archive.note } : null,
    supplier,
    notes,
    can_delete: deleteBlock(order, bundle.approval, disputes, archive) === null,
    order: Object.assign({}, order, { line_items_json: undefined, items: bundle.items, shipping: order.shipping_json ? JSON.parse(order.shipping_json) : null, shipping_json: undefined }),
    proofs: bundle.proofs.map((p) => ({ version: p.version, files: p.files, proof_hash: p.proof_hash, note: p.note, created_at: p.created_at })),
    // What the customer sent with the order request (phone, event date, artwork notes, files); read the saved files at
    // /api/admin/design-proofs/<id>/<file>. Null for orders made by hand in /admin/.
    // `pieces` says what is on every side (for a table throw, each panel and how it is turned on the flat) and `previews`
    // says which saved picture shows what: the whole flat first, then every panel as it reads installed.
    request: intake
      ? {
          fields: JSON.parse(intake.request_json),
          files: JSON.parse(intake.files_json),
          emails: { shop: intake.shop_email, customer: intake.customer_email_status },
          pieces: design ? describePieces(design, designEnv) : null,
          previews: design ? previewPlan(design, designEnv).map((p) => ({ file: 'preview-' + p.n + '.png', kind: p.kind, piece: p.pi + 1, side: p.si, label: p.label })) : null,
        }
      : null,
    revisions,
    messages: messages.map((m) => ({ id: m.id, author: m.author, body: m.body, attachments: m.attachments, created_at: m.created_at })),
    files,
    evidence,
    shipments: bundle.shipments,
    emails,
    disputes,
    evidence_packet: evidencePacket(bundle, disputes),
  });
}

// Why this order cannot be deleted, or null when it can.
export function deleteBlock(order, approval, disputes, archive) {
  if (!archive) return 'Archive the order first. Only an archived order can be deleted.';
  if (approval || order.approval_id) return 'This order has a signed proof approval. That record is kept as evidence, so keep the order archived instead.';
  if (order.paid_at || order.payment_intent_id || order.amount_total_cents) return 'This order was paid. Payment records are kept, so keep the order archived instead.';
  if (disputes && disputes.length) return 'This order has a payment dispute on file. Keep it archived instead.';
  return null;
}

export async function deleteHandler(request, env, now, context) {
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  if (String(parsed.body.confirm || '').trim().toUpperCase() !== order.id) {
    return json({ ok: false, error: 'Type the order number ' + order.id + ' to confirm the delete.' }, 400);
  }
  const approval = await one(db, 'SELECT id FROM approvals WHERE order_id = ?', [order.id]);
  const disputes = await all(db, 'SELECT id FROM disputes WHERE order_id = ?', [order.id]);
  const archive = await one(db, 'SELECT archived_at FROM order_archive WHERE order_id = ?', [order.id]);
  const blocked = deleteBlock(order, approval, disputes, archive);
  if (blocked) return json({ ok: false, error: blocked }, 409);

  // Stored files: customer and admin uploads, and proof images uploaded through /admin/.
  const keys = (await all(db, 'SELECT r2_key FROM order_files WHERE order_id = ?', [order.id])).map((r) => r.r2_key);
  for (const proof of await all(db, 'SELECT files_json FROM proofs WHERE order_id = ?', [order.id])) {
    let list = [];
    try {
      list = JSON.parse(proof.files_json || '[]');
    } catch (_) {
      list = [];
    }
    for (const file of Array.isArray(list) ? list : []) {
      const own = ownProofPath(file && file.url, env);
      if (own) keys.push(proofObjectKey(own.id, own.name));
    }
  }
  const sessions = await all(db, 'SELECT id FROM order_upload_sessions WHERE order_id = ?', [order.id]);

  const statements = [];
  const add = (sql, params) => statements.push(db.prepare(sql).bind(...params));
  for (const s of sessions) add('DELETE FROM order_upload_parts WHERE upload_id = ?', [s.id]);
  for (const table of ['order_upload_sessions', 'order_files', 'order_messages', 'proofs', 'revisions', 'shipments', 'emails', 'order_archive', 'order_supplier']) {
    add('DELETE FROM ' + table + ' WHERE order_id = ?', [order.id]);
  }
  add("DELETE FROM admin_notes WHERE kind = 'order' AND ref = ?", [order.id]);
  add('DELETE FROM design_proof_files WHERE ref = ?', [order.id]);
  add('DELETE FROM design_proof_requests WHERE ref = ?', [order.id]);
  add('DELETE FROM orders WHERE id = ?', [order.id]);
  await db.batch(statements);
  await deleteProofKeys(env, keys);
  log('order_deleted', { order: order.id, files: keys.length });
  await logAction(db, context, now, 'delete', 'order', order.id, order.customer_email + ', ' + keys.length + ' files');
  return json({ ok: true, order_id: order.id, deleted: true, files_removed: keys.length });
}

export const onRequestGet = guarded(detailHandler);
export const onRequestDelete = guarded(deleteHandler);
