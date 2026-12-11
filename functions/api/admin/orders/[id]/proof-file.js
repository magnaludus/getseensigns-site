// Admin: POST /api/admin/orders/<id>/proof-file stores one proof file and returns its public URL.
// Multipart field: file. The same bearer token as the other admin routes. Sending the proof is still
// POST /api/admin/orders/<id>/proof (JSON with the URL, or multipart so one call does both).

import { guarded } from '../../../../_lib/admin.js';
import { getDb } from '../../../../_lib/db.js';
import { getOrderById } from '../../../../_lib/orders.js';
import { storeProofUploads } from '../../../../_lib/proof-files.js';
import { json } from '../../../../_lib/util.js';

export async function uploadHandler(request, env, now, context) {
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  const stored = await storeProofUploads(request, env, order, { maxFiles: 1 });
  if (stored.empty) return json({ ok: false, error: 'Choose a proof file to upload.' }, 400);
  if (stored.error) return json({ ok: false, error: stored.error }, stored.status || 400);
  const file = stored.files[0];
  return json({ ok: true, proof_image_url: file.url, content_type: file.content_type, bytes: file.data.byteLength }, 201);
}

export const onRequestPost = guarded(uploadHandler);
