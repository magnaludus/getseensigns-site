// Admin: POST /api/admin/orders/<id>/proof adds a new proof version and emails it.
// JSON body: {proof_image_url | proof_image_urls, proof_note?}
// Or multipart form data: file (repeatable, up to 6) and optional proof_note. A file is stored in R2 and
// the public URL is what the customer sees. With no file, proof_image_url is the pasted link.

import { guarded, readJsonBody } from '../../../../_lib/admin.js';
import { getDb } from '../../../../_lib/db.js';
import { getOrderById, addProof, linksFor } from '../../../../_lib/orders.js';
import { sendOrderEmail } from '../../../../_lib/emails.js';
import { proofFromRequest, deleteProofKeys } from '../../../../_lib/proof-files.js';
import { customerFileUrl, linkProofVideo } from '../../../../_lib/order-files.js';
import { baseUrl, json } from '../../../../_lib/util.js';

export async function proofHandler(request, env, now, context) {
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  const prepared = await proofFromRequest(request, env, order);
  let body = prepared.body;
  if (prepared.json) {
    const parsed = await readJsonBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, 400);
    body = parsed.body;
  } else if (prepared.error) {
    return json({ ok: false, error: prepared.error }, prepared.status || 400);
  }
  const made = await addProof(db, order, body, now, env);
  if (made.error) {
    await deleteProofKeys(env, prepared.keys);
    return json({ ok: false, error: made.error }, made.status || 400);
  }
  const base = baseUrl(request, env);
  const links = linksFor(base, made.order);
  let videos = [];
  let videoError;
  if (body && body.proof_video_id) {
    const linked = await linkProofVideo(db, made.order, body.proof_video_id, made.version);
    if (linked.error) videoError = linked.error;
    else videos = [{ url: customerFileUrl(base, linked.file.id, made.order.token), filename: linked.file.filename, ext: linked.file.ext }];
  }
  const mail = await sendOrderEmail(env, db, 'proof_ready', { order: made.order, items: JSON.parse(made.order.line_items_json), links, version: made.version, files: made.files, videos }, now);
  return json({
    ok: true,
    order_id: made.order.id,
    proof_version: made.version,
    proof_url: links.proof,
    proof_image_urls: made.files.map((f) => f.url),
    proof_video_url: videos.length ? videos[0].url : undefined,
    video_error: videoError,
    email: { sent: mail.ok, error: mail.ok ? undefined : mail.error },
  });
}

export const onRequestPost = guarded(proofHandler);
