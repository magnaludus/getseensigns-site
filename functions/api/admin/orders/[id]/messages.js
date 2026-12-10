// Admin: POST /api/admin/orders/<id>/messages  { body, file_ids? }
// Emails the customer a link back to the proof page. File links in that email carry the order token.

import { guarded, readJsonBody } from '../../../../_lib/admin.js';
import { getDb } from '../../../../_lib/db.js';
import { getOrderById, linksFor } from '../../../../_lib/orders.js';
import { postOrderMessage } from '../../../../_lib/order-messages.js';
import { customerFileUrl } from '../../../../_lib/order-files.js';
import { sendOrderEmail } from '../../../../_lib/emails.js';
import { baseUrl, json } from '../../../../_lib/util.js';

export async function messageHandler(request, env, now, context) {
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  const parsed = await readJsonBody(request);
  if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
  const posted = await postOrderMessage(db, { order, author: 'admin', body: parsed.body.body, fileIds: parsed.body.file_ids, now });
  if (posted.error) return json({ ok: false, error: posted.error }, posted.status || 400);
  const base = baseUrl(request, env);
  const links = linksFor(base, order);
  const files = posted.files.map((f) => ({ id: f.id, filename: f.filename, ext: f.ext, url: customerFileUrl(base, f.id, order.token) }));
  const items = JSON.parse(order.line_items_json);
  const mail = await sendOrderEmail(env, db, 'order_message', { order, items, links, message: posted.message.body, files }, now);
  return json({
    ok: true,
    message: { id: posted.message.id, author: 'admin', body: posted.message.body, created_at: posted.message.created_at, attachments: files },
    email: { sent: mail.ok, error: mail.ok ? undefined : mail.error },
  });
}

export const onRequestPost = guarded(messageHandler);
