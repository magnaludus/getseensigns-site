import { guarded } from '../../../../../../_lib/admin.js';
import { getDb } from '../../../../../../_lib/db.js';
import { getOrderById } from '../../../../../../_lib/orders.js';
import { uploadComplete } from '../../../../../../_lib/order-upload-http.js';
import { json } from '../../../../../../_lib/util.js';

export async function completeHandler(request, env, now, context) {
  const db = await getDb(env);
  const order = await getOrderById(db, context.params.id);
  if (!order) return json({ ok: false, error: 'order not found' }, 404);
  return uploadComplete(env, db, order, 'admin', context.params.uploadId, now);
}

export const onRequestPost = guarded(completeHandler);
